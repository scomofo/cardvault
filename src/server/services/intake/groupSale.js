import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { toCamelArray } from "../../mappers/recordMappers.js";
import { ITEM_FIELD_MAP, SALE_FIELD_MAP } from "../../mappers/fieldMaps.js";
import { knownCost } from "../../../lib/valuation.js";
import { readOrders } from "../orderRead.js";
import { allocateAmount } from "../marketplaces/allocateAmount.js";
import { apply } from "../marketplaces/settlement.js";
import { fail, money, string, validId } from "./cards.js";
import { groupDetail } from "./groups.js";

function receipt(orderId, reused) {
  return {
    reused, order: readOrders(orderId)[0],
    sales: toCamelArray(all("SELECT * FROM sales WHERE order_id=? ORDER BY id", [orderId]), SALE_FIELD_MAP),
    items: toCamelArray(all(`SELECT i.* FROM sales s JOIN user_items i ON i.id=s.card_id
      WHERE s.order_id=? ORDER BY s.id`, [orderId]), ITEM_FIELD_MAP),
  };
}

// One paid order ships together. Keep the physical line IDs even on an
// indivisible lot. A lost response may be retried after the draft is closed.
export function sellGroup(id, body) {
  const { itemIds, orderId } = body;
  if (!validId(orderId) || body.confirmed !== true || !Array.isArray(itemIds) || !itemIds.length ||
      !itemIds.every(validId) || new Set(itemIds).size !== itemIds.length) fail("Confirm payment and select each sold copy exactly once.");
  const gross = money(body.price, "Total card price", true);
  const shipping = money(body.shipping, "Buyer shipping");
  const fees = money(body.fees, "Fees");
  if (gross !== body.price || shipping !== body.shipping || fees !== body.fees) fail("Use whole cents.");
  const buyer = string(body.buyer ?? "", "Buyer", 200).trim();
  const postal = string(body.postalCode ?? "", "Destination postal code", 20).trim();
  const request = JSON.stringify({ itemIds, gross, shipping, fees, buyer, postal });
  const payout = Math.round((gross + shipping - fees) * 100) / 100;
  return runInImmediateTransaction(() => {
    const prior = get("SELECT * FROM group_sales WHERE order_id=?", [orderId]);
    if (prior) {
      if (prior.draft_id !== id || prior.request_json !== request) fail("Payment details changed. Check the existing order in Sales.", 409);
      return receipt(orderId, true);
    }
    if (get("SELECT 1 FROM orders WHERE id=?", [orderId])) fail("This order ID is already in use.", 409);
    const draft = groupDetail(id);
    const ids = new Set(itemIds);
    const copies = draft.items.filter((card) => ids.has(card.id));
    if (copies.length !== ids.size) fail("A selected copy is no longer reserved for this draft. Review it again.", 409);
    if (draft.kind === "lot" && copies.length !== draft.items.length) fail("A lot must sell together.");
    const platform = draft.kind === "lot" ? "manual_lot" : "manual_quantity";
    const prices = allocateAmount(gross, copies.map(() => 1));
    const firstSaleId = orderId + "_000000";
    copies.forEach((card, i) => {
      const saleId = orderId + "_" + String(i).padStart(6, "0");
      if (get("SELECT 1 FROM sales WHERE card_id=?", [card.id])) fail("A selected copy already sold.", 409);
      run("DELETE FROM grouped_draft_items WHERE draft_id=? AND item_id=?", [id, card.id]);
      run(`INSERT INTO sales(id,order_id,card_id,card_name,card_set,sale_price,cost_basis,platform,buyer_handle)
        VALUES (?,?,?,?,?,?,?,?,?)`, [saleId, orderId, card.id, card.name, card.set, prices[i], knownCost(card), platform, buyer]);
      run(`UPDATE user_items SET status='sold', sale_status='sold', sold_at=datetime('now'),
        listing_status='ended', updated_at=datetime('now') WHERE id=?`, [card.id]);
    });
    if (copies.length === draft.items.length) run("UPDATE grouped_drafts SET released_at=datetime('now') WHERE id=?", [id]);
    run(`INSERT INTO orders(id,sale_id,item_id,platform,buyer_handle,sale_price,fees,shipping_charge,destination_postal_code,
      payment_status,fulfillment_status) VALUES (?,?,?,?,?,?,?,?,?,'paid','pending')`,
    [orderId, firstSaleId, copies[0].id, platform, buyer, gross, fees, shipping, postal]);
    run("INSERT INTO group_sales(order_id,draft_id,request_json) VALUES (?,?,?)", [orderId, id, request]);
    const sales = all("SELECT * FROM sales WHERE order_id=? ORDER BY id", [orderId]);
    apply(orderId, sales, { gross, refund: 0, payout, fees, return_status: "none", source: "seller" });
    return receipt(orderId, false);
  });
}
