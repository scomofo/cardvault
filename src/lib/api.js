import { apiPath } from "./apiBase.js";
import { getToken } from "./authApi.js";
import { readCatalogPages } from "./catalogPages.js";

const DEFAULT_TIMEOUT_MS = 15_000;

function getStoredProxyToken() {
  try {
    if (typeof localStorage === "undefined") return "";
    return localStorage.getItem("cv_proxy_token") || "";
  } catch {
    return "";
  }
}

export function getAuthToken() {
  // Session auth (seller_password deployments) and the proxy token
  // (PROXY_TOKEN API-only deployments) share the Authorization header.
  // PROXY_TOKEN is blank when using the built-in UI, so the session token
  // takes precedence; fall back to the stored proxy token when no session.
  return getToken() || getStoredProxyToken();
}

async function request(path, options = {}) {
  const { method = "GET", body, timeoutMs = DEFAULT_TIMEOUT_MS, responseType = "json" } = options;
  const headers = { "Content-Type": "application/json" };
  if (options.inventoryPage) headers["X-CardVault-Page"] = "1";
  const authToken = getAuthToken();
  if (authToken) headers["Authorization"] = `Bearer ${authToken}`;
  const opts = {
    method,
    headers,
  };
  if (body) opts.body = JSON.stringify(body);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  opts.signal = controller.signal;

  let res;
  try {
    res = await fetch(apiPath(path), opts);
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Request timed out — check your connection and try again", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const apiError = new Error(err.error || `API error ${res.status}`);
    apiError.status = res.status;
    throw apiError;
  }
  return responseType === "blob" ? res.blob() : res.json();
}

function toQuery(params) {
  if (!params) return "";
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v != null && v !== "") q.set(k, v);
  });
  const s = q.toString();
  return s ? `?${s}` : "";
}

// User Items (catalog)
export const itemsAPI = {
  list: (params, onProgress) => readCatalogPages((offset, revision) =>
    request(`/items${toQuery(offset ? { ...params, offset, revision } : params)}`, { inventoryPage: true }), onProgress),
  get: (id) => request(`/items/${id}`),
  pricing: (id) => request(`/items/${encodeURIComponent(id)}/pricing`),
  create: (data) => request("/items", { method: "POST", body: data }),
  update: (id, data) => request(`/items/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/items/${id}`, { method: "DELETE" }),
  bulkEdit: (items, patch) => request("/items/bulk-edit", { method: "POST", body: { items, patch } }),
  bulkCreate: (items) => request("/items/bulk", { method: "POST", body: { items }, timeoutMs: 60_000 }),
};

// Sales
export const salesAPI = {
  recordManual: async ({ sale }) => {
    const saved = await request("/sales/manual", { method: "POST", body: sale });
    if (saved?.sale?.id !== sale.id || saved?.order?.id !== sale.orderId ||
        saved?.sale?.orderId !== sale.orderId || saved?.order?.saleId !== sale.id ||
        saved?.item?.id !== sale.cardId || (saved?.listing?.id ?? null) !== (sale.listingId ?? null)) {
      throw new Error("Missing or inconsistent sale confirmation. Retry with the same details.");
    }
    return saved;
  },
  list: () => request("/sales"),
  create: (data) => request("/sales", { method: "POST", body: data }),
  update: (id, data) => request(`/sales/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/sales/${id}`, { method: "DELETE" }),
};

export const ordersAPI = {
  dispatch: (id, data) => request(`/orders/${id}/dispatch`, { method: "POST", body: data }),
  list: () => request("/orders"),
  create: (data) => request("/orders", { method: "POST", body: data }),
  update: (id, data) => request(`/orders/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/orders/${id}`, { method: "DELETE" }),
};

// Listings
export const imagesAPI = {
  read: (id) => request(`/images/${encodeURIComponent(id)}`, { responseType: "blob" }),
  upload: (id, dataUrl, { onlyIfMissing = false } = {}) => request(`/images/${encodeURIComponent(id)}`, { method: "POST", body: { dataUrl, onlyIfMissing } }),
};

export const listingsAPI = {
  prepare: (body) => request("/listings/prepare", { method: "POST", body }),
  saveReview: (id, data) => request(`/listings/${id}/review`, { method: "POST", body: data }),
  readiness: (id) => request(`/listings/${id}/ebay-readiness`),
  checkEbay: (id) => request(`/listings/${encodeURIComponent(id)}/ebay-check`, { method: "POST", body: {}, timeoutMs: 90_000 }),
  recoverEbay: (id) => request(`/listings/${encodeURIComponent(id)}/ebay-recover`, { method: "POST", body: { confirmNotPublished: true } }),
  createDraft: (data) => request("/listings/draft", { method: "POST", body: data }),
  list: (params) => request(`/listings${toQuery(params)}`),
  create: (data) => request("/listings", { method: "POST", body: data }),
  update: (id, data) =>
    request(`/listings/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/listings/${id}`, { method: "DELETE" }),
};

export const ebaySellingAPI = {
  setup: () => request("/ebay/selling-setup"),
  policies: () => request("/ebay/selling-policies", { method: "POST", body: {}, timeoutMs: 60_000 }),
  saveSetup: (config) => request("/ebay/selling-setup", { method: "PUT", body: { config } }),
};

export const decisionsAPI = {
  list: (params) => request(`/decisions${toQuery(params)}`),
  evaluate: (data) => request("/decisions/evaluate", { method: "POST", body: data }),
  feedback: (id, data) => request(`/decisions/${id}/feedback`, { method: "POST", body: data }),
  calibration: () => request("/decisions/calibration"),
};

export const actionQueueAPI = {
  list: () => request("/action-queue"),
};

export const alertsAPI = {
  list: (params) => request(`/alerts${toQuery(params)}`),
  update: (id, data) => request(`/alerts/${id}`, { method: "PATCH", body: data }),
  dismissAll: (data = {}) => request("/alerts/dismiss-all", { method: "POST", body: data }),
};

export const pricingRecommendationsAPI = {
  list: (params) => request(`/pricing-recommendations${toQuery(params)}`),
  apply: (id) => request(`/pricing-recommendations/${id}/apply`, { method: "POST" }),
  dismiss: (id) => request(`/pricing-recommendations/${id}`, { method: "DELETE" }),
};

export const presetsAPI = {
  list: () => request("/batch-presets"),
  create: (data) => request("/batch-presets", { method: "POST", body: data }),
  update: (id, data) => request(`/batch-presets/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/batch-presets/${id}`, { method: "DELETE" }),
};

export const feeModelsAPI = {
  list: () => request("/fee-models"),
  upsert: (platform, data) => request(`/fee-models/${platform}`, { method: "PUT", body: data }),
  delete: (platform) => request(`/fee-models/${platform}`, { method: "DELETE" }),
};

export const dashboardAPI = {
  portfolio: () => request("/dashboard/portfolio", { method: "POST", body: {} }),
  get: () => request("/dashboard"),
};

export const identificationAPI = {
  identify: (data) => request("/identification/identify", { method: "POST", body: data }),
  confirm: (data) => request("/identification/confirm", { method: "POST", body: data }),
  correct: (data) => request("/identification/correct", { method: "POST", body: data }),
  updateSimilarity: (itemId) => request(`/identification/similarity/${itemId}`, { method: "POST" }),
  similarity: (itemId) => request(`/identification/similarity/${itemId}`),
  dataset: () => request("/identification/dataset"),
  mineHardCases: () => request("/identification/hard-cases", { method: "POST" }),
};

export const automationAPI = {
  identifyAndPrice: (itemId, data) =>
    request(`/automation/identify-price/${itemId}`, { method: "POST", body: data }),
  generateListings: (data) =>
    request("/automation/listings/generate", { method: "POST", body: data }),
  agingRepricing: (data) =>
    request("/automation/aging-repricing", { method: "POST", body: data }),
  refreshAllPricing: (data = {}) =>
    request("/automation/pricing/refresh-all", { method: "POST", body: data, timeoutMs: 900000 }),
  automateShipment: (orderId, data) =>
    request(`/automation/shipping/${orderId}`, { method: "POST", body: data }),
  validateCanadaPost: (data) =>
    request("/automation/shipping/canada-post/validation", { method: "POST", body: data }),
  transmitCanadaPostManifest: (data) =>
    request("/automation/shipping/canada-post/manifest", { method: "POST", body: data }),
  canadaPostManifests: () =>
    request("/automation/shipping/canada-post/manifests"),
  canadaPostManifestArtifactUrl: (runId, artifactId) =>
    apiPath(`/automation/shipping/canada-post/manifests/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}`),
  actionQueue: () => request("/automation/action-queue"),
  duplicates: (params) => request(`/automation/duplicates${toQuery(params)}`),
  marketTrends: () => request("/automation/market-trends", { method: "POST" }),
  acquisitionDecision: (data) =>
    request("/automation/acquisition-decision", { method: "POST", body: data }),
  bundles: () => request("/automation/bundles"),
  grading: (params) => request(`/automation/grading${toQuery(params)}`),
  cashflow: () => request("/automation/cashflow"),
};

export const marketplacesAPI = {
  list: async () => {
    const payload = await request("/marketplaces");
    return Array.isArray(payload?.marketplaces) ? payload.marketplaces : [];
  },
  connections: () => request("/marketplace-connections"),
  connect: (data) => request("/marketplace-connections", { method: "POST", body: data }),
  testConnection: (id, data = {}) => request(`/marketplace-connections/${id}/test`, { method: "POST", body: data }),
  publish: (data) => request("/marketplaces/publish", { method: "POST", body: data, timeoutMs: data.checkId ? 90_000 : DEFAULT_TIMEOUT_MS }),
  revise: (data) => request("/marketplaces/revise", { method: "POST", body: data }),
  end: (data) => request("/marketplaces/end", { method: "POST", body: data }),
  crosspost: (data) => request("/marketplaces/crosspost", { method: "POST", body: data }),
  sync: (data) => request("/marketplaces/sync", { method: "POST", body: data }),
  channels: (listingId) => request(`/marketplaces/listings/${listingId}/channels`),
  export: (data) => request("/marketplaces/export", { method: "POST", body: data }),
  submitHandoff: (data) => request("/marketplaces/handoff/submit", { method: "POST", body: data }),
};

export const shippingProvidersAPI = {
  connections: () => request("/shipping-provider-connections"),
  connect: (data) => request("/shipping-provider-connections", { method: "POST", body: data }),
  update: (id, data) => request(`/shipping-provider-connections/${id}`, { method: "PUT", body: data }),
  test: (id, data = {}) => request(`/shipping-provider-connections/${id}/test`, { method: "POST", body: data }),
};

// Trades
export const tradesAPI = {
  list: () => request("/trades"),
  create: (data) => request("/trades", { method: "POST", body: data }),
  update: (id, data) =>
    request(`/trades/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/trades/${id}`, { method: "DELETE" }),
};

// Watchlist
export const watchlistAPI = {
  list: () => request("/watchlist"),
  create: (data) => request("/watchlist", { method: "POST", body: data }),
  update: (id, data) =>
    request(`/watchlist/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/watchlist/${id}`, { method: "DELETE" }),
};

// Gradings
export const gradingsAPI = {
  list: () => request("/gradings"),
  create: (data) => request("/gradings", { method: "POST", body: data }),
  update: (id, data) =>
    request(`/gradings/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/gradings/${id}`, { method: "DELETE" }),
};

// Purchases
export const purchasesAPI = {
  list: () => request("/purchases"),
  create: (data) => request("/purchases", { method: "POST", body: data }),
  update: (id, data) => request(`/purchases/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/purchases/${id}`, { method: "DELETE" }),
  importEbayCsv: (data) => request("/purchases/import/ebay-csv", { method: "POST", body: data, timeoutMs: 60_000 }),
};

// Settings
export const checklistAPI = {
  list: () => request("/checklists"),
  get: (version) => request("/checklists/" + encodeURIComponent(version), { timeoutMs: 60000 }),
  share: (name, cards, version) => request("/checklists", { method: "POST", body: { name, cards, version }, timeoutMs: 60000 }),
  remove: (version) => request("/checklists/" + encodeURIComponent(version), { method: "DELETE" }),
};

export const backupsAPI = {
  list: () => request("/backups"),
  create: (automatic = false) => request("/backups", { method: "POST", body: { automatic }, timeoutMs: 900000 }),
  verify: (id) => request("/backups/" + encodeURIComponent(id) + "/verify", { method: "POST", timeoutMs: 900000 }),
};

export const settingsAPI = {
  aiStatus: () => request("/ai/status"),
  saveAiKey: (key, provider = "anthropic") => request("/ai/key", { method: "POST", body: { key, provider } }),
  ebayStatus: () => request("/ebay/status"),
  saveEbayCredentials: (data) => request("/ebay/credentials", { method: "POST", body: data }),
  setEbayEnvironment: (sandbox) => request("/ebay/environment", { method: "POST", body: { sandbox } }),
  disconnectEbay: () => request("/ebay/disconnect", { method: "POST", body: {} }),
  get: () => request("/settings"),
  update: (data) => request("/settings", { method: "PUT", body: data }),
};

// Migration - send localStorage data to server
export const migrateAPI = {
  reset: (records) => request("/migrate/reset", { method: "POST", body: { confirmed: true, records }, timeoutMs: 60000 }),
  send: (data) => request("/migrate", { method: "POST", body: data, timeoutMs: 60_000 }),
};

// Reference data (SCCD)
export const refAPI = {
  leagues: () => request("/ref/leagues"),
  manufacturers: () => request("/ref/manufacturers"),
  teams: (params) => request(`/ref/teams${toQuery(params)}`),
  sets: (params) => request(`/ref/sets${toQuery(params)}`),
  players: (params) => request(`/ref/players${toQuery(params)}`),
  cards: (params) => request(`/ref/cards${toQuery(params)}`),
  parallels: (params) => request(`/ref/parallels${toQuery(params)}`),
};

// Listing templates
export const listingTemplatesAPI = {
  list: (platform) => request(`/listing-templates${platform ? `?platform=${encodeURIComponent(platform)}` : ""}`),
  create: (data) => request("/listing-templates", { method: "POST", body: data }),
  update: (id, data) => request(`/listing-templates/${id}`, { method: "PUT", body: data }),
  delete: (id) => request(`/listing-templates/${id}`, { method: "DELETE" }),
};

// Check if backend is available
export async function checkBackend() {
  try {
    await request("/settings", { timeoutMs: 2_000 });
    return true;
  } catch {
    return false;
  }
}

export const batchIntakeAPI = {
  keep: (body) => request("/batch/cards", { method: "POST", body }),
  share: (body) => request("/batch/shared", { method: "POST", body, timeoutMs: 60000 }),
  shared: () => request("/batch/shared"),
  resume: (id) => request(`/batch/shared/${encodeURIComponent(id)}`),
  groups: () => request("/batch/groups"),
  group: (id) => request(`/batch/groups/${encodeURIComponent(id)}`),
  saveGroup: (body) => request("/batch/groups", { method: "POST", body, timeoutMs: 60000 }),
  sellGroup: (id, body) => request(`/batch/groups/${encodeURIComponent(id)}/sale`, { method: "POST", body }),
  releaseGroup: (id, count) => request(`/batch/groups/${encodeURIComponent(id)}/release`, { method: "POST", body: { confirmed: true, count } }),
};

// Bounded individual operations; all batch progress is persisted server-side.
export const batchPublishAPI = {
  policies: () => request("/publish-batches/policies", { timeoutMs: 90000 }),
  recent: () => request("/publish-batches"),
  get: (id) => request(`/publish-batches/${id}`),
  create: (data) => request("/publish-batches", { method: "POST", body: data }),
  check: (id, row) => request(`/publish-batches/${id}/check/${row}`, { method: "POST", body: {}, timeoutMs: 180000 }),
  approve: (id, data) => request(`/publish-batches/${id}/approve`, { method: "POST", body: data, timeoutMs: 90000 }),
  next: (id) => request(`/publish-batches/${id}/process-next`, { method: "POST", body: {}, timeoutMs: 90000 }),
  cancel: (id) => request(`/publish-batches/${id}/cancel`, { method: "POST", body: {} }),
};

export const sellerAPI = {
  feed: () => request("/orders/ebay-feed"),
  sync: (body = {}) => request("/orders/ebay-feed/sync", { method: "POST", body, timeoutMs: 120_000 }),
  destination: (id) => request(`/orders/${encodeURIComponent(id)}/destination`, { method: "POST", body: {}, timeoutMs: 30_000 }),
  restock: (id, body) => request(`/orders/${encodeURIComponent(id)}/restock`, { method: "POST", body }),
  settlement: (id, body) => request(`/orders/${encodeURIComponent(id)}/settlement`, { method: "POST", body }),
  tracking: (id, body) => request(`/orders/${encodeURIComponent(id)}/ebay-dispatch`, { method: "POST", body, timeoutMs: 75_000 }),
  combined: (body) => request("/orders/combined-dispatch", { method: "POST", body, timeoutMs: 60_000 }),
};
