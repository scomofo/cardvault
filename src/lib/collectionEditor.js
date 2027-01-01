import { amount, knownCost, catalogStatus, pricingIdentity } from "./valuation.js";
import { normalizeDraftCondition } from "./batchDraft.js";

export const identityFields = [
  ["name", "Card or player"], ["year", "Year / season"], ["set", "Set"], ["number", "Card #"],
  ["parallel", "Parallel / variant"], ["serialNumber", "Serial #"], ["rarity", "Rarity"],
  ["manufacturer", "Manufacturer"], ["sport", "Sport"], ["team", "Team"], ["playerName", "Player"],
];
export const gradeFields = [["gradingCompany", "Grading company"], ["grade", "Grade"], ["certNumber", "Certificate #"]];
export const locationFields = [["binder", "Binder"], ["storageLocation", "Storage location"]];
const copyFields = [...identityFields, ...gradeFields, ...locationFields,
  ["notes"], ["acquisitionSource"], ["acquisitionDate"], ["type"]];

export function editModel(card) {
  const initial = Object.fromEntries(copyFields.map(([key]) => [key, String(card[key] ?? "")]));
  initial.acquisitionDate = initial.acquisitionDate.slice(0, 10);
  initial.costBasis = knownCost(card) ?? "";
  initial.condition = [true, 1].includes(card.conditionKnown) ? normalizeDraftCondition(card.condition) : "";
  return initial;
}

export function editPatch(card, values, replacements = {}) {
  const original = editModel(card);
  const patch = {};
  for (const [key] of copyFields) {
    if (values[key] !== original[key]) patch[key] = values[key].trim();
  }
  if (!values.name.trim()) throw new Error("Enter the card or player name.");
  if (!!values.grade.trim() !== !!values.gradingCompany.trim() || (values.certNumber.trim() && !values.grade.trim())) {
    throw new Error("For a graded card enter both a grade and a grading company.");
  }
  if (values.costBasis !== original.costBasis) {
    const cost = amount(values.costBasis);
    if (values.costBasis !== "" && (cost == null || cost > 1000000)) throw new Error("Enter a valid cost or leave it blank.");
    patch.costBasisKnown = cost !== null;
    patch.costBasis = cost ?? 0;
  }
  if (values.condition !== original.condition) {
    patch.condition = values.condition;
    patch.conditionKnown = Boolean(values.condition);
  }
  if (patch.name && card.playerName === card.name && !Object.hasOwn(patch, "playerName")) patch.playerName = patch.name;
  if ([...identityFields, ...gradeFields, ["condition"], ["type"]].some(([key]) => Object.hasOwn(patch, key))) {
    // An old version's estimate is not evidence for the newly corrected version.
    Object.assign(patch, { priceEstimate: null, marketPrice: 0, lastCompPrice: 0,
      averageCompPrice: 0, suggestedListingPrice: 0, minAcceptablePrice: 0, parallelId: null });
    if (card.costBasisKnown == null) patch.costBasisKnown ??= knownCost(card) !== null;
  }
  return { ...patch, ...replacements };
}

export function canChangeIdentity(card, listings) {
  return catalogStatus(card) === "inventory" && card.listingStatus !== "group_draft" &&
    !listings.some((row) => row.cardId === card.id && !["ended", "draft"].includes(row.status));
}

export function bulkLocationPatch(fields) {
  const patch = Object.fromEntries([...locationFields, ["acquisitionDate"], ["acquisitionSource"]].map(([key]) => [key, fields[key]?.trim()]).filter(([, value]) => value));
  if (String(fields.costBasis ?? "").trim()) {
    const cost = amount(fields.costBasis);
    if (cost == null || cost > 1000000) throw new Error("Enter a valid acquisition cost per card.");
    patch.costBasis = cost;
    patch.costBasisKnown = true;
  }
  if (!Object.keys(patch).length) throw new Error("Enter storage or acquisition details.");
  return patch;
}

export function reviewedValue(card, { price, evidence, source, date, confirmed }, today = new Date().toISOString().slice(0, 10)) {
  const mid = amount(price);
  if (mid == null || mid <= 0 || mid > 1000000) throw new Error("Enter a positive CAD amount.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || date > today) throw new Error("Enter a valid date through today.");
  const url = source?.trim() || "";
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { /* report below */ }
    if (parsed?.protocol !== "https:" || parsed.username || parsed.password) throw new Error("Use a public HTTPS source link.");
  }
  const match = pricingIdentity(card);
  if (evidence === "reviewed_sale") {
    if (!match) {
      throw new Error("Add a year, set, number, name and inspected condition before recording a comparison.");
    }
    if (!url || !confirmed) throw new Error("Provide the sale link and confirm the exact version, condition and final CAD price.");
  } else if (evidence !== "seller_estimate") throw new Error("Choose a supported source.");
  const entry = { price: mid, currency: "CAD", evidence, date, url, match };
  const history = Array.isArray(card.priceHistory) ? card.priceHistory : [];
  if (evidence === "reviewed_sale" && history.some((row) => row?.url === url && row.evidence === evidence)) {
    throw new Error("This sold listing is already recorded.");
  }
  return {
    priceEstimate: { mid, evidence, date, url, currency: "CAD", costBasisKnown: knownCost(card) !== null },
    priceHistory: [...history, entry],
  };
}

export function duplicateIds(catalog) {
  const byPrint = new Map();
  const duplicates = new Set();
  for (const card of catalog) {
    if (catalogStatus(card) === "sold" || !card.name || !card.set || !card.number || !card.year) continue;
    const key = JSON.stringify([card.name, card.year, card.set, String(card.number).replace(/^#/, ""),
      card.parallel || "base", card.type, card.serialNumber].map((value) => String(value ?? "").trim().toLowerCase()));
    if (byPrint.has(key)) {
      duplicates.add(byPrint.get(key));
      duplicates.add(card.id);
    } else byPrint.set(key, card.id);
  }
  return duplicates;
}
