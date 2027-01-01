import { CARD_TYPES } from "./aiIdentity.js";
import { parseDelimited } from "./delimited.js";
import { codeKey, hasMatchCandidates, referenceDetail } from "./ocrMatch.js";

const MAX_ROWS = 50_000;
const tooMany = "Split the checklist into files with at most 50,000 rows each.";
const badQuotes = "Check the quotation marks in the checklist. Double any quotes inside quoted cells.";
const aliases = {
  name: ["name", "player", "playername", "playerathlete", "athlete", "cardname", "character", "subject"],
  set: ["set", "setname", "cardset", "cardsetname"],
  year: ["year", "season", "cardyear", "setyear", "yearseason", "releaseyear", "issueyear"],
  number: ["#", "number", "num", "no", "card#", "cardnumber", "cardnum", "cardno", "collector#", "collectornumber", "collectorno"],
  type: ["type", "cardtype", "gametype"],
  artist: ["artist", "artistname", "illustrator"],
  designYear: ["designyear", "originaldesignyear", "yearofdesign"],
  variant: ["variant", "variation", "parallel", "finish", "edition", "parallelvariant", "variantparallel"],
  // Leave generic inventory "Notes" and other private seller fields out.
  note: ["note", "referencenote", "checklistnote"],
};
const headerFields = new Map(Object.entries(aliases).flatMap(([field, names]) => names.map((name) => [name, field])));
const label = (text) => text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9#]/g, "");
const types = new Map(CARD_TYPES.map((type) => [label(type), type]));
types.set("magicthegathering", "mtg");

function columns(headers) {
  const keys = {};
  for (const [index, header] of headers.entries()) {
    const field = headerFields.get(label(header));
    if (!field) continue;
    if (Object.hasOwn(keys, field)) throw new Error("Multiple columns match " + field + ". Keep only one.");
    keys[field] = index;
  }
  return keys;
}

function readTable(source) {
  const header = source.split(/[\r\n]/, 1)[0];
  const delimiter = parseDelimited(header, "\t")[0]?.length > 1 ? "\t" : ",";
  // parseDelimited is permissive. Check quoting before it can absorb later
  // rows into one cell, and bound record count before allocating the table.
  let quoted = false, rows = 0;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') {
      if (quoted && source[i + 1] === '"') { i++; continue; }
      const adjacent = source[quoted ? i + 1 : i - 1];
      if (adjacent && adjacent !== delimiter && adjacent !== "\r" && adjacent !== "\n") throw new Error(badQuotes);
      quoted = !quoted;
    } else if (!quoted && (char === "\n" || (char === "\r" && source[i + 1] !== "\n"))) {
      if (++rows > MAX_ROWS + 1) throw new Error(tooMany);
    }
  }
  if (quoted) throw new Error(badQuotes);
  const [headers, ...records] = parseDelimited(source, delimiter);
  const keys = columns(headers);
  if (keys.name == null || keys.number == null) throw new Error("Include a Player or Name column and a Card Number column.");
  return records.filter((row) => row.some((cell) => cell.trim())).map((row) => {
    if (row.length !== headers.length) return null;
    return Object.fromEntries(Object.entries(keys).map(([field, index]) => [field, row[index]]));
  });
}

function readJson(source) {
  let records;
  try { records = JSON.parse(source); }
  catch { throw new Error("The JSON checklist is malformed. Check the brackets, commas and quotes."); }
  if (!Array.isArray(records)) throw new Error("Use a JSON array of card objects.");
  if (records.length > MAX_ROWS) throw new Error(tooMany);
  return records.map((record) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const headers = Object.keys(record), keys = columns(headers);
    return Object.fromEntries(Object.entries(keys).map(([field, index]) => [field, record[headers[index]]]));
  });
}

function clean(value) {
  if (value == null) return "";
  if (Number.isSafeInteger(value)) return String(value);
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  return /^[=+@-]/.test(text) ? null : text;
}

function reference(row, defaults) {
  if (!row) return null;
  const name = clean(row.name), number = clean(row.number)?.normalize("NFKC").replace(/^#\s*/, "");
  const set = clean(row.set), year = clean(row.year), type = clean(row.type);
  if (!name || !number || set == null || year == null || type == null) return null;
  const card = { name, set: set || defaults.set, year: year || defaults.year, number, type: types.get(label(type)) || "other" };
  return hasMatchCandidates([card]) ? { ...card, ...referenceDetail(row) } : null;
}

export function parseChecklist(text, { set, year } = {}) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Choose a nonempty CSV, TSV or JSON checklist.");
  if (text.length > 12 * 1024 * 1024) throw new Error("Choose a checklist up to 12 MB.");
  if (text.includes("\0")) throw new Error("Save the checklist as UTF-8 CSV, TSV or JSON first.");
  const source = text.replace(/^\uFEFF/, "").replace(/^(?:[ \t]*[\r\n])+/, "");
  const rows = ["[", "{"].includes(source.trimStart()[0]) ? readJson(source) : readTable(source);
  return normalizedChecklist(rows, { set, year });
}

export function normalizedChecklist(rows, { set, year } = {}) {
  if (!Array.isArray(rows)) throw new Error("Choose a nonempty checklist.");
  if (rows.length > MAX_ROWS) throw new Error(tooMany);
  const cards = [], seen = new Set(), defaults = { set: clean(set), year: clean(year) };
  let skipped = 0, duplicates = 0;
  for (const row of rows) {
    const card = reference(row, defaults);
    if (!card) { skipped++; continue; }
    // The same printed number can have several artwork or finish options.
    const key = JSON.stringify({ ...card, number: codeKey(card.number) }).toLowerCase();
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    cards.push(card);
  }
  if (!cards.length) throw new Error("No usable cards. Include a name, card number, set and year for each row or supply the missing set and year as defaults.");
  return { cards, skipped, duplicates };
}
