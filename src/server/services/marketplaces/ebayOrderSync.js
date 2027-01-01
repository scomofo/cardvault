import { all, get, run } from "../../database.js";
import { uid } from "../../routes/shared.js";
import { saleCost } from "../saleCost.js";
import { settleProviderOrder } from "./settlement.js";
import { checkedAccount } from "../../integrations/ebay/ebayListingCheckClient.js";
import { markListingSold } from "../listingStateSync.js";

function matchLine(line) {
  const rows = all(`SELECT l.*, c.id AS channel_id, c.status AS channel_status, i.cost_basis, i.cost_basis_known, i.price_estimate
    FROM listing_channels c JOIN listings l ON l.id = c.listing_id JOIN user_items i ON i.id = l.card_id
    WHERE c.marketplace='ebay' AND c.external_listing_id IS NOT NULL
      AND c.external_listing_id != 'ebay-' || substr(l.id,1,12) AND c.status IN ('active','revised','sold','ended') AND
      ${line.legacyItemId ? "c.external_listing_id = ?" : "'CV-' || l.id = ?"}`, [line.legacyItemId || line.sku]);
  if (rows.length !== 1 || line.quantity !== 1 || line.salePrice == null || line.salePrice < 0) return null;
  return { listing: rows[0], line };
}

function orderConflicts(order, matches) {
  const listingIds = new Set(matches.map(({ listing }) => listing.id));
  const cardIds = new Set(matches.map(({ listing }) => listing.card_id));
  if (cardIds.size !== matches.length || (order?.listing_id && !listingIds.has(order.listing_id))) return true;
  if (order && all(`SELECT listing_id FROM sales WHERE order_id=?
      UNION SELECT listing_id FROM ebay_order_lines WHERE order_id=?`,
  [order.id, order.id]).some((s) => !listingIds.has(s.listing_id))) return true;
  for (const { listing } of matches) {
    const sales = all("SELECT id,listing_id,order_id FROM sales WHERE listing_id=? OR card_id=?", [listing.id, listing.card_id]);
    if (sales.length > 1 || sales.some((sale) => sale.listing_id !== listing.id || (sale.order_id && sale.order_id !== order?.id))) return true;
  }
  return false;
}

function saveLine({ listing, line }, order, synced) {
  const sale = get("SELECT * FROM sales WHERE listing_id=?", [listing.id]);
  const saleId = sale?.id || uid();
  const costBasis = sale?.cost_basis ?? saleCost(listing);
  // A buyer's shipping charge is not evidence of the cost of postage.
  // Preserve shipping and packaging costs recorded after the initial sync.
  const net = costBasis == null ? null : Math.round((line.payoutAmount - costBasis - (sale?.shipping_cost || 0)
    - (sale?.packaging_cost || 0) - (sale?.grading_cost || 0)) * 100) / 100;
  run(`INSERT INTO sales (id,card_id,order_id,card_name,card_set,sale_price,cost_basis,platform,buyer_handle,
       tax_collected,payout_amount,net_profit,listing_id,date) VALUES (?,?,?,?,?,?,?,'ebay',?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET order_id=excluded.order_id, buyer_handle=excluded.buyer_handle,
         sale_price=excluded.sale_price, cost_basis=excluded.cost_basis, tax_collected=excluded.tax_collected,
         payout_amount=excluded.payout_amount, net_profit=excluded.net_profit`,
  [saleId, listing.card_id, order.id, listing.card_name, listing.card_set, line.salePrice, costBasis,
    order.buyer_handle, line.taxCollected, line.payoutAmount, net, listing.id, order.sold_at]);
  markListingSold(listing.id, line.salePrice, order.sold_at);
  run("UPDATE listings SET last_sync_at=?, publish_error=NULL WHERE id=?", [synced.syncedAt, listing.id]);
  run("UPDATE listing_channels SET status='sold', last_sync_at=?, publish_error=NULL, updated_at=datetime('now') WHERE id=?",
    [synced.syncedAt, listing.channel_id]);
  run(`UPDATE user_items SET status='sold', listing_status='ended', sale_status='sold', profit_realized=?,
       sold_at=?, updated_at=datetime('now') WHERE id=?`, [net, order.sold_at, listing.card_id]);
  return get("SELECT * FROM sales WHERE id=?", [saleId]);
}

// Called inside one immediate transaction. One provider order owns the parcel,
// each physical card owns one sales row. A sync of any line refreshes them all.
export function syncEbayOrder(listing, channel, synced, metadata) {
  const { orderLines, orderShipping, orderTax, paymentStatus } = synced.payload;
  const externalId = metadata.externalOrderId;
  const matches = orderLines.map(matchLine).filter(Boolean);
  const related = new Map();
  if (externalId) {
    for (const row of all("SELECT * FROM orders WHERE platform='ebay' AND external_order_id=?", [externalId])) related.set(row.id, row);
  }
  const listingIds = new Set([listing.id, ...matches.map((m) => m.listing.id)]);
  for (const id of listingIds) {
    for (const row of all(`SELECT * FROM orders WHERE listing_id=? OR id IN
      (SELECT order_id FROM sales WHERE listing_id=? UNION SELECT order_id FROM ebay_order_lines WHERE listing_id=?)`,
    [id, id, id])) {
      related.set(row.id, row);
    }
  }
  const existing = related.values().next().value;
  const account = checkedAccount();
  for (const id of listingIds) {
    const receipt = get("SELECT account_key FROM ebay_listing_checks WHERE listing_id=? AND used_at IS NOT NULL", [id]);
    if (receipt && receipt.account_key !== account.key) return { order: null, sale: null };
  }
  for (const id of related.keys()) {
    const linked = get("SELECT account_key FROM ebay_parcels WHERE order_id=?", [id]);
    if (linked && linked.account_key !== account.key) return { order: null, sale: null };
  }
  if (existing?.sale_id && (!existing.external_order_id || existing.platform !== "ebay")) return { order: null, sale: null };
  // Never merge legacy duplicate rows silently or allow a second label.
  if (related.size > 1 || (existing && (existing.platform !== "ebay" || (existing.external_order_id && externalId !== existing.external_order_id)))) {
    for (const id of related.keys()) run("UPDATE orders SET payment_status='needs_review' WHERE id=?", [id]);
    return { sale: null, order: get("SELECT * FROM orders WHERE id=?", [existing.id]) };
  }

  const parcel = existing && get("SELECT * FROM ebay_parcels WHERE order_id=?", [existing.id]);
  if (parcel?.modified_at && Date.parse(synced.payload.modified) < Date.parse(parcel.modified_at)) return { order: existing, sale: null };
  let payment = paymentStatus;
  if (synced.payload.fulfilled && parcel?.upload_state === "confirmed" && synced.payload.matchedPayment) payment = "paid";
  if (!externalId || !orderLines.length || matches.length !== orderLines.length || !matches.some((m) => m.listing.channel_id === channel.id)
      || orderConflicts(existing, matches)) payment = "needs_review";
  // An older response arriving late cannot reopen a refunded/cancelled order.
  if (existing?.sale_id && !parcel) payment = "needs_review";
  const wasReversed = ["refunded", "cancelled"].includes(existing?.payment_status);
  if (wasReversed && !["refunded", "cancelled"].includes(payment)) return { order: existing, sale: null };
  const orderId = existing?.id || uid();
  const total = Math.round(orderLines.reduce((sum, line) => sum + (line.salePrice ?? 0), 0) * 100) / 100;
  run(`INSERT INTO orders (id,listing_id,item_id,platform,external_order_id,buyer_handle,sale_price,shipping_charge,
         tax_collected,destination_country,destination_postal_code,payment_status,fulfillment_status,sold_at)
       VALUES (?,?,?,'ebay',?,?,?,?,?,?,?,?,'pending',?)
       ON CONFLICT(id) DO UPDATE SET payment_status=excluded.payment_status,
         external_order_id=excluded.external_order_id, buyer_handle=COALESCE(excluded.buyer_handle,orders.buyer_handle),
         sale_price=excluded.sale_price, shipping_charge=excluded.shipping_charge, tax_collected=excluded.tax_collected,
         destination_country=COALESCE(excluded.destination_country,orders.destination_country),
         destination_postal_code=COALESCE(excluded.destination_postal_code,orders.destination_postal_code)`,
  [orderId, listing.id, listing.card_id, externalId, metadata.buyerHandle, total, orderShipping, orderTax,
    metadata.destinationCountry, metadata.destinationPostalCode, payment,
    Number.isFinite(Date.parse(synced.payload.created)) ? synced.payload.created : synced.syncedAt]);
  const lines = orderLines.map(({ lineItemId, quantity }) => ({ lineItemId, quantity }));
  run(`INSERT INTO ebay_parcels(order_id, account_key, lines, modified_at) VALUES(?,?,?,?)
    ON CONFLICT(order_id) DO UPDATE SET lines=excluded.lines,modified_at=COALESCE(excluded.modified_at,ebay_parcels.modified_at)`,
  [orderId, account.key, JSON.stringify(lines), synced.payload.modified || null]);
  const order = get("SELECT * FROM orders WHERE id=?", [orderId]);
  for (const match of matches) {
    run("INSERT OR IGNORE INTO ebay_order_lines(order_id,listing_id,item_id) VALUES (?,?,?)",
      [orderId, match.listing.id, match.listing.card_id]);
  }
  run(`INSERT INTO listing_channel_events(id,listing_channel_id,event_type,status,payload) VALUES (?,?,'sync',?,?)`,
    [uid(), channel.id, payment, JSON.stringify(synced)]);
  if (payment !== "paid") {
    settleProviderOrder(order, synced.payload);
    return { order, sale: null };
  }
  const sales = matches.map((match) => saveLine(match, order, synced));
  settleProviderOrder(order, synced.payload);
  const primary = sales.find((sale) => sale.listing_id === order.listing_id);
  if (primary) run("UPDATE orders SET sale_id=? WHERE id=?", [primary.id, order.id]);
  return { order: get("SELECT * FROM orders WHERE id=?", [order.id]), sale: get("SELECT * FROM sales WHERE order_id=? AND listing_id=?", [order.id,listing.id]) };
}
