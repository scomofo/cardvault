import { knownCost } from "../../lib/valuation.js";
import { ITEM_FIELD_MAP } from "../mappers/fieldMaps.js";
import { toCamel } from "../mappers/recordMappers.js";

// Legacy unpriced cards often have an implicit database default of zero.
// Only book an explicit free acquisition as a zero-cost sale.
export function saleCost(row) {
  return row ? knownCost(toCamel(row, ITEM_FIELD_MAP)) : null;
}
