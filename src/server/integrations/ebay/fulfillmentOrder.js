import { allocateAmount } from "../../services/marketplaces/allocateAmount.js";

function amount(field) {
  const raw = field?.value ?? field;
  if (raw == null || raw === "" || typeof raw === "boolean") return null;
  const n = Number(raw);
  return Number.isSafeInteger(Math.round(n * 100)) ? n : null;
}

function paymentStatus(order) {
  const cancel = order.cancelStatus?.cancelState;
  if (["CANCELED", "CANCELLED"].includes(cancel)) return "cancelled";
  if (cancel && !["NONE_REQUESTED", "NONE"].includes(cancel)) return "needs_review";
  if (["FULLY_REFUNDED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(order.orderPaymentStatus)) return "refunded";
  if (order.paymentSummary?.refunds?.length) return "needs_review";
  if (order.orderPaymentStatus !== "PAID") return "awaiting_payment";
  // The parcel may already be with the carrier. Never offer a duplicate label.
  if (order.orderFulfillmentStatus && order.orderFulfillmentStatus !== "NOT_STARTED") return "needs_review";
  return "paid";
}

function lineTax(line) {
  if (!Array.isArray(line.taxes) || !line.taxes.length) return null;
  const taxes = line.taxes.map((tax) => amount(tax.amount));
  return taxes.includes(null) ? null : taxes.reduce((sum, tax) => sum + tax, 0);
}

function totalOrLines(orderAmount, values) {
  return amount(orderAmount) ?? Math.round(values.reduce((sum, value) => sum + (value ?? 0), 0) * 100) / 100;
}

// The payout belongs to the entire order. Keep a stable line order for
// allocating indivisible cents even when eBay returns a different sequence.
export function fulfillmentOrder(order, matched) {
  const lines = [...order.lineItems].sort((a, b) =>
    String(a.lineItemId || a.legacyItemId || a.sku).localeCompare(String(b.lineItemId || b.legacyItemId || b.sku)));
  const prices = lines.map((line) => amount(line.lineItemCost) ?? amount(line.total)
    ?? (lines.length === 1 ? amount(order.pricingSummary?.priceSubtotal) ?? amount(order.pricingSummary?.total) : null));
  const payout = amount(order.paymentSummary?.totalDueSeller);
  const refunds = order.paymentSummary?.refunds || [];
  const refundAmount = refunds.length && refunds.every((r) => amount(r.amount) != null && amount(r.amount) >= 0)
    ? Math.round(refunds.reduce((n, r) => n + amount(r.amount), 0) * 100) / 100 : null;
  const foreign = [order.paymentSummary?.totalDueSeller, order.totalMarketplaceFee, order.pricingSummary?.total,
    order.pricingSummary?.priceSubtotal, order.pricingSummary?.deliveryCost, order.pricingSummary?.tax,
    ...lines.flatMap((l) => [l.lineItemCost, l.total, l.deliveryCost?.shippingCost, ...(l.taxes || []).map((tax) => tax.amount)]),
    ...refunds.map((r) => r.amount)]
    .some((field) => field?.currency && field.currency !== "CAD");
  const taxes = lines.map(lineTax);
  const shipping = lines.map((line) => amount(line.deliveryCost?.shippingCost));
  const orderTax = totalOrLines(order.pricingSummary?.tax, taxes);
  const orderShipping = totalOrLines(order.pricingSummary?.deliveryCost, shipping);
  const payouts = payout == null ? prices : allocateAmount(payout, prices);
  const taxShares = taxes.includes(null) ? allocateAmount(orderTax, prices) : taxes;
  const shippingShares = shipping.includes(null) ? allocateAmount(orderShipping, prices) : shipping;
  const orderLines = lines.map((line, index) => ({
    lineItemId: line.lineItemId || null, legacyItemId: line.legacyItemId || null, sku: line.sku || null,
    quantity: Number(line.quantity ?? 1), salePrice: prices[index], taxCollected: taxShares[index],
    shippingCharge: shippingShares[index], payoutAmount: payouts[index],
  }));
  return {
    ...orderLines[lines.indexOf(matched)], orderLines, orderShipping, orderTax, paymentStatus: foreign ? "needs_review" : paymentStatus(order),
    confirmedPayout: payout, orderFees: amount(order.totalMarketplaceFee), refundAmount,
    fullRefund: ["FULLY_REFUNDED","REFUNDED"].includes(order.orderPaymentStatus),
    matchedPayment: !foreign && paymentStatus({ ...order, orderFulfillmentStatus: undefined }) === "paid",
    created: order.creationDate, modified: order.lastModifiedDate, fulfilled: order.orderFulfillmentStatus === "FULFILLED",
    orderId: order.orderId || null, externalOrderId: order.orderId || null,
    buyerHandle: order.buyer?.username || order.buyer?.userId || null,
  };
}
