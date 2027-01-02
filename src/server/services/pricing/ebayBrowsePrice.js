import { searchBrowse } from "../../integrations/ebay/ebayBrowse.js";
import { dollarsToCents, normalizePricingPayload } from "./pricingMapper.js";

// Browse returns active asking prices. Keep these as references, separate
// from realized sales, listing recommendations and portfolio valuations.
function buildQuery(item) {
  const parts = [
    item?.year,
    item?.card_set || item?.set,
    item?.player_name || item?.name,
    item?.card_number ? `#${item.card_number}` : null,
    item?.parallel || null, item?.serial_number || null, item?.grading_company || null, item?.grade || null,
  ]
    .map((part) => (part == null ? "" : String(part).trim()))
    .filter(Boolean);
  return parts.join(" ");
}

function summarizePrices(items) {
  const prices = items
    .map((entry) => Number(entry?.price))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (prices.length === 0) return null;
  const low = prices[0];
  const high = prices[prices.length - 1];
  const average = prices.reduce((sum, value) => sum + value, 0) / prices.length;
  const median = prices.length % 2 === 0
    ? (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
    : prices[Math.floor(prices.length / 2)];
  return { low, high, average, median, prices };
}

/**
 * Fetch an active-listing pricing snapshot from eBay Browse.
 *
 * `search` is injectable for unit tests. On any failure (missing creds,
 * network, timeout, empty response) returns `null` so the pricing service
 * can fall back to another source rather than crash the pipeline.
 *
 * @param {object} item user_items row (or equivalent lookup shape)
 * @param {{ search?: typeof searchBrowse, limit?: number }} [options]
 * @returns {Promise<object|null>} normalized pricing payload or null
 */
export async function fetchEbayBrowsePrice(item, { search = searchBrowse, limit = 15 } = {}) {
  const query = buildQuery(item);
  if (!query) return null;

  let results;
  try {
    results = await search(query, { limit });
  } catch {
    return null;
  }
  if (!results || !Array.isArray(results.items) || results.items.length === 0) return null;

  const matches = results.items.filter((row) => row?.currency === "CAD" && Number.isFinite(Number(row.price)) && Number(row.price) > 0);
  const summary = summarizePrices(matches);
  if (!summary) return null;

  return normalizePricingPayload({
    source: "ebay-browse-active",
    catalogCardId: item?.catalog_card_id || null,
    observedAt: new Date().toISOString(),
    conditionBucket: "active",
    marketPriceCents: dollarsToCents(summary.median),
    averagePriceCents: dollarsToCents(summary.average),
    lowPriceCents: dollarsToCents(summary.low),
    highPriceCents: dollarsToCents(summary.high),
    lastCompPriceCents: 0,
    sampleSize: summary.prices.length,
    comps: matches
      .map((entry) => ({
        compDate: null,
        compPriceCents: dollarsToCents(entry.price),
        title: entry.title || null,
        url: entry.url || null,
        grade: null,
        conditionBucket: "active",
      })),
    rawPayload: {
      query,
      total: results.total,
      itemCount: matches.length,
      currency: "CAD",
    },
  });
}
