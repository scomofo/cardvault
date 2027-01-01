import { knownCost } from "./valuation.js";
import { validCollection } from "./sync/changeJournal.js";

export async function loadServerSalesState({
  actionQueueAPI,
  ordersAPI,
  listingsAPI,
  salesAPI,
  itemsAPI,
}) {
  // An omitted key means "leave the current collection alone". An empty
  // array is authoritative only if it came from a successful read.
  const sources = { actionQueue: actionQueueAPI, orders: ordersAPI, listings: listingsAPI, sales: salesAPI, catalog: itemsAPI };
  const keys = Object.keys(sources);
  const results = await Promise.allSettled(keys.map(async (key) => {
    const rows = await sources[key].list();
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
      throw new Error("Invalid collection");
    }
    if (key !== "actionQueue" && !validCollection(rows)) {
      throw new Error("Missing or duplicate record id");
    }
    return rows;
  }));
  const state = { failed: [] };
  results.forEach((result, i) => {
    if (result.status === "fulfilled") state[keys[i]] = result.value;
    else state.failed.push(keys[i]);
  });
  return state;
}

export function summarizeMarketplaceSyncResults(results, marketplace = "marketplace") {
  const entries = Array.isArray(results) ? results : [];
  const failed = entries.find((entry) => entry?.error);
  if (failed) return { type: "error", message: `Sync failed: ${failed.error}` };
  const conflicts = entries.flatMap((entry) => entry?.reconciliation?.conflicts || []);
  if (conflicts.length > 0) {
    const firstMessage = conflicts.find((conflict) => conflict?.message)?.message;
    return {
      type: "warning",
      message: `Sync needs review: ${firstMessage || "marketplace conflict detected"}`,
    };
  }

  const held = entries.find((entry) => {
    const payment = entry?.order?.paymentStatus || entry?.order?.payment_status;
    return payment && payment !== "paid";
  });
  if (held) {
    const payment = held.order.paymentStatus || held.order.payment_status;
    return { type: "warning", message: `Order ${payment.replaceAll("_", " ")}. Shipping is on hold.` };
  }

  if (entries.some((entry) => entry?.sale && entry?.order)) {
    return {
      type: "success",
      message: `Synced ${marketplace} sale and created order`,
    };
  }

  const status = entries
    .map((entry) => entry?.synced?.status)
    .find(Boolean);

  if (status) {
    return {
      type: "info",
      message: `Refreshed ${marketplace} status: ${status}`,
    };
  }

  return {
    type: "info",
    message: `No ${marketplace} marketplace channel to sync`,
  };
}

export function summarizeMarketplaceCrosspostResults(results) {
  const entries = Array.isArray(results) ? results : [];
  const marketplaces = Array.from(new Set(
    entries
      .map((entry) => entry?.marketplace)
      .filter(Boolean),
  ));

  if (marketplaces.length === 0) {
    return {
      type: "info",
      message: "No additional marketplaces were added",
    };
  }

  return {
    type: "success",
    message: `Crosspost ready: ${marketplaces.join(", ")}`,
  };
}

export function buildManualSaleFulfillment({
  idFactory,
  listing,
  card,
  feeRate,
  fees: enteredFees,
  salePrice,
  trackingNumber,
  previousAttempt,
  soldAt,
}) {
  const parsedPrice = parseFloat(salePrice);
  const price = Number.isNaN(parsedPrice) ? listing.startPrice : parsedPrice;
  const fees = enteredFees ?? Math.round(price * feeRate * 100) / 100;
  const costBasis = card ? knownCost(card) : null;
  const shipping = parseFloat(listing.shipping) || 0;
  const netProfit = costBasis == null ? null : Math.round((price - costBasis - fees - shipping) * 100) / 100;
  const tracking = trackingNumber?.trim();
  // A timeout can follow a committed sale. Retry the same immutable request,
  // including both record IDs and the original timestamp.
  const previous = previousAttempt?.sale;
  if (previous && previous.cardId === listing.cardId && previous.listingId === listing.id
    && previous.platform === listing.platform && previous.salePrice === price
    && previous.fees === fees && previous.shippingCost === shipping
    && previous.costBasis === costBasis && (previous.trackingNumber || "") === (tracking || "")
    && (!soldAt || previous.date === soldAt)) return previousAttempt;
  soldAt ??= new Date().toISOString();
  const id = idFactory();
  const orderId = idFactory();

  const sale = {
    id,
    orderId,
    cardId: listing.cardId,
    cardName: listing.cardName,
    cardSet: listing.cardSet ?? listing.set ?? card?.set,
    salePrice: price,
    costBasis,
    platform: listing.platform,
    fees,
    shippingCost: shipping,
    netProfit,
    date: soldAt,
    listingId: listing.id,
    ...(tracking ? { trackingNumber: tracking } : {}),
  };

  const order = {
    id: orderId,
    saleId: id,
    listingId: listing.id,
    itemId: listing.cardId,
    cardName: listing.cardName,
    platform: listing.platform,
    salePrice: price,
    fees,
    shippingCharge: shipping,
    paymentStatus: "paid",
    // Entering a tracking number is not physical dispatch confirmation.
    fulfillmentStatus: "pending",
    soldAt,
    ...(tracking ? { trackingNumber: tracking } : {}),
  };

  return { sale, order };
}

export function hydrateManualSale(hydrateCollections, { sale, order, item, listing }) {
  hydrateCollections({
    sales: [sale],
    orders: [order],
    catalog: [item],
    ...(listing ? { listings: [listing] } : {}),
  }, { merge: true });
}

// The gross and refund belong to the order. Count the refund once even
// when an order contains multiple cards, and hold incomplete profit totals.
export function saleSummary(sales, orders) {
  const byId = new Map(orders.map((order) => [order.id, order]));
  const pending = new Set(sales.filter((s) => s.netProfit == null && s.orderId).map((s) => s.orderId));
  const seen = new Set();
  let revenue = 0, profit = 0;
  const lines = sales.map((sale) => {
    const order = byId.get(sale.orderId);
    const cleared = !order || order.paymentStatus === "paid"
      || (["refunded", "cancelled"].includes(order.paymentStatus) && order.settlementSource);
    if (cleared) {
      revenue += Math.round(sale.salePrice * 100);
      if (order && !seen.has(order.id)) {
        revenue -= Math.round((order.refundAmount || 0) * 100);
        seen.add(order.id);
      }
    }
    if (!cleared || pending.has(sale.orderId) || sale.netProfit == null) return { ...sale, netProfit: null };
    profit += Math.round(sale.netProfit * 100);
    return sale;
  });
  const waiting = lines.filter((sale) => sale.netProfit == null).length;
  return { lines, waiting, revenue: revenue / 100, profit: waiting && waiting === lines.length ? null : profit / 100 };
}
