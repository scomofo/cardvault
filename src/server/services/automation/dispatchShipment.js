import { get, run, runInImmediateTransaction } from "../../database.js";
import { uid } from "../../routes/shared.js";
import { allocateAmount } from "../marketplaces/allocateAmount.js";
import { applyShippingCosts } from "./shippingLedger.js";

/** Explicit physical dispatch confirmation. Never invoked by label purchase. */
export function confirmShipmentDispatch(orderId, options = {}) {
  if (options.confirmed !== true) throw new Error("Confirm that the package has been handed to the carrier");
  const trackingNumber = options.trackingNumber == null ? null : String(options.trackingNumber).trim();
  if (trackingNumber && trackingNumber.length > 120) throw new Error("Tracking number is too long");
  for (const name of ["shippingCost", "packagingCost"]) {
    if (options[name] != null && (!Number.isFinite(Number(options[name])) || Number(options[name]) < 0)) throw new Error(`${name} must be a non-negative amount`);
  }
  return runInImmediateTransaction(() => recordDispatch(orderId, options, trackingNumber));
}

function recordDispatch(orderId, options, trackingNumber) {
  const order = get(`SELECT * FROM orders WHERE id = ?`, [orderId]);
  if (!order) throw new Error("Order not found");
  if (order.payment_status !== "paid") throw new Error("Confirm payment before dispatching");
  let shipment = get(`SELECT * FROM shipments WHERE order_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, [orderId]);
  if (["shipped", "delivered"].includes(order.fulfillment_status)) return shipment || order;
  if (["purchasing", "purchase_unknown"].includes(shipment?.label_status)) throw new Error("Resolve the uncertain label purchase with the provider before dispatch confirmation");
  if (shipment?.label_status === "purchased" && shipment.shipping_cost == null && options.shippingCost == null) {
    throw new Error("The carrier supplied no charge. Confirm the actual postage cost.");
  }
  const id = shipment?.id || uid();
  if (!shipment) {
    run(`INSERT INTO shipments (id, order_id, item_id, label_status, status) VALUES (?,?,?,'manual','pending')`, [id, orderId, order.item_id]);
  }
  run(`UPDATE shipments SET status = 'shipped', shipped_at = COALESCE(shipped_at, datetime('now')),
    carrier = COALESCE(?, carrier), tracking_number = COALESCE(?, tracking_number,
      (SELECT tracking_number FROM sales WHERE id = ?)),
    shipping_cost = COALESCE(?, shipping_cost), packaging_cost = COALESCE(?, packaging_cost)
    WHERE id = ?`, [options.carrier || null, trackingNumber || null, order.sale_id, options.shippingCost ?? null, options.packagingCost ?? null, id]);
  run(`UPDATE orders SET fulfillment_status = 'shipped' WHERE id = ?`, [orderId]);
  shipment = get(`SELECT * FROM shipments WHERE id = ?`, [id]);
  applyShippingCosts(order, {
    trackingNumber: shipment.tracking_number,
    shippingCost: options.shippingCost,
    packagingCost: options.packagingCost,
  });
  return shipment;
}

export function recordCombinedDispatch(ids, options, accountKey) {
  return runInImmediateTransaction(() => {
    const orders = ids.map((id) => get(`SELECT o.* FROM orders o JOIN ebay_parcels p ON o.id=p.order_id
      WHERE o.id=? AND o.payment_status='paid' AND o.fulfillment_status='pending' AND p.account_key=?
      AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id=o.id AND s.label_status != 'pending')`, [id, accountKey]));
    if (orders.some((o) => !o?.buyer_handle || o.buyer_handle !== orders[0]?.buyer_handle)) {
      throw new Error("Combine only pending orders from the same buyer without a purchased or uncertain label.");
    }
    const weights = orders.map((o) => o.sale_price);
    const shipping = allocateAmount(options.shippingCost, weights);
    const packaging = allocateAmount(options.packagingCost ?? 0, weights);
    return orders.map((order, i) => recordDispatch(order.id, {
      carrier: options.carrier, shippingCost: shipping[i], packagingCost: packaging[i],
    }, options.trackingNumber));
  });
}
