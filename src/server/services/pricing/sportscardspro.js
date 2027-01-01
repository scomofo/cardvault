import { pricingIdentity } from "../../../lib/valuation.js";
import { normalizePricingPayload } from "./pricingMapper.js";

const LOOKUP_TIMEOUT_MS = 10_000;

async function fetchWithTimeout(url, options = {}, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("SportsCardsPro lookup timed out", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

// A provider headline estimate is insufficient evidence for a sold price.
// Require structured matching identity, completed amount, date and a source.
export function soldSnapshot(item, payload) {
  const identity = pricingIdentity(item);
  if (!identity || !Array.isArray(payload?.comps)) return null;
  const seen = new Set();
  const comps = payload.comps.filter((row) => {
    let link;
    try { link = new URL(row?.url); } catch { return false; }
    link.hash = "";
    if (!row || row.status !== "sold" || row.currency !== "CAD" || pricingIdentity(row) !== identity ||
        !Number.isSafeInteger(row.compPriceCents) || row.compPriceCents < 1 || row.compPriceCents > 100000000 ||
        typeof row.compDate !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(row.compDate) ||
        !Number.isFinite(Date.parse(row.compDate)) || Date.parse(row.compDate) > Date.now() ||
        link.protocol !== "https:" || link.username || link.password || seen.has(link.href)) return false;
    seen.add(link.href);
    return true;
  }).sort((a, b) => Date.parse(b.compDate) - Date.parse(a.compDate));
  if (!comps.length) return null;
  const prices = comps.map((row) => row.compPriceCents).sort((a, b) => a - b);
  const n = prices.length;
  return normalizePricingPayload({
    source: "sportscardspro", observedAt: new Date().toISOString(),
    catalogCardId: payload.catalogCardId || payload.cardId || null,
    conditionBucket: item.grade || item.condition,
    marketPriceCents: Math.round((prices[Math.floor((n - 1) / 2)] + prices[Math.floor(n / 2)]) / 2),
    averagePriceCents: Math.round(prices.reduce((sum, price) => sum + price, 0) / n),
    lowPriceCents: prices[0], highPriceCents: prices[n - 1],
    lastCompPriceCents: comps[0].compPriceCents, sampleSize: n, comps,
    rawPayload: { currency: "CAD", identity, evidence: "matched_sales" },
  });
}

/**
 * Fetch pricing data from SportsCardsPro API.
 * @param {object} itemOrLookup
 * @returns {Promise<object>}
 */
export async function fetchSportsCardsProPrice(itemOrLookup) {
  const apiBase = process.env.SPORTSCARDSPRO_API_BASE;
  const apiKey = process.env.SPORTSCARDSPRO_API_KEY;

  if (!apiBase || !apiKey) {
    return null;
  }

  const response = await fetchWithTimeout(`${apiBase.replace(/\/$/, "")}/pricing/lookup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      name: itemOrLookup.name,
      year: itemOrLookup.year,
      set: itemOrLookup.card_set || itemOrLookup.set,
      cardNumber: itemOrLookup.card_number || itemOrLookup.number,
      player: itemOrLookup.player_name,
      parallel: itemOrLookup.parallel, rarity: itemOrLookup.rarity,
      type: itemOrLookup.type, sport: itemOrLookup.sport, team: itemOrLookup.team,
      manufacturer: itemOrLookup.manufacturer, condition: itemOrLookup.condition,
      grade: itemOrLookup.grade, gradingCompany: itemOrLookup.grading_company,
      serialNumber: itemOrLookup.serial_number, currency: "CAD",
    }),
  });

  if (!response.ok) {
    throw new Error(`SportsCardsPro lookup failed (${response.status})`);
  }

  return soldSnapshot(itemOrLookup, await response.json());
}
