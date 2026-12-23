// GPT-6 Luna Standard, checked 2026-12-22. The app sends individual Responses
// requests. A stack of cards does not qualify for OpenAI's Batch API discount.
// https://developers.openai.com/api/docs/models/gpt-6-luna
// https://developers.openai.com/api/docs/pricing
export const DEFAULT_COSTS = {
  cards: 1000, local: 0, searches: 0, warning: 5, fx: 1.4, averages: false,
  // Planning examples, not observed usage. Image includes BOTH reduced photos.
  image: 1200, text: 500, photoOutput: 200, researchInput: 4000, researchOutput: 250,
  inputRate: 0.10, cachedRate: 0.01, writeRate: 0.125, outputRate: 0.50, searchRate: 10,
};

// [minimum, maximum, whole numbers only]. Keep form and saved value checks in sync.
export const COST_LIMITS = {
  cards: [1, 1e7, true], local: [0, 100], searches: [0, 100], warning: [0, 1e6], fx: [0.01, 100],
  image: [0, 100000, true], text: [0, 100000, true], photoOutput: [0, 400, true],
  researchInput: [0, 272000, true], researchOutput: [0, 500, true],
  inputRate: [0, 10000], cachedRate: [0, 10000], writeRate: [0, 10000],
  outputRate: [0, 10000], searchRate: [0, 10000],
};

export function validCostField(key, value) {
  const [min, max, whole] = COST_LIMITS[key];
  return Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value));
}

export function costSettings(data) {
  const settings = { ...DEFAULT_COSTS, averages: data?.averages === true };
  for (const key of Object.keys(COST_LIMITS)) {
    if (validCostField(key, data?.[key])) settings[key] = data[key];
  }
  return settings;
}

// Reported input already includes images and any reported search context.
// Each input token belongs to just one of these three price categories.
function tokenCost({ input, output, cached = 0, cacheWrites = 0 }, rates) {
  const regular = input - cached - cacheWrites;
  return (regular * rates.inputRate + cached * rates.cachedRate +
    cacheWrites * rates.writeRate + output * rates.outputRate) / 1e6;
}

export function estimateCosts({ identify, research }, settings) {
  const identifyUsd = tokenCost(identify, settings);
  const researchTokens = tokenCost(research, settings);
  const assumedSearches = research.requests - (research.measuredRequests ?? 0);
  const fee = settings.searchRate / 1000;
  const researchUsd = researchTokens + ((research.searches ?? 0) + assumedSearches) * fee;
  const photo = settings.averages && identify.requests
    ? identifyUsd / identify.requests
    : tokenCost({ input: settings.text + settings.image, output: settings.photoOutput }, settings);
  const perLookup = settings.averages && research.requests
    ? researchTokens / research.requests
    : tokenCost({ input: settings.researchInput, output: settings.researchOutput }, settings);
  return {
    identifyUsd, researchUsd, assumedSearches, recordedUsd: identifyUsd + researchUsd,
    photo, research: perLookup + fee, fee,
  };
}

export function projectBatch(costs, settings, cards = settings.cards) {
  // Expected counts may be fractional. Rounding here biases small batches.
  const ids = cards * (100 - settings.local) / 100;
  const searches = cards * settings.searches / 100;
  const usd = ids * costs.photo + searches * costs.research;
  return { ids, searches, fees: searches * costs.fee, usd, cad: usd * settings.fx };
}

export function spendingWarning(threshold, recordedCad, nextCad) {
  if (!threshold) return null;
  const reached = (total) => total >= threshold * (1 - Number.EPSILON);
  if (reached(recordedCad)) return "recorded";
  return reached(recordedCad + nextCad) ? "projected" : null;
}

const currencyFormats = [2, 4, 6].map((maximumFractionDigits) =>
  new Intl.NumberFormat("en-CA", { minimumFractionDigits: 2, maximumFractionDigits }));

export function formatCost(amount) {
  if (amount > 0 && amount < 1e-6) return "<0.000001";
  // Remove floating-point noise at half steps only when formatting the result.
  const rounded = Number(amount.toPrecision(14));
  return currencyFormats[rounded < 0.1 ? 2 : rounded < 1 ? 1 : 0].format(rounded);
}
