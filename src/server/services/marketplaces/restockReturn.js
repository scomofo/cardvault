import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { uid } from "../../routes/shared.js";
import { manualSaleConflict } from "../manualSale.js";

// Original item IDs remain sold so stale sync, payment and shipping requests
// cannot act on a newly available copy. Replaying a confirmed inspection can
// only return the same IDs, even after those copies have been sold again.
export function restockReturn(orderId, body) {
  const { saleIds, location, confirmed, revision } = body;
  if (confirmed !== true || !Array.isArray(saleIds) || !saleIds.length ||
      !saleIds.every((id) => typeof id === "string" && id) || new Set(saleIds).size !== saleIds.length) {
    throw new Error("Select and confirm each inspected copy once.");
  }
  if (typeof location !== "string" || !location.trim() || location.length > 500) throw new Error("Enter the storage location.");
  return runInImmediateTransaction(() => {
    const settlement = get(`SELECT t.* FROM seller_settlements t JOIN orders o ON o.id=t.order_id
       WHERE t.order_id=? AND t.source='seller' AND t.return_status='received' AND t.refund=t.gross AND t.refund>0
       AND o.payment_status IN ('refunded','cancelled')`, [orderId]);
    if (!settlement || settlement.revision !== revision) throw new Error("Refresh the order. Confirm a full refund and receipt of all cards first.");
    const sales = all("SELECT id,card_id,cost_basis,sale_price FROM sales WHERE order_id=?", [orderId]);
    if (!sales.length || sales.reduce((sum,s) => sum + Math.round(s.sale_price * 100), 0) !== Math.round(settlement.gross * 100)
      || new Set(sales.map((sale) => sale.card_id)).size !== sales.length) throw new Error("Review the original sales and card links.");
    const copies = saleIds.map((saleId) => {
      const sale = sales.find((s) => s.id === saleId);
      if (!sale?.card_id) throw new Error("That card is missing or belongs to another order.");
      const existing = get("SELECT * FROM seller_restocks WHERE sale_id=?", [sale.id]);
      if (existing) {
        if (existing.storage_location !== location.trim()) throw new Error("Already restocked. Edit the new copy's location in Collection.");
        return { saleId, itemId: existing.new_item_id, reused: true };
      }
      if (manualSaleConflict(sale.card_id)) throw new Error("Review outstanding listings and handoffs for this copy first.");
      const itemId = uid();
      // Carry identity and basis only. A return needs new condition evidence
      // and photos before publication. Do not copy old prices, payouts or fees.
      const created = run(`INSERT INTO user_items
        (id,parallel_id,name,player_name,manufacturer,sport,team,card_set,year,card_number,type,rarity,
         parallel,grade,grading_company,cert_number,serial_number,condition,condition_known,storage_location,
         acquisition_date,acquisition_source,cost_basis,cost_basis_known,status,listing_status,sale_status,
         listed_on,price_history,notes)
        SELECT ?,parallel_id,name,player_name,manufacturer,sport,team,card_set,year,card_number,type,rarity,
         parallel,grade,grading_company,cert_number,serial_number,'',0,?,date('now'),?,?,?,
         'inventory','not_listed','available','[]','[]',? FROM user_items
        WHERE id=? AND status='sold' AND sale_status='sold'`,
      [itemId, location.trim(), "Return · " + orderId, sale.cost_basis ?? 0, Number(sale.cost_basis != null),
        "Inspected return from order " + orderId + ". Review condition and photos before listing.", sale.card_id]);
      if (created.changes !== 1) throw new Error("The sold card is missing or has changed. Check Collection.");
      run("INSERT INTO seller_restocks(sale_id,order_id,previous_item_id,new_item_id,storage_location) VALUES(?,?,?,?,?)",
        [saleId, orderId, sale.card_id, itemId, location.trim()]);
      return { saleId, itemId, reused: false };
    });
    return { copies };
  });
}
