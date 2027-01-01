// CAD only. Keep a missing value or cost distinct from an explicit zero.
export function amount(value) {
  if (!["string", "number"].includes(typeof value) || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function knownCost(card) {
  const known = card.costBasisKnown ?? card.priceEstimate?.costBasisKnown;
  const cost = amount(card.costBasis);
  return known === false || known === 0 || (known == null && card.costBasisKnown === null && cost === 0) ? null : cost;
}

export function cardEstimate(card) {
  const estimate = card.priceEstimate;
  if (estimate?.currency && estimate.currency !== "CAD") return null;
  if (/active|asking|simulated/i.test([estimate?.evidence, estimate?.source].join(" "))) return null;
  if (estimate?.date && (!Number.isFinite(Date.parse(estimate.date)) || Date.parse(estimate.date) > Date.now())) return null;
  return amount(estimate?.mid);
}

export function valueSource(card) {
  if (cardEstimate(card) == null) return "Unpriced";
  switch (card.priceEstimate?.evidence) {
    case "matched_sales": return "Matched sales median";
    case "seller_estimate": return "Seller estimate";
    case "reviewed_sale": return "Seller-reviewed sale";
    case "ai_estimate_unverified": return "AI estimate · unverified";
    default: return "Unverified estimate";
  }
}

export function catalogStatus(card) {
  if (card.status === "sold" || card.saleStatus === "sold" || card.soldAt) return "sold";
  if (["listed", "active"].includes(card.status) || ["listed", "active"].includes(card.listingStatus) ||
      (Array.isArray(card.listedOn) && card.listedOn.length > 0)) return "listed";
  return "inventory";
}

export function summarizeCatalog(catalog) {
  const summary = { owned: 0, listed: 0, sold: 0, priced: 0, value: 0, gain: 0, comparable: 0 };
  for (const card of catalog) {
    const status = catalogStatus(card);
    if (status === "sold") {
      summary.sold++;
      continue;
    }
    summary.owned++;
    if (status === "listed") summary.listed++;
    const value = cardEstimate(card);
    if (value === null) continue;
    summary.priced++;
    summary.value += Math.round(value * 100);
    const cost = knownCost(card);
    if (cost !== null) {
      summary.comparable++;
      summary.gain += Math.round(value * 100) - Math.round(cost * 100);
    }
  }
  summary.value /= 100;
  summary.gain /= 100;
  return summary;
}

// Strict matching intentionally declines comparisons with incomplete identity.
// The grade/condition and serial are part of the comparison, not only the title.
export function pricingIdentity(card) {
  const clean = (value) => String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const name = card.playerName || card.player_name || card.name;
  const set = card.set || card.card_set || card.cardSet;
  const number = clean(card.number ?? card.card_number ?? card.cardNumber).replace(/^#\s*/, "");
  const grader = card.gradingCompany || card.grading_company;
  const condition = !card.grade ? card.condition : "";
  if (!card.grade && [false, 0].includes(card.conditionKnown ?? card.condition_known)) return "";
  if ([name, card.year, set, number, card.grade || condition].some((v) =>
    ["", "unknown", "n/a", "?"].includes(clean(v))) || Boolean(card.grade) !== Boolean(grader)) return "";
  return JSON.stringify([name, card.year, set, number, card.parallel || card.variant || "base", card.variation, card.rarity,
    card.serialNumber || card.serial_number, grader, card.grade, condition, card.type,
    card.manufacturer, card.team, card.sport].map(clean));
}

export function netProceeds(inputs) {
  const fields = ["price", "buyerShipping", "tax", "feePercent", "flatFee", "postage", "packaging", "grading", "other"];
  if (fields.some((field) => amount(inputs[field]) === null) || +inputs.price <= 0 || +inputs.feePercent > 100) return null;
  const cents = (field) => Math.round(+inputs[field] * 100);
  const gross = cents("price") + cents("buyerShipping");
  const fees = Math.round((gross + cents("tax")) * +inputs.feePercent / 100) + cents("flatFee");
  const net = gross - fees - cents("postage") - cents("packaging") - cents("grading") - cents("other");
  return { fees: fees / 100, net: net / 100, profit: amount(inputs.cost) == null ? null : (net - cents("cost")) / 100 };
}
