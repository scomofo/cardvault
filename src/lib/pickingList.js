import { deriveSellerWorkflow } from "./sellerWorkflow.js";

const compare = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;
const text = (value) => String(value ?? "").trim();
const closed = new Set(["shipped", "dispatched", "in_transit", "delivered", "returned", "refunded", "cancelled", "canceled"]);

export function buildPickingList({ orders = [], sales = [], catalog = [] }) {
  const cards = new Map(catalog.map((card) => [card.id, card]));
  const byOrder = new Map(), byId = new Map();
  for (const sale of sales) {
    byId.set(sale.id, sale);
    const orderId = sale.orderId || sale.order_id;
    if (!orderId) continue;
    if (!byOrder.has(orderId)) byOrder.set(orderId, []);
    byOrder.get(orderId).push(sale);
  }

  const rows = [];
  let orderCount = 0;
  for (const order of deriveSellerWorkflow({ orders }).ship) {
    if (order.shippedAt || order.shipped_at || closed.has(order.shipmentStatus || order.shipment_status)) continue;
    orderCount++;
    const primary = order.itemId || order.item_id;
    const saleId = order.saleId || order.sale_id;
    const linked = byId.get(saleId);
    const lines = byOrder.get(order.id) || [linked && !linked.orderId && !linked.order_id ? linked : {}];
    const orderRef = text(order.externalOrderId || order.external_order_id) || order.id;
    lines.forEach((sale, index) => {
      const itemId = sale.cardId || sale.card_id || ((lines.length === 1 || sale.id === saleId) && primary);
      const card = cards.get(itemId);
      // An order's joined fields describe only its primary item. A different
      // line in the same parcel must never borrow that item's bin or name.
      const isPrimary = (itemId && itemId === primary) || (!primary && (lines.length === 1 || sale.id === saleId));
      const location = text(card?.storageLocation || card?.storage_location)
        || (isPrimary && text(order.storageLocation || order.storage_location)) || text(card?.binder);
      const name = text(card?.name || sale.cardName || sale.card_name)
        || (isPrimary && text(order.cardName || order.card_name)) || "Unidentified card";
      const set = card?.set || card?.cardSet || card?.card_set || sale.cardSet || sale.card_set;
      const number = text(card?.number ?? card?.cardNumber ?? card?.card_number).replace(/^#\s*/, "");
      const detail = [card?.year, set, number && "#" + number, card?.parallel].filter(Boolean).join(" · ");
      const line = lines.length > 1 ? (index + 1) + " of " + lines.length : "";
      const parcel = [order.platform, "Order " + orderRef, line].filter(Boolean).join(" · ");
      const id = JSON.stringify([order.id, sale.id || index, itemId, location, name, detail]);
      rows.push({ id, orderRef, name, detail, parcel, location });
    });
  }
  rows.sort((a, b) => Number(!a.location) - Number(!b.location) || compare(a.location, b.location)
    || compare(a.orderRef, b.orderRef) || compare(a.name, b.name));
  return { rows, orderCount, missing: rows.filter((row) => !row.location).length };
}
