import { all, run } from "../../database.js";
import { allocateAmount } from "../marketplaces/allocateAmount.js";

// Called inside the label or dispatch transaction. The previous profit may
// include marketplace fees and payouts. Replace only the costs we now know.
export function applyShippingCosts(order, { shippingCost, packagingCost, trackingNumber }) {
  const sales = all(`SELECT id, card_id, sale_price, shipping_cost, packaging_cost, net_profit
                     FROM sales WHERE order_id = ? OR (order_id IS NULL AND id = ?)
                     ORDER BY id`, [order.id, order.sale_id]);
  const weights = sales.map((sale) => sale.sale_price);
  const postage = shippingCost == null ? [] : allocateAmount(shippingCost, weights);
  const packaging = packagingCost == null ? [] : allocateAmount(packagingCost, weights);
  sales.forEach((sale, i) => {
    const oldPostage = sale.shipping_cost ?? 0;
    const oldPackaging = sale.packaging_cost ?? 0;
    const nextPostage = postage[i] ?? oldPostage;
    const nextPackaging = packaging[i] ?? oldPackaging;
    const net = sale.net_profit == null ? null : Math.round((sale.net_profit + oldPostage - nextPostage + oldPackaging - nextPackaging) * 100) / 100;
    run(`UPDATE sales SET tracking_number = COALESCE(?, tracking_number),
         shipping_cost = ?, packaging_cost = ?, net_profit = ? WHERE id = ?`,
    [trackingNumber || null, nextPostage, nextPackaging, net, sale.id]);
    if (sale.card_id) {
      run("UPDATE user_items SET profit_realized = ?, updated_at = datetime('now') WHERE id = ?", [net, sale.card_id]);
    }
  });
}
