import { catalogStatus, cardEstimate } from "./valuation.js";

const normalized = (value) => String(value ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
function printKey(card) {
  const number = normalized(card.number).replace(/^#\s*/, "");
  if (!number || !normalized(card.name)) return null;
  return JSON.stringify([number, normalized(card.name), normalized(card.variant || card.parallel) || "base"]);
}

export function collectionSets(catalog, checklist) {
  const groups = new Map();
  function group(card) {
    const key = JSON.stringify([normalized(card.set), normalized(card.year)]);
    if (!groups.has(key)) groups.set(key, {
      key, set: card.set, year: card.year, owned: 0, matched: 0, value: 0, priced: 0,
      prints: new Map(), references: new Map(), missing: [], duplicates: [],
    });
    return groups.get(key);
  }
  for (const card of checklist) {
    const key = printKey(card);
    if (key && card.set && card.year) group(card).references.set(key, card);
  }
  for (const card of catalog) {
    if (!card.set || catalogStatus(card) === "sold") continue;
    const current = group(card);
    current.owned++;
    const value = cardEstimate(card);
    if (value != null) {
      current.value += value;
      current.priced++;
    }
    const key = printKey(card);
    if (!key) continue;
    if (!current.prints.has(key)) current.prints.set(key, []);
    current.prints.get(key).push(card);
  }
  for (const current of groups.values()) {
    for (const [key, card] of current.references) {
      if (current.prints.has(key)) current.matched++;
      else current.missing.push(card);
    }
    current.duplicates = [...current.prints.values()].filter((copies) => copies.length > 1);
    current.percent = current.references.size > 0 ? current.matched / current.references.size * 100 : null;
  }
  return [...groups.values()].sort((a, b) => Number(!!b.references.size) - Number(!!a.references.size) || b.owned - a.owned || String(a.set).localeCompare(b.set));
}
