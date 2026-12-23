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

const detailLimits = { artist: 120, designYear: 9, variant: 80, note: 240 };
const maxDetails = 8;

// Checklist hints are for inspection only. Keep them outside the card identity.
export function referenceDetail(row) {
  const detail = {};
  for (const [field, limit] of Object.entries(detailLimits)) {
    const raw = row?.[field];
    if (field === "designYear") {
      if (/^(?:18|19|20)\d{2}(?:\/(?:(?:18|19|20)?\d{2}))?$/.test(text(raw))) detail.designYear = text(raw);
      continue;
    }
    if (typeof raw !== "string") continue;
    const value = raw.replace(/[ \t\r\n]+/g, " ").trim();
    if (!value || value.length > limit || /^[=+@-]|[\p{Cc}\p{Cf}]|:\/\/|www\.|data:|sk-[a-z0-9_-]{12,}/iu.test(value)) continue;
    detail[field] = value;
  }
  return Object.keys(detail).length ? detail : null;
}

function backClues(backText, lockedSet = "") {
  const printed = fold(typeof backText === "string" ? backText : "");
  const codes = new Set(), excluded = new Set();
  // A bare number can be a jersey number, stat, date, or serial. Require a
  // printed marker unless the whole token is a distinctive collector code.
  const labels = /(?:#|\bno(?:\.|(?=[\s:#]|\d))|\b(?:number|card)\b)[\s:#]*(?=[a-z0-9/-]*\d)([a-z0-9]+(?:[-/][a-z0-9]+)*)(?![\p{L}\p{N}/-]|\.\d)/gu;
  const rest = printed.replace(labels, (match, code, index) => {
    // "Team Card 2021" contains a name and season. Keep both for verification.
    if (season.test(code) && /^card\s+\d/.test(match)) return match;
    if (/\b(?:jersey|uniform|rank|serial)\s*$/.test(printed.slice(0, index))) excluded.add(code);
    else codes.add(code);
    return " ";
  });
  const tokens = new Set(rest.split(/[^\p{L}\p{N}/-]+/u));
  if (!codes.size) {
    // A set token such as Project70 is not a second number. Explicitly
    // labelled codes above always count, even if they also occur in the set.
    const setTokens = new Set(fold(lockedSet).split(/[^\p{L}\p{N}/-]+/u));
    for (const token of tokens) if (/^[a-z]{2,}-?\d{2,}/.test(token) && !setTokens.has(token)) codes.add(token);
  }
  return { codes, tokens, rest, excluded };
}

function parseBack(backText) {
  const { codes, tokens, rest } = backClues(backText);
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
  const { match } = resolveReference(catalog, code, years[0], (candidate) => contains(candidate.name) && contains(candidate.set));
  if (!match) return null;
  return {
    ...match, local: true, confidence: "medium", variantStatus: "unclear",
    evidence: "The back matches the inventory name, set, year and printed number #" + match.number + ".",
    uncertainties: ["Check the finish and exact variant on this copy."],
  };
}

function resolveReference(catalog, code, year, accepts) {
  let match = null, identity = "", checklist;
  const details = new Map();
  let truncated = false;
  for (const card of catalog) {
    if (!card || text(card.year) !== year) continue;
    if (codeKey(storedNumber(card)) !== code) continue;
    const candidate = reference(card);
    if (!candidate || !accepts(candidate)) continue;
    const key = JSON.stringify([words(candidate.name), words(candidate.set), candidate.year, code]);
    if (match && identity !== key) return { ambiguous: true };
    if (card.checklist) {
      checklist = card.checklist;
      const detail = !truncated && referenceDetail(card);
      if (detail) {
        const id = JSON.stringify(detail);
        if (details.size < maxDetails) details.set(id, detail);
        else if (!details.has(id)) truncated = true;
      }
    }
    // A checklist may lack the category stored with a personal copy.
    // Keep a specific type, and still reject two competing known types.
    if (match && candidate.type !== match.type) {
      if (candidate.type === "other") continue;
      if (match.type !== "other") return { ambiguous: true };
    }
    match = candidate;
    identity = key;
  }
  if (details.size) match.referenceDetails = [...details.values()];
  if (truncated) match.referenceDetailsTruncated = true;
  return { match, checklist };
}

const includesPhrase = (sentence, phrase) => (" " + words(sentence) + " ").includes(" " + words(phrase) + " ");

// Only a seller-selected number area may supply an unlabelled numeric code.
// A contradiction stops this scan before the cloud fallback can spend a credit.
export function lockedClues(backText, numberText, lock) {
  const { codes, tokens, rest, excluded } = backClues(backText, lock.set);
  const area = lock.region ? fold(text(numberText)) : "";
  const crop = area.match(/^(?:card\s+)?(?:(?:no\.?|number)\s*[:#]?\s*)?#?\s*([a-z0-9]+(?:[-/][a-z0-9]+)*)$/);
  const cropped = crop ? codeKey(crop[1]) : "";
  if (cropped) codes.add(cropped);
  const multiple = area.split(/\s+/).filter((token) => codeKey(token)).length > 1;
  if (multiple || codes.size > 1 || (cropped && excluded.has(cropped))) {
    throw new Error("Conflicting printed numbers. Review the card and its number area.");
  }
  const years = [...tokens].filter((token) => season.test(token));
  const sets = [...rest.matchAll(/^\s*set\s*:\s*(.+)$/gmi)];
  // Season tables and copyright dates often accompany the actual issue year.
  // A labeled, contradicting issue year still overrides any matching stat.
  const labels = [...rest.matchAll(/^\s*(?:issue year|year|season)\s*:\s*(\d{4}(?:[-/]\d{2}(?:\d{2})?)?)/gmi)];
  if ((years.length && !years.includes(lock.year)) || labels.some(([, year]) => year !== lock.year) ||
      sets.some(([, set]) => words(set) !== words(lock.set))) {
    throw new Error("The printed set or year disagrees with the set lock. Review the photos.");
  }
  return { code: codeKey(codes.values().next().value), rest, cropped: !!cropped };
}

export function matchLockedCard({ code, rest, cropped }, catalog, lock) {
  if (!code || !Array.isArray(catalog)) return null;
  const { match, checklist, ambiguous } = resolveReference(catalog, code, lock.year, (card) => {
    if (words(card.set) === words(lock.set)) return true;
    if (!includesPhrase(lock.set, card.set) && includesPhrase(rest, card.set)) {
      throw new Error("A different set appears on the back. Review the card and set lock.");
    }
    return false;
  });
  if (ambiguous) throw new Error("Multiple cards match this set and number. Review the player and card type.");
  if (!match) return null;
  if (!includesPhrase(rest, match.name)) {
    throw new Error("The printed player name could not be verified for #" + match.number + ". Review the card.");
  }
  return {
    ...match, local: true, locked: true, confidence: "high", variantStatus: "unclear",
    ...(checklist && { checklist }),
    evidence: "Set lock matches the printed name and #" + match.number +
      (cropped ? " in the saved number area." : " on the back."),
    uncertainties: ["Check the finish and exact variant on this copy."],
  };
}

export function checkLockedSuggestion(suggestion, lock, code) {
  if (!lock) return suggestion;
  if ((suggestion.set && words(suggestion.set) !== words(lock.set)) ||
      (suggestion.year && suggestion.year !== lock.year) ||
      (code && suggestion.number && codeKey(suggestion.number) !== code)) {
    throw new Error("The suggested identity conflicts with the set lock or printed number. Review the card.");
  }
  return suggestion;
}
