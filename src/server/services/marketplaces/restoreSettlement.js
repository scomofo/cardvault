import { all, run } from "../../database.js";

// Portable JSON can preserve the latest local statement and the link to
// returned inventory. It never supplies eBay credentials or upload receipts.
export function restoreSettlement(order) {
  // A portable backup cannot establish the current marketplace payment or
  // label-purchase state. Never allow a second purchase from those rows.
  const priorLabel = ["purchasing","purchased","purchase_unknown"].includes(order.labelStatus ?? order.label_status);
  if (priorLabel || order.externalOrderId || order.external_order_id) {
    run(`UPDATE orders SET payment_status='needs_review' WHERE id=? AND payment_status='paid'
      AND fulfillment_status NOT IN ('shipped','delivered')`, [order.id]);
  }
  if (!order.settlementSource && !order.restocked?.length) return;
  const sales = all("SELECT id, card_id, sale_price FROM sales WHERE order_id=?", [order.id]);
  const gross = sales.reduce((n, sale) => n + Math.round(sale.sale_price * 100), 0) / 100;
  const { settlementSource: source, settlementRevision: revision, refundAmount: refund,
    settledPayout: payout, settledFees: fees, returnStatus: status } = order;
  const amount = (n) => Number.isFinite(n) && Number.isSafeInteger(Math.round(n * 100)) && Math.round(n * 100) / 100 === n;
  if (!sales.length || !["seller","reversal","pending","ebay"].includes(source) ||
    !Number.isSafeInteger(revision) || revision < 1 || !amount(refund) || refund < 0 || refund > gross ||
    (fees != null && (!amount(fees) || fees < 0)) || (payout != null && !amount(payout)) ||
    ![null, "none", "kept", "review", "cancelled", "received", "expected"].includes(status ?? null) ||
    (status === "received" && (refund !== gross || !["refunded","cancelled"].includes(order.paymentStatus)))) {
    throw new Error("Invalid order statement. Restore the full server backup.");
  }
  const snapshot = { gross, refund, payout, fees, return_status: status, source };
  run(`INSERT INTO seller_settlements(order_id,gross,refund,payout,fees,return_status,source,revision)
       VALUES (?,?,?,?,?,?,?,?)`, [order.id,gross,refund,payout ?? null,fees ?? null,status ?? null,source,revision]);
  run("INSERT INTO seller_adjustments(order_id,revision,snapshot) VALUES(?,?,?)",
    [order.id,revision,JSON.stringify(snapshot)]);
  for (const link of order.restocked || []) {
    const previous = sales.find((s) => s.id === link.saleId)?.card_id;
    if (!previous || status !== "received" || !link.itemId || previous === link.itemId || !link.location) {
      throw new Error("Invalid return link. Restore the full server backup.");
    }
    // Keep the receipt even if the subsequent holding was removed, so a
    // retry cannot recreate an already restocked copy.
    run("INSERT INTO seller_restocks(sale_id,order_id,previous_item_id,new_item_id,storage_location) VALUES(?,?,?,?,?)",
      [link.saleId,order.id,previous,link.itemId,link.location]);
  }
}
