import { pricingIdentity } from "../../../lib/valuation.js";
import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { uid } from "../../routes/shared.js";
import { fetchSportsCardsProPrice } from "./sportscardspro.js";
import { fetchEbayBrowsePrice } from "./ebayBrowsePrice.js";
import {
  centsToDollars,
  recommendationFromSnapshot,
} from "./pricingMapper.js";

/**
 * Pick the default pricing source. Order of preference:
 *   1. PRICING_SOURCE env var (explicit override)
 *   2. "sportscardspro" if credentials are configured in env
 *   3. "ebay-browse" — real active-listing data, free, our fallback
 *
 * Historical note: the pipeline used to default to SportsCardsPro even
 * without credentials, in which case the adapter returned simulated data.
 * That meant `price_snapshots` accumulated seeded noise. We now skip that
 * path entirely unless SportsCardsPro is actually configured.
 */
function defaultPricingSource() {
  const override = process.env.PRICING_SOURCE;
  if (override) return override;
  if (process.env.SPORTSCARDSPRO_API_KEY && process.env.SPORTSCARDSPRO_API_BASE) {
    return "sportscardspro";
  }
  return "ebay-browse";
}

async function fetchPricingBySource(source, item) {
  if (source === "sportscardspro") return fetchSportsCardsProPrice(item);
  if (source === "ebay-browse") return fetchEbayBrowsePrice(item);
  throw new Error(`Unknown pricing source: ${source}`);
}

function insertSnapshot(itemId, snapshot) {
  const snapshotId = uid();
  run(
    `INSERT INTO price_snapshots
     (id, item_id, catalog_card_id, source, observed_at, condition_bucket,
      market_price_cents, average_price_cents, low_price_cents, high_price_cents,
      last_comp_price_cents, sample_size, raw_payload)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      snapshotId,
      itemId,
      snapshot.catalogCardId,
      snapshot.source,
      snapshot.observedAt,
      snapshot.conditionBucket,
      snapshot.marketPriceCents,
      snapshot.averagePriceCents,
      snapshot.lowPriceCents,
      snapshot.highPriceCents,
      snapshot.lastCompPriceCents,
      snapshot.sampleSize,
      JSON.stringify(snapshot.rawPayload),
    ],
  );

  for (const comp of snapshot.comps) {
    run(
      `INSERT INTO price_comps
       (id, snapshot_id, item_id, source, comp_date, comp_price_cents, title, url, grade, condition_bucket)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [
        uid(),
        snapshotId,
        itemId,
        snapshot.source,
        comp.compDate || null,
        comp.compPriceCents || 0,
        comp.title || null,
        comp.url || null,
        comp.grade || null,
        comp.conditionBucket || snapshot.conditionBucket,
      ],
    );
  }

  if (snapshot.source === "ebay-browse-active" || snapshot.sampleSize < 2) return { snapshotId, recommendations: {} };
  const recommendations = recommendationFromSnapshot(snapshot);
  const explanation = `Quick sale follows the last comp less 10%, market tracks the last comp, and premium leans toward the recent high range.`;

  for (const [strategy, recommendedPriceCents] of Object.entries(recommendations)) {
    if (strategy === "min_acceptable_price_cents") continue;
    run(
      `INSERT INTO pricing_recommendations
       (id, item_id, snapshot_id, strategy, recommended_price_cents, minimum_acceptable_price_cents, confidence, explanation)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        uid(),
        itemId,
        snapshotId,
        strategy,
        recommendedPriceCents,
        recommendations.min_acceptable_price_cents,
        snapshot.sampleSize >= 8 ? "high" : snapshot.sampleSize >= 4 ? "medium" : "low",
        explanation,
      ],
    );
  }

  run(
    `UPDATE user_items
     SET market_price = ?,
         suggested_listing_price = ?,
         min_acceptable_price = ?,
         last_comp_price = ?,
         average_comp_price = ?,
         updated_at = datetime('now')
     WHERE id = ?`,
    [
      centsToDollars(snapshot.marketPriceCents),
      centsToDollars(recommendations.market),
      centsToDollars(recommendations.min_acceptable_price_cents),
      centsToDollars(snapshot.lastCompPriceCents),
      centsToDollars(snapshot.averagePriceCents),
      itemId,
    ],
  );

  // Save the observed median, separately from recommended listing prices.
  // Never overwrite a value the collector entered or imported explicitly.
  const item = get("SELECT price_estimate, price_history FROM user_items WHERE id=?", [itemId]);
  let estimate, history;
  try {
    estimate = JSON.parse(item.price_estimate);
    history = JSON.parse(item.price_history) ?? [];
  } catch { return { snapshotId, recommendations }; }
  if (Array.isArray(history) && (!estimate || ["matched_sales", "ai_estimate_unverified"].includes(estimate.evidence))) {
    const date = snapshot.observedAt.slice(0, 10);
    const mid = centsToDollars(snapshot.marketPriceCents);
    const fields = { currency: "CAD", evidence: "matched_sales", date,
      source: snapshot.source, match: snapshot.rawPayload.identity, sampleSize: snapshot.sampleSize };
    const prior = history.filter((row) => !(row?.evidence === "matched_sales" && row.date === date && row.match === fields.match));
    run("UPDATE user_items SET price_estimate=?, price_history=? WHERE id=?", [
      JSON.stringify({ ...fields, mid, costBasisKnown: estimate?.costBasisKnown }),
      JSON.stringify([...prior, { ...fields, price: mid }]), itemId,
    ]);
  }
  return { snapshotId, recommendations };
}

const parsedSnapshotTtlHours = parseInt(process.env.SNAPSHOT_TTL_HOURS || "24", 10);
const SNAPSHOT_TTL_HOURS = Number.isFinite(parsedSnapshotTtlHours) && parsedSnapshotTtlHours > 0
  ? parsedSnapshotTtlHours
  : 24;

function getRecentSnapshot(itemId, ttlHours) {
  return get(
    `SELECT id FROM current_price_references
     WHERE item_id = ? AND datetime(observed_at) > datetime('now', ?)
     ORDER BY observed_at DESC LIMIT 1`,
    [itemId, `-${ttlHours} hours`],
  );
}

export async function refreshPricingForItem(itemId, { source, forceRefresh = false } = {}) {
  const item = get("SELECT * FROM user_items WHERE id = ?", [itemId]);
  if (!item) throw new Error("Item not found");

  if (!forceRefresh) {
    const cached = getRecentSnapshot(itemId, SNAPSHOT_TTL_HOURS);
    if (cached) return { ...getPricingForItem(itemId), outcome: "cached" };
  }

  const resolvedSource = source || defaultPricingSource();
  const snapshot = await fetchPricingBySource(resolvedSource, item);
  if (!snapshot) {
    // Source returned no data (e.g. eBay Browse found zero priced listings).
    // Return the most recent existing snapshot rather than writing a null row.
    return { ...getPricingForItem(itemId), outcome: "unavailable" };
  }
  runInImmediateTransaction(() => {
    const current = get("SELECT * FROM user_items WHERE id=?", [itemId]);
    if (!current || pricingIdentity(current) !== pricingIdentity(item) || current.updated_at !== item.updated_at) {
      throw new Error("Card changed during lookup. Check again.");
    }
    insertSnapshot(itemId, snapshot);
  });
  return { ...getPricingForItem(itemId), outcome: "refreshed" };
}

/**
 * Look up pricing by catalog card reference.
 * @param {object} lookup
 * @returns {Promise<object>}
 */
export async function lookupPricingByCatalogCard(lookup) {
  return fetchSportsCardsProPrice(lookup);
}

/**
 * Get historical price snapshots for an item.
 * @param {string} itemId
 * @returns {object[]}
 */
export function getPricingHistory(itemId) {
  return all(
    `SELECT * FROM current_price_references WHERE item_id = ? ORDER BY observed_at DESC, created_at DESC`,
    [itemId],
  );
}

/**
 * Get the most recent price snapshot for an item.
 * @param {string} itemId
 * @returns {object|null}
 */
export function getLatestPricing(itemId) {
  return get(
    `SELECT * FROM current_price_references WHERE item_id = ? ORDER BY observed_at DESC, created_at DESC LIMIT 1`,
    [itemId],
  );
}

/**
 * Get pricing recommendations for an item.
 * @param {string} itemId
 * @returns {object[]}
 */
export function getPricingRecommendations(itemId) {
  return all(
    `SELECT * FROM supported_prices WHERE item_id = ? ORDER BY created_at DESC`,
    [itemId],
  );
}

/**
 * Get current pricing data for an item including history and recommendations.
 * @param {string} itemId
 * @returns {{ latest: object|null, history: object[], recommendations: object[] }}
 */
export function getPricingForItem(itemId) {
  const latest = getLatestPricing(itemId);
  return {
    latest,
    history: getPricingHistory(itemId),
    recommendations: latest ? getPricingRecommendations(itemId).filter((price) => price.snapshot_id === latest.id) : [],
    comps: latest
      ? all(`SELECT * FROM price_comps WHERE snapshot_id = ? ORDER BY comp_date DESC, created_at DESC`, [
          latest.id,
        ])
      : [],
  };
}
