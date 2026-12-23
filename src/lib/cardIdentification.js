import { checkLockedSuggestion } from "./ocrMatch.js";
import { normalizeIdentity } from "./aiIdentity.js";

const identityFields = ["name", "set", "year", "number", "type", "sport", "manufacturer", "team", "parallel", "rarity"];
const required = ["name", "set", "year", "number"];
const locked = (entry) => entry.stage === "saved" || entry.source === "inventory";
const manual = (entry, key) => entry.manualIdentityFields?.includes(key);

const comparable = (value) => String(value ?? "").toLowerCase().trim().replace(/\s+/g, " ");
function mentions(evidence, value) {
  // Avoid counting #10 as evidence for #1, or a year as a single-digit card number.
  const tokens = (text) => comparable(text).replace(/[^\p{L}\p{N}/-]+/gu, " ").trim();
  const target = tokens(value);
  return target && (" " + tokens(evidence) + " ").includes(" " + target + " ");
}

function disagreements(entry, suggestion, variantStatus) {
  return identityFields.filter((field) => {
    const current = comparable(entry.card[field]);
    if (field === "parallel" && variantStatus === "base" && current && current !== "base") return true;
    if (!suggestion[field] || (!current && !manual(entry, field))) return false;
    return (field === "number" ? current.replace(/^#\s*/, "") : current) !== comparable(suggestion[field]);
  });
}

function review(entry, identification) {
  const { confidence, evidence, uncertainties, variantStatus, suggestion } = identification;
  const reasons = [];
  if (!entry.frontImgId || !entry.backImgId || entry.frontImgId === entry.backImgId) reasons.push("Check both front and back photos.");
  if (confidence !== "high") reasons.push("The match has " + confidence + " confidence.");
  const missing = required.filter((key) => !suggestion[key]);
  if (missing.length) reasons.push("Verify the missing " + missing.join(", ") + ".");
  if (!mentions(evidence, suggestion.number)) reasons.push("Check the printed card number against the photos.");
  const parallel = comparable(suggestion.parallel);
  const base = variantStatus === "base" && (!parallel || parallel === "base") && mentions(evidence, "base");
  const variant = variantStatus === "variant" && parallel !== "base" && mentions(evidence, parallel);
  if (!base && !variant) reasons.push("Verify the exact parallel or base variant.");
  if (/\b(?:unclear|uncertain|unreadable|possibly|maybe|likely|cannot|not|no (?:clear|visible|evidence))\b/i.test(evidence)) reasons.push("The photo evidence is inconclusive.");
  if (suggestion.rarity && !mentions(evidence, suggestion.rarity)) reasons.push("Check the rarity against the photos.");
  const conflicts = disagreements(entry, suggestion, variantStatus);
  if (conflicts.length) reasons.push("Suggestion conflicts with your " + conflicts.join(", ") + ".");
  reasons.push(...uncertainties);
  return { ...identification, status: reasons.length ? "review" : "suggested", reasons, conflicts };
}

function fillBlanks(entry, suggestion, allowVariant) {
  const card = { ...entry.card }, generatedIdentity = { ...entry.generatedIdentity };
  let changed = false;
  for (const field of identityFields) {
    if (card[field] || manual(entry, field) || !suggestion[field]) continue;
    if ((field === "parallel" || field === "rarity") && !allowVariant) continue;
    generatedIdentity[field] = card[field] = suggestion[field];
    changed = true;
  }
  return changed ? { ...entry, card, generatedIdentity, identityConfirmed: false } : entry;
}

export function applyIdentification(entry, result) {
  if (locked(entry)) return entry;
  const { confidence = "low", variantStatus = "unclear", evidence = "", uncertainties = [], ...suggestion } = normalizeIdentity(result) || {};
  const identification = review(entry, { suggestion, confidence, variantStatus, evidence, uncertainties });
  const { conflicts } = identification;
  // A conflicting name or code may describe an entirely different card. Keep the
  // candidate for comparison without mixing it into the seller's existing card.
  const merged = !suggestion.name || conflicts.some((key) => required.includes(key) && entry.card[key])
    ? entry : fillBlanks(entry, suggestion, identification.status === "suggested");
  return { ...merged, identification, identityConfirmed: !conflicts.length && merged.identityConfirmed,
    confidenceLabel: confidence, stage: "review", error: null };
}

// A price lookup cannot establish a variant or replace a reviewed identification.
export function applyPriceSearchIdentity(entry, result) {
  if (locked(entry)) return entry;
  const suggestion = normalizeIdentity(result);
  const conflict = () => ({ ...entry, error: "Pricing result conflicts with this card. Check the set, year, number and variant.",
    priceConflict: { name: result.name, results: result.results || [] } });
  try { checkLockedSuggestion(result, entry.setLock); } catch { return conflict(); }
  if (!suggestion || disagreements(entry, { ...suggestion, parallel: result.parallel }).length) return conflict();
  const merged = entry.identityConfirmed || entry.identification?.suggestion ? entry : fillBlanks(entry, suggestion, false);
  if (entry.price || entry.priceEdited || !(result.priceEstimate?.mid > 0)) return merged;
  const price = String(result.priceEstimate.mid);
  return { ...merged, price, estimatedPrice: price };
}

export function editIdentityField(entry, field, value) {
  if (locked(entry)) return entry;
  const next = { ...entry, card: { ...entry.card, [field]: value }, error: null, reviewStamp: null };
  if (entry.card[field] !== value) {
    next.researchFlag = undefined;
    next.priceConflict = null;
  }
  if (entry.card[field] !== value && entry.card.priceEstimate?.evidence === "ai_estimate_unverified") {
    delete next.card.priceEstimate;
    delete next.card.priceHistory;
    if (!entry.priceEdited && entry.estimatedPrice === entry.price) next.price = "";
    next.estimatedPrice = null;
  }
  if (field === "condition") return { ...next, conditionConfirmed: false };
  if (!identityFields.includes(field)) return next;
  // An intentional blank and a seller retyping the same value are edits too.
  next.manualIdentityFields = [...new Set([...(entry.manualIdentityFields || []), field])];
  next.identityConfirmed = false;
  if (entry.identification?.suggestion) next.identification = review(next, entry.identification);
  return next;
}

export function replaceEntryPhoto(entry, side, imageId) {
  if (locked(entry) || !["front", "back"].includes(side)) return entry;
  const card = { ...entry.card };
  for (const [field, value] of Object.entries(entry.generatedIdentity || {})) {
    if (!manual(entry, field) && card[field] === value) card[field] = "";
  }
  if (card.priceEstimate?.evidence === "ai_estimate_unverified") {
    delete card.priceEstimate;
    delete card.priceHistory;
  }
  return { ...entry, card, [side + "ImgId"]: imageId, generatedIdentity: {},
    price: entry.estimatedPrice === entry.price && !entry.priceEdited ? "" : entry.price,
    estimatedPrice: null, identification: null, confidenceLabel: null, stage: "review",
    priceConflict: null, reviewStamp: null, researchFlag: undefined,
    identityConfirmed: false, conditionConfirmed: false, error: null };
}
