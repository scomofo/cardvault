import { matchScore } from "./search/globalSearch.js";

import { cardEstimate, catalogStatus } from "./valuation.js";
export { cardEstimate, catalogStatus, summarizeCatalog } from "./valuation.js";

export function catalogReturnFocusId(cards, origin) {
  if (!origin || cards.length === 0) return null;
  if (cards.some((card) => card.id === origin.id)) return origin.id;
  // A sold/deleted card may no longer match the current filter. Continue
  // at its previous position, or the preceding card if it was last.
  const index = Number.isInteger(origin.index) ? origin.index : 0;
  return cards[Math.min(Math.max(index, 0), cards.length - 1)].id;
}

// Unknown values/dates stay at the end in either sort direction.
function compareOptional(a, b, direction) {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return (a - b) * direction;
}

function timestamp(card) {
  const parsed = Date.parse(card.createdAt);
  return Number.isFinite(parsed) ? parsed : null;
}

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function filterCatalog(catalog, { binder = "", status = "all", search = "", sort = "date_desc" } = {}) {
  const filtered = catalog.filter((card) => {
    const state = catalogStatus(card);
    if (binder && card.binder !== binder) return false;
    if (status === "owned" && state === "sold") return false;
    if ((status === "listed" || status === "sold") && state !== status) return false;
    return !search.trim() || matchScore(card, search) > 0;
  });
  if (sort === "name_asc") return filtered.sort((a, b) => naturalOrder.compare(a.name || "", b.name || ""));
  const score = sort === "value_asc" || sort === "value_desc" ? cardEstimate : timestamp;
  const direction = sort === "date_asc" || sort === "value_asc" ? 1 : -1;
  // Parse each date or value only once even when sorting 50,000 copies.
  return filtered.map((card) => ({ card, value: score(card) }))
    .sort((a, b) => compareOptional(a.value, b.value, direction))
    .map(({ card }) => card);
}
