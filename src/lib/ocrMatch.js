import { normalizeIdentity } from "./aiIdentity.js";

const fold = (value) => value.normalize("NFKC").toLowerCase().replace(/[‐‑‒–—−]/g, "-");
const words = (value) => fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const season = /^(?:18|19|20)\d{2}(?:[-/](?:\d{2}|\d{4}))?$/;
const text = (value) => typeof value === "string" ? value.trim() : Number.isSafeInteger(value) ? String(value) : "";
const storedNumber = (card) => text(card.number) || text(card.cardNumber) || text(card.card_number);
const printedNumber = (number) => text(number).normalize("NFKC").replace(/^#\s*/, "");

// Keep leading zeroes and the full collector code, including any suffix.
export function codeKey(number) {
  const code = fold(printedNumber(number));
  if (code.length > 40 || season.test(code) || !/\d/.test(code) || !/^[a-z0-9]+(?:[-/][a-z0-9]+)*$/.test(code)) return "";
  return /^\d+[-/]\d+[-/]\d+$/.test(code) ? "" : code;
}

function reference(card) {
  if (!card || typeof card !== "object") return null;
  const name = text(card.name);
  const set = text(card.set) || text(card.cardSet) || text(card.card_set);
  const raw = storedNumber(card);
  const number = printedNumber(raw);
  const year = text(card.year);
  if (!season.test(year) || !codeKey(raw)) return null;
  if (!/\p{L}/u.test(name) || !/\p{L}/u.test(set) || words(name) === words(set)) return null;
  // Reject placeholders and anything the identity schema would truncate.
  const result = normalizeIdentity({ name, set, year, number, type: card.type });
  return result?.name === name && result.set === set && result.number === number ? result : null;
}

export function hasMatchCandidates(catalog) {
  return Array.isArray(catalog) && catalog.some(reference);
}

function parseBack(backText) {
  if (typeof backText !== "string" || !backText.trim()) return null;
  const printed = fold(backText);
  const codes = new Set();
  // A bare number can be a jersey number, stat, date, or serial. Require a
  // printed marker unless the whole token is a distinctive collector code.
  const labels = /(?:#|\bno(?:\.|(?=[\s:#]|\d))|\b(?:number|card)\b)[\s:#]*(?=[a-z0-9/-]*\d)([a-z0-9]+(?:[-/][a-z0-9]+)*)(?![\p{L}\p{N}/-]|\.\d)/gu;
  const rest = printed.replace(labels, (match, code, index) => {
    if (!/\b(?:jersey|uniform|rank|serial)\s*$/.test(printed.slice(0, index))) codes.add(code);
    return " ";
  });
  const tokens = new Set(rest.split(/[^\p{L}\p{N}/-]+/u));
  if (!codes.size) {
    for (const token of tokens) if (/^[a-z]{2,}-?\d{2,}/.test(token)) codes.add(token);
  }
  if (codes.size !== 1) return null;
  const code = codeKey(codes.values().next().value);
  return code ? { code, tokens, rest } : null;
}

// Narrow the index lookup only. A code alone never establishes a match.
export function printedCodes(backText) {
  const parsed = parseBack(backText);
  return parsed ? [parsed.code] : [];
}

export function matchPrintedCard(backText, catalog) {
  if (!Array.isArray(catalog)) return null;
  const parsed = parseBack(backText);
  if (!parsed) return null;
  const { code, tokens, rest } = parsed;
  // Multiple seasons on a stat table cannot establish the issue year alone.
  const years = [...tokens].filter((token) => season.test(token));
  if (years.length !== 1) return null;
  const phrases = " " + words(rest) + " ";
  const contains = (value) => phrases.includes(" " + words(value) + " ");
  let match = null, identity = "";
  for (const card of catalog) {
    if (!card || text(card.year) !== years[0]) continue;
    if (codeKey(storedNumber(card)) !== code) continue;
    const candidate = reference(card);
    if (!candidate || !contains(candidate.name) || !contains(candidate.set)) continue;
    const key = JSON.stringify([words(candidate.name), words(candidate.set), candidate.year, code]);
    if (match && identity !== key) return null;
    // A checklist may lack the category stored with a personal copy.
    // Keep a specific type, and still reject two competing known types.
    if (match && candidate.type !== match.type) {
      if (candidate.type === "other") continue;
      if (match.type !== "other") return null;
    }
    match = candidate;
    identity = key;
  }
  if (!match) return null;
  return {
    ...match, local: true, confidence: "medium", variantStatus: "unclear",
    evidence: "The back matches the inventory name, set, year and printed number #" + match.number + ".",
    uncertainties: ["Check the finish and exact variant on this copy."],
  };
}
