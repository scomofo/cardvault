import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { allocateAmount } from "./allocateAmount.js";

const round = (value) => Math.round(value * 100) / 100;
const current = (orderId) => get("SELECT * FROM seller_settlements WHERE order_id=?", [orderId]);
const salesFor = (id) => all("SELECT * FROM sales WHERE order_id=? ORDER BY listing_id,id", [id]);

function money(value, label, allowNegative = false) {
  if (typeof value !== "number" || !Number.isSafeInteger(Math.round(value * 100)) ||
      (!allowNegative && value < 0) || value !== round(value)) throw new Error(`Enter a valid ${label} in CAD`);
  return value;
}

// Keep booked prices intact and allocate one final, post-fee payout across a
// parcel. Never deduct fees or refunds a second time from a net settlement.
export function apply(orderId, sales, next) {
  const prev = current(orderId);
  const changed = !prev || Object.keys(next).some((k) => prev[k] !== next[k]);
  if (changed) {
    const revision = (prev?.revision || 0) + 1;
    run(`INSERT INTO seller_settlements(order_id,gross,refund,payout,fees,return_status,source,revision)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET
        gross=excluded.gross,refund=excluded.refund,payout=excluded.payout,fees=excluded.fees,
        return_status=excluded.return_status,source=excluded.source,revision=excluded.revision,updated_at=datetime('now')`,
    [orderId, next.gross, next.refund, next.payout, next.fees, next.return_status, next.source, revision]);
    run("INSERT INTO seller_adjustments(order_id,revision,snapshot) VALUES(?,?,?)", [orderId, revision, JSON.stringify(next)]);
  }
  const weights = sales.map((s) => s.sale_price);
  const payouts = next.payout == null ? [] : allocateAmount(next.payout, weights);
  const fees = next.fees == null ? [] : allocateAmount(next.fees, weights);
  if (next.fees != null) run("UPDATE orders SET fees=? WHERE id=?", [next.fees, orderId]);
  sales.forEach((sale, index) => {
    const basis = ["received", "cancelled"].includes(next.return_status) ? 0 : sale.cost_basis;
    const profit = payouts[index] == null || basis == null ? null : round(payouts[index] - basis -
      (sale.shipping_cost || 0) - (sale.packaging_cost || 0) - (sale.grading_cost || 0));
    run("UPDATE sales SET fees=?, payout_amount=?, net_profit=? WHERE id=?",
      [fees[index] ?? sale.fees, payouts[index] ?? null, profit, sale.id]);
    run("UPDATE user_items SET profit_realized=? WHERE id=?", [profit, sale.card_id]);
  });
  return current(orderId);
}

export function settleProviderOrder(order, payload) {
  const sales = salesFor(order.id);
  if (!sales.length) return;
  const prev = current(order.id);
  const gross = round(sales.reduce((n, s) => n + s.sale_price, 0));
  if (["cancelled", "refunded"].includes(order.payment_status)) {
    const full = order.payment_status === "cancelled" || payload.fullRefund;
    const refund = full ? gross : Math.min(gross, payload.refundAmount ?? 0);
    if (prev && (prev.refund > refund || (prev.source === "seller" && prev.refund >= refund))) return;
    // Partial reversals can include tax and postage. Require a seller statement
    // before showing a final net. A cancelled sale has no seller proceeds.
    const returned = order.payment_status === "cancelled" && order.fulfillment_status === "pending";
    apply(order.id, sales, { gross, refund, payout: full ? 0 : null, fees: null,
      return_status: returned ? "cancelled" : "review", source: "reversal" });
    return;
  }
  if (order.payment_status !== "paid") return;
  if (prev?.source === "seller") return apply(order.id, sales, {
    gross, refund: prev.refund, payout: prev.payout, fees: prev.fees, return_status: prev.return_status, source: prev.source,
  });
  const fees = payload.orderFees;
  const payout = payload.confirmedPayout ?? null;
  apply(order.id, sales, { gross, refund: 0, payout, fees: fees ?? null, return_status: null,
    source: payout == null ? "pending" : "ebay" });
}

export function recordSettlement(id, body) {
  return runInImmediateTransaction(() => {
    const order = get("SELECT * FROM orders WHERE id=?", [id]);
    const sales = salesFor(id);
    if (!order || !sales.length || !["paid", "refunded", "cancelled"].includes(order.payment_status)) {
      throw new Error("Refresh the order and resolve payment before booking a settlement.");
    }
    if (body.confirmed !== true) throw new Error("Confirm the amounts against your statement.");
    const prev = current(id);
    if (body.revision !== (prev?.revision || 0)) throw new Error("Settlement changed. Refresh this order before saving.");
    const gross = round(sales.reduce((n, s) => n + s.sale_price, 0));
    const refund = money(body.refund, "refund");
    const fees = money(body.fees, "fee");
    const payout = money(body.payout, "final payout", true);
    if (refund > gross || refund < (prev?.refund || 0)) throw new Error("Check the cumulative item refund against the booked sale.");
    if (payout > round(gross + order.shipping_charge - refund)) throw new Error("Payout exceeds unrefunded sale and shipping.");
    if (!["none", "expected", "received", "kept"].includes(body.returnStatus)) throw new Error("Confirm the return status.");
    if (body.returnStatus === "received" && refund !== gross) throw new Error("Only mark the whole parcel received after a full item refund.");
    if (!refund && body.returnStatus !== "none") throw new Error("Record an item refund before changing the return status.");
    if (body.returnStatus !== "received" && get("SELECT 1 FROM seller_restocks WHERE order_id=?", [id])) {
      throw new Error("Restocked copies must remain linked to a received return.");
    }
    if (body.costs !== undefined) {
      if (!Array.isArray(body.costs)) throw new Error("Enter a cost for each selected card.");
      for (const cost of body.costs) {
        const line = sales.find((sale) => sale.id === cost?.saleId);
        if (!line || line.cost_basis != null) throw new Error("Card cost has changed. Refresh the order.");
        if (get("SELECT 1 FROM seller_restocks WHERE sale_id=?", [line.id])) throw new Error("Record this card's cost on its restocked inventory record.");
        line.cost_basis = money(cost.amount, "card cost");
        run("UPDATE sales SET cost_basis=? WHERE id=?", [line.cost_basis, line.id]);
        run("UPDATE user_items SET cost_basis=?, cost_basis_known=1, updated_at=datetime('now') WHERE id=?", [line.cost_basis, line.card_id]);
      }
    }
    if (refund > 0 || body.returnStatus !== "none") run("UPDATE orders SET payment_status='refunded' WHERE id=? AND payment_status='paid'", [id]);
    return apply(id, sales, { gross, refund, payout, fees, return_status: body.returnStatus, source: "seller",
      ...(body.costs?.length ? { costs: body.costs.map(({ saleId, amount }) => ({ saleId, amount })) } : {}),
    });
  });
}
