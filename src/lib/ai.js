// All AI calls go through the local proxy to keep the API key server-side.
import { prepareImageForAi } from "./imageForAi.js";
import { apiPath } from "./apiBase.js";
import { getAuthToken } from "./api.js";
import { normalizeIdentity } from "./aiIdentity.js";
import { identifyOnce } from "./identifyOnce.js";
import { recordTokenUsage } from "./tokenUsage.js";

const MODEL = "claude-sonnet-4-6";

class AiError extends Error {
  constructor(status) {
    const messages = {
      0: "Cannot reach CardVault. Check your connection and retry.",
      400: "AI could not read this request. Try a clear JPEG or PNG photo.",
      401: "AI access was denied. Sign in again and check the API key in Settings.",
      403: "AI access is restricted. Check your permissions and API key in Settings.",
      413: "The photo is too large. Try a smaller image.",
      422: "No card name was readable. Retake the photo or enter the details manually.",
      429: "Too many AI requests. Wait a minute before retrying.",
      499: "AI identification cancelled.",
      502: "AI returned an unreadable result. Retry or enter details manually.",
      503: "AI is unavailable. Check the selected API key in Settings and retry.",
      504: "AI took too long. Retry or enter details manually.",
    };
    super(messages[status] || "AI request failed. Check Settings or try again later.");
    this.status = status;
    if (status === 499) this.name = "AbortError";
  }
}

function parseMediaType(dataUrl) {
  return dataUrl.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,/)?.[1];
}

async function imageBlock(imageDataUrl) {
  if (typeof imageDataUrl !== "string" || !imageDataUrl.startsWith("data:image/")) throw new AiError(400);
  const preparedImage = await prepareImageForAi(imageDataUrl);
  const mediaType = parseMediaType(preparedImage);
  const data = preparedImage.split(",")[1];
  if (!mediaType || !data) throw new AiError(400);
  if (data.length > 10_000_000) throw new AiError(413);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new AiError(400);
  return { type: "image", source: { type: "base64", media_type: mediaType, data } };
}

async function postAi(path, payload, signal) {
  if (signal.aborted) throw new AiError(499);
  const headers = { "Content-Type": "application/json" };
  const token = getAuthToken();
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(apiPath(path), {
    method: "POST", signal, headers, body: JSON.stringify(payload),
  });
  if (path === "/ai/identify" && payload.provider === "openai") recordTokenUsage("identify", response.headers);
  if (path === "/ai/research") recordTokenUsage("research", response.headers);
  if (!response.ok) throw new AiError(response.status);
  try {
    return await response.json();
  } catch {
    throw new AiError(502);
  }
}

export function researchCard(card, signal) {
  return withDeadline((deadline) => postAi("/ai/research", { card }, deadline), signal, 65_000);
}

async function sendRequest({ images = [], prompt, ...params }, signal) {
  const parts = await Promise.all(images.map(imageBlock));
  const sides = parts.length === 2 ? "The first photo is the front and the second is the back of the same card. " : "";
  const content = parts.length ? [...parts, { type: "text", text: sides + prompt }] : prompt;
  const data = await postAi("/ai", { model: MODEL, ...params, messages: [{ role: "user", content }] }, signal);
  try {
    if (data.error || data.stop_reason === "max_tokens") throw new AiError(502);
    const text = data.content.filter((part) => part.type === "text").map((part) => part.text).join("").trim();
    const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gi, ""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.error) throw new AiError(502);
    return parsed;
  } catch {
    throw new AiError(502);
  }
}

async function withDeadline(operation, signal, timeoutMs = 30_000) {
  if (signal?.aborted) throw new AiError(499);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    // Include image preparation and response parsing in the same deadline.
    const interrupted = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", reject, { once: true });
    });
    return await Promise.race([operation(controller.signal), interrupted]);
  } catch (error) {
    if (controller.signal.aborted) throw new AiError(signal?.aborted ? 499 : 504);
    if (error instanceof AiError) throw error;
    throw new AiError(0);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// Older pricing and grading flows use null for an unavailable result.
function aiCall(payload) {
  return withDeadline((signal) => sendRequest(payload, signal), null, payload.tools ? 60_000 : 30_000)
    .catch(() => ({ error: true }));
}

export async function aiIdentifyCard(front, back = null, { signal, provider = "anthropic", checkLocal, beforeRequest } = {}) {
  if (signal?.aborted) throw new AiError(499);
  if (!["openai", "anthropic", "local"].includes(provider) || !front) throw new AiError(400);
  // Local-only requests must never reach a provider, including on an OCR miss.
  if (provider === "local") {
    const local = await checkLocal?.(signal);
    if (!local) throw new Error("No unique local match. Enter details or choose an AI provider.");
    return local;
  }
  return identifyOnce(front, back, { signal, provider, checkLocal }, async (preparedFront, preparedBack, sharedSignal) => {
    if (beforeRequest) await beforeRequest(sharedSignal);
    return withDeadline(async (requestSignal) => {
      const payload = { provider, front: preparedFront, back: preparedBack };
      const data = await postAi("/ai/identify", payload, requestSignal);
      if (!data || typeof data !== "object" || Array.isArray(data) || data.error) throw new AiError(502);
      const identity = normalizeIdentity(data);
      if (!identity) throw new AiError(422);
      return identity;
    }, sharedSignal);
  });
}

export async function aiRecognize(front, back = null, options) {
  return aiIdentifyCard(front, back, options).catch(() => null);
}

function validatePriceResult(data) {
  if (data.error) return null;
  return {
    cardName: String(data.cardName || ""),
    results: Array.isArray(data.results) ? data.results.map((r) => ({
      title: String(r.title || ""),
      price: Number(r.price) || 0,
      source: String(r.source || ""),
      date: String(r.date || ""),
      url: String(r.url || ""),
    })) : [],
    priceEstimate: {
      low: Number(data.priceEstimate?.low) || 0,
      mid: Number(data.priceEstimate?.mid) || 0,
      high: Number(data.priceEstimate?.high) || 0,
    },
    priceHistory: Array.isArray(data.priceHistory) ? data.priceHistory.map((h) => ({
      month: String(h.month || ""),
      avgPrice: Number(h.avgPrice) || 0,
    })) : [],
    cardInfo: {
      set: String(data.cardInfo?.set || ""),
      year: String(data.cardInfo?.year || ""),
      number: String(data.cardInfo?.number || ""),
      rarity: String(data.cardInfo?.rarity || ""),
      type: String(data.cardInfo?.type || "sports"),
    },
  };
}

function validateGradeResult(data) {
  if (data.error) return null;
  return {
    predictedGrade: String(data.predictedGrade || ""),
    confidence: String(data.confidence || "low"),
    centering: { score: String(data.centering?.score || ""), notes: String(data.centering?.notes || "") },
    corners: { score: String(data.corners?.score || ""), notes: String(data.corners?.notes || "") },
    edges: { score: String(data.edges?.score || ""), notes: String(data.edges?.notes || "") },
    surface: { score: String(data.surface?.score || ""), notes: String(data.surface?.notes || "") },
    summary: String(data.summary || ""),
    recommendation: String(data.recommendation || ""),
  };
}

export async function aiPrice(query) {
  const data = await aiCall({
    max_tokens: 1500,
    tools: [{ type: "web_search_20250305", name: "web_search" }],
    prompt: `Search trading card "${query}" for real eBay/TCGplayer sold prices. Return ONLY JSON: {"cardName":"","results":[{"title":"","price":0,"source":"eBay Sold","date":"Mar 2026","url":"https://..."}],"priceEstimate":{"low":0,"mid":0,"high":0},"priceHistory":[{"month":"Oct 2025","avgPrice":0}],"cardInfo":{"set":"","year":"","number":"","rarity":"","type":"sports"}}`,
  });
  return validatePriceResult(data);
}

/**
 * Visual Search: send a card photo to Claude with web search enabled.
 * Claude identifies the card from the image, then searches for real
 * sold prices — combining recognition + pricing in one call.
 */
export async function aiVisualSearch(front, back = null) {
  const data = await aiCall({
    images: back ? [front, back] : [front],
    max_tokens: 2000,
    tools: [{ type: "web_search_20250305", name: "web_search" }],
    prompt: `You are a trading card expert. Look at this card photo and:
1. Identify the card (player/character, set, year, card number)
2. Search eBay and TCGplayer for recent sold prices of this exact card
3. Estimate the market value in CAD

Return ONLY JSON:
{
  "cardName": "full card name",
  "name": "player/character name",
  "set": "set name",
  "year": "year",
  "number": "card number",
  "rarity": "rarity level",
  "parallel": "parallel/variant if any",
  "type": "sports|pokemon|mtg|yugioh|one_piece|lorcana|other",
  "confidence": "high|medium|low",
  "results": [{"title": "listing title", "price": 0, "source": "eBay Sold", "date": "Mar 2026", "url": "https://..."}],
  "priceEstimate": {"low": 0, "mid": 0, "high": 0},
  "priceHistory": [{"month": "Jan 2026", "avgPrice": 0}],
  "cardInfo": {"set": "", "year": "", "number": "", "rarity": "", "type": "sports"}
}`,
  });

  if (data.error) return null;

  // Merge recognition + price data
  return {
    // Recognition fields
    name: String(data.name || ""),
    set: String(data.set || data.cardInfo?.set || ""),
    year: String(data.year || data.cardInfo?.year || ""),
    number: String(data.number || data.cardInfo?.number || ""),
    rarity: String(data.rarity || data.cardInfo?.rarity || ""),
    parallel: String(data.parallel || ""),
    type: String(data.type || data.cardInfo?.type || "other"),
    confidence: String(data.confidence || "low"),
    // Price fields
    cardName: String(data.cardName || data.name || ""),
    results: Array.isArray(data.results) ? data.results.map((r) => ({
      title: String(r.title || ""),
      price: Number(r.price) || 0,
      source: String(r.source || ""),
      date: String(r.date || ""),
      url: String(r.url || ""),
    })) : [],
    priceEstimate: {
      low: Number(data.priceEstimate?.low) || 0,
      mid: Number(data.priceEstimate?.mid) || 0,
      high: Number(data.priceEstimate?.high) || 0,
    },
    priceHistory: Array.isArray(data.priceHistory) ? data.priceHistory.map((h) => ({
      month: String(h.month || ""),
      avgPrice: Number(h.avgPrice) || 0,
    })) : [],
    cardInfo: {
      set: String(data.cardInfo?.set || data.set || ""),
      year: String(data.cardInfo?.year || data.year || ""),
      number: String(data.cardInfo?.number || data.number || ""),
      rarity: String(data.cardInfo?.rarity || data.rarity || ""),
      type: String(data.cardInfo?.type || data.type || "sports"),
    },
  };
}

/**
 * Generate a Google Lens search URL from a base64 image.
 * This creates a data URL that can be opened to trigger Google's visual search.
 */
export function getGoogleLensUrl(searchQuery) {
  return `https://lens.google.com/search?p=${encodeURIComponent(searchQuery)}`;
}

export async function aiGradePredict(imageDataUrl) {
  const data = await aiCall({
    images: [imageDataUrl],
    max_tokens: 1000,
    prompt: 'Expert card grader: analyze this card photo. Evaluate centering, corners, edges, surface. Return ONLY JSON: {"predictedGrade":"9","confidence":"medium","centering":{"score":"9","notes":""},"corners":{"score":"9","notes":""},"edges":{"score":"9.5","notes":""},"surface":{"score":"9","notes":""},"summary":"","recommendation":""}',
  });
  return validateGradeResult(data);
}
