import { get, run, runInImmediateTransaction } from "../database.js";
import { ITEM_FIELD_MAP, LISTING_FIELD_MAP, SALE_FIELD_MAP } from "../mappers/fieldMaps.js";
import { toCamel } from "../mappers/recordMappers.js";
import { markListingSold } from "./listingStateSync.js";
import { saleCost } from "./saleCost.js";
import { readOrders } from "./orderRead.js";

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function validatedAmount(amount, field) {
  if (typeof amount !== "number" || amount < 0 || !Number.isSafeInteger(Math.round(amount * 100))) {
    reject(400, `${field} must be a non-negative amount`);
  }
  return Math.round(amount * 100) / 100;
}

function loadReceipt(saleId, orderId, cardId, listingId) {
  return {
    sale: toCamel(get("SELECT * FROM sales WHERE id = ?", [saleId]), SALE_FIELD_MAP),
    order: readOrders(orderId)[0],
    item: toCamel(get("SELECT * FROM user_items WHERE id = ?", [cardId]), ITEM_FIELD_MAP),
    listing: listingId ? toCamel(get("SELECT * FROM listings WHERE id = ?", [listingId]), LISTING_FIELD_MAP) : null,
  };
}

// Check every sibling listing, even when a sale request omits the listing ID.
export function manualSaleConflict(cardId) {
  if (!cardId) return null;
  if (get("SELECT 1 FROM grouped_draft_items WHERE item_id=?", [cardId])) return "Release this group reservation in Batch before selling a single copy.";
  const exposed = get(`SELECT l.id FROM listings l LEFT JOIN listing_channels c ON c.listing_id=l.id
      WHERE l.card_id=? AND (
        l.publish_status IN ('publishing','publish_unknown','needs_review','handoff_submitted','handoff_accepted','handoff_exception')
        OR c.status IN ('publishing','publish_unknown','needs_review','handoff_submitted','handoff_accepted','handoff_exception')
        OR (l.status NOT IN ('sold','ended') AND l.external_listing_id IS NOT NULL
          AND l.external_listing_id != '' AND l.external_listing_id != l.platform || '-' || substr(l.id,1,12))
        OR (c.status IN ('active','revised') AND COALESCE(c.external_listing_id,'') != c.marketplace || '-' || substr(l.id,1,12))
      ) LIMIT 1`, [cardId]);
  return exposed ? "Sync the marketplace order or end the live listing before recording a separate sale. Resolve any pending publication or handoff first." : null;
}

// A manual sale is a single paid order for one physical inventory record.
// The two IDs are supplied by the caller and remain stable across retries.
export function recordManualSale(input) {
  const { id, orderId, cardId, listingId = null, platform, date } = input;
  for (const [key, value] of Object.entries({ id, orderId, cardId, platform, date, ...(listingId !== null ? { listingId } : {}) })) {
    if (typeof value !== "string" || !value.trim()) reject(400, `${key} is required`);
  }
  if (!Number.isFinite(Date.parse(date))) reject(400, "Invalid sale date");
  if (input.trackingNumber != null && (typeof input.trackingNumber !== "string" || input.trackingNumber.trim().length > 120)) {
    reject(400, "Invalid tracking number");
  }
  const tracking = input.trackingNumber?.trim() || null;
  const price = validatedAmount(input.salePrice, "salePrice");
  const fees = validatedAmount(input.fees ?? 0, "fees");
  const shipping = validatedAmount(input.shippingCost ?? 0, "shippingCost");

  return runInImmediateTransaction(() => {
    const sale = get("SELECT * FROM sales WHERE id = ?", [id]);
    const order = get("SELECT * FROM orders WHERE id = ?", [orderId]);
    if (sale || order) {
      // A replay returns current state, even if the order has since shipped.
      // Never upsert the stale pending order or original shipping estimate.
      const receipt = get("SELECT original_fees FROM manual_sale_receipts WHERE order_id=?", [orderId]);
      if (!sale || !order || sale.order_id !== orderId || order.sale_id !== id ||
          sale.card_id !== cardId || order.item_id !== cardId ||
          sale.listing_id !== listingId || order.listing_id !== listingId ||
          sale.platform !== platform || sale.sale_price !== price || sale.date !== date ||
          order.shipping_charge !== shipping || (receipt?.original_fees ?? sale.fees) !== fees ||
          (sale.tracking_number !== tracking && !get("SELECT 1 FROM shipments WHERE order_id = ?", [orderId]))) {
        reject(409, "Sale or order ID already used by a different transaction");
      }
      return { created: false, receipt: loadReceipt(id, orderId, cardId, listingId) };
    }

    const item = get("SELECT * FROM user_items WHERE id = ?", [cardId]);
    if (!item) reject(404, "Card not found");
    if (item.status === "sold" || item.sale_status === "sold" ||
        get("SELECT 1 FROM sales WHERE card_id = ? OR listing_id = ?", [cardId, listingId]) ||
        get("SELECT 1 FROM ebay_order_lines WHERE item_id = ? OR listing_id = ?", [cardId, listingId]) ||
        get("SELECT 1 FROM orders WHERE item_id = ? OR listing_id = ?", [cardId, listingId])) {
      reject(409, "This card already has a sale or order. Check Sales before trying again.");
    }
    const conflict = manualSaleConflict(cardId);
    if (conflict) reject(409, conflict);
    if (listingId) {
      const listing = get("SELECT * FROM listings WHERE id = ?", [listingId]);
      if (!listing) reject(404, "Listing not found");
      if (listing.card_id !== cardId || listing.platform !== platform) reject(409, "Card or platform does not match listing");
      if (["sold", "ended"].includes(listing.status)) reject(409, "Listing is already closed");
    }

    const basis = saleCost(item);
    const profit = basis == null ? null : Math.round((price - basis - fees - shipping) * 100) / 100;
    run(`INSERT INTO sales (id, order_id, card_id, listing_id, card_name, card_set,
           platform, sale_price, cost_basis, fees, shipping_cost, net_profit, tracking_number, date)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, orderId, cardId, listingId, item.name, item.card_set, platform, price, basis, fees, shipping, profit, tracking, date]);
    run(`INSERT INTO orders (id, sale_id, item_id, listing_id, platform, sale_price,
           fees, shipping_charge, payment_status, fulfillment_status, sold_at)
         VALUES (?,?,?,?,?,?,?,?,'paid','pending',?)`,
    [orderId, id, cardId, listingId, platform, price, fees, shipping, date]);
    run("INSERT INTO manual_sale_receipts(order_id,original_fees) VALUES(?,?)", [orderId,fees]);
    if (listingId) markListingSold(listingId, price, date);
    run(`UPDATE user_items SET status = 'sold', sale_status = 'sold', profit_realized = ?,
         sold_at = ?, listing_status = CASE WHEN ? IS NOT NULL THEN 'ended' ELSE listing_status END,
         updated_at = datetime('now') WHERE id = ?`, [profit, date, listingId, cardId]);
    return { created: true, receipt: loadReceipt(id, orderId, cardId, listingId) };
  });
}
