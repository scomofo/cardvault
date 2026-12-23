// Shared by the browser and the server. Never copy provider fields wholesale
// into inventory records, even when the model promises structured output.
export const CARD_TYPES = ["sports", "pokemon", "mtg", "yugioh", "one_piece", "lorcana", "other"];

function cleanText(value, limit) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  if (/^(?:unknown|unclear|n\/?a|none|null|undefined|not visible|unreadable|\?+|-+)$/i.test(text)) return "";
  if (/data:image\/|https?:\/\/|sk-[a-z0-9_-]{12,}/i.test(text)) return "";
  return text.slice(0, limit);
}

function printedCode(value, limit) {
  return cleanText(Number.isSafeInteger(value) ? String(value) : value, limit);
}

export function normalizeIdentity(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error) return null;
  const name = cleanText(data.name, 120);
  if (!name) return null;
  const evidence = cleanText(data.evidence, 400);
  const uncertainties = Array.isArray(data.uncertainties)
    ? data.uncertainties.map((item) => cleanText(item, 160)).filter(Boolean).slice(0, 5) : [];
  const type = cleanText(data.type, 20).toLowerCase();
  const confidence = cleanText(data.confidence, 10).toLowerCase();
  const variant = cleanText(data.variantStatus, 10).toLowerCase();
  const parallel = cleanText(data.parallel, 80);
  const supportedBase = variant === "base" && (!parallel || parallel.toLowerCase() === "base");
  const variantStatus = evidence && (supportedBase || variant === "variant") ? variant : "unclear";
  const year = printedCode(data.year, 12);
  return {
    name,
    set: cleanText(data.set, 120),
    year: /^\d{4}(?:[-/](?:\d{2}|\d{4}))?$/.test(year) ? year : "",
    number: printedCode(data.number, 40).replace(/^#\s*/, ""),
    parallel: variantStatus === "variant" ? parallel : "",
    rarity: cleanText(data.rarity, 60),
    type: CARD_TYPES.includes(type) ? type : "other",
    sport: cleanText(data.sport, 60),
    manufacturer: cleanText(data.manufacturer, 80),
    team: cleanText(data.team, 100),
    confidence: evidence && ["high", "medium"].includes(confidence) ? confidence : "low",
    evidence, uncertainties, variantStatus,
  };
}
