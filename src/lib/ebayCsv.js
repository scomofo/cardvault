import { buildDraftContent, ungradedCardCondition } from "./listingContent.js";
import { catalogStatus } from "./valuation.js";

export function csvCell(value) {
  const text = String(value ?? "");
  // Quotation alone does not stop spreadsheet programs interpreting formulas.
  return '"' + (/^\s*[=+@-]/.test(text) ? "'" : "") + text.replace(/"/g, '""') + '"';
}

export function ebayCsvBlock(card, reserved) {
  if (catalogStatus(card) !== "inventory" || reserved.has(card.id) ||
      ![null, undefined, "", "not_listed", "ended", "ready_to_list"].includes(card.listingStatus)) return "Already listed, reserved, sold or in review";
  if (!card.name?.trim() || !card.year || !card.set || !card.number) return "Complete the identity";
  if (card.type !== "sports" || card.grade || card.gradingCompany || card.certNumber) return "Only raw sports singles";
  if (![true, 1].includes(card.conditionKnown) || !ungradedCardCondition(card.condition)) return "Inspect condition";
  if (!card.frontImgId || !card.backImgId || card.frontImgId === card.backImgId) return "Add both photos";
  return "";
}

export function exportFingerprint(card) {
  return JSON.stringify([card.id, card.frontImgId, card.backImgId, card.condition,
    card.name, card.year, card.set, card.number, card.parallel, card.serialNumber, card.playerName || card.name, card.rarity, card.team, card.manufacturer].map((field) => String(field ?? "")));
}

function money(value, min) {
  return /^\d+(?:\.\d{1,2})?$/.test(String(value)) && +value >= min && +value <= 1000000;
}

// Only caller-approved, explicit amounts in the selected listing currency.
// No calculated grades, seller notes, private photo URLs or estimated prices.
export function genEbayCSV(cards, shipFrom, currency, reviews, reserved = new Set()) {
  if (!cards.length || !shipFrom?.trim() || !["CAD", "USD"].includes(currency) || !(reviews instanceof Map)) {
    throw new Error("Select cards, enter your ship-from location and review the export.");
  }
  const site = currency === "CAD" ? "Canada" : "US";
  const header = [`Action(SiteID=${site}|Country=CA|Currency=${currency})`, "Category", "Title", "Description", "ConditionID",
    "Format", "StartPrice", "Quantity", "Duration", "Location", "ShippingService-1:Option", "ShippingService-1:Cost",
    "C:Player", "C:Season", "C:Set", "C:Parallel/Variety", "C:Graded", "CD:Card Condition"];
  const seen = new Set();
  const rows = cards.map((card) => {
    const review = reviews.get(card.id);
    if (seen.has(card.id) || ebayCsvBlock(card, reserved) || review?.approved !== true || review.currency !== currency ||
        review.fingerprint !== exportFingerprint(card) || !money(review.price, .01) || !money(review.shipping, 0) ||
        !review.service?.trim()) throw new Error("Check eligibility, price, postage and approval for every row.");
    seen.add(card.id);
    const content = buildDraftContent(card);
    return ["Add", "261328", content.listingTitle, content.listingDescription + (card.serialNumber ? "\nSerial number: " + card.serialNumber : ""), 4000, "FixedPrice",
      Number(review.price).toFixed(2), 1, "GTC", shipFrom.trim(), review.service.trim(), Number(review.shipping).toFixed(2),
      card.playerName || card.name, card.year, card.set, card.parallel, "No", ungradedCardCondition(card.condition).label];
  });
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}
