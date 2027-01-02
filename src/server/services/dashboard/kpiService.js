import { all, get } from "../../database.js";
import { toCamelArray } from "../../mappers/recordMappers.js";
import { ITEM_FIELD_MAP } from "../../mappers/fieldMaps.js";
import { cardEstimate, catalogStatus, summarizeCatalog } from "../../../lib/valuation.js";

export function portfolioTotals() {
  const cards = toCamelArray(all(`SELECT price_estimate, cost_basis, cost_basis_known,
    status, sale_status, listed_on, listing_status, sold_at FROM user_items`), ITEM_FIELD_MAP);
  const listedCents = cards.reduce((sum, card) => catalogStatus(card) === "listed"
    ? sum + Math.round((cardEstimate(card) ?? 0) * 100) : sum, 0);
  return { ...summarizeCatalog(cards), listedValue: listedCents / 100 };
}

/**
 * Calculate key performance indicators for the seller dashboard.
 * @returns {object}
 */
export function getKpis() {
  const portfolio = portfolioTotals();
  const inventory = get(
    `SELECT
       COALESCE(SUM(CASE WHEN sale_status != 'sold' AND (listing_status IS NULL OR listing_status IN ('not_listed', 'draft')) THEN 1 ELSE 0 END), 0) AS unlisted_inventory_count,
       COALESCE(SUM(CASE WHEN sale_status != 'sold' THEN cost_basis ELSE 0 END), 0) AS cash_tied_up,
       COALESCE(SUM(CASE WHEN grading_candidate = 1 THEN 1 ELSE 0 END), 0) AS grading_candidates
     FROM user_items`,
  );

  const shipping = get(
    `SELECT
       COALESCE(SUM(CASE WHEN payment_status='paid' AND fulfillment_status IN ('pending','paid','processing','label_purchased','shipping_exception') THEN 1 ELSE 0 END), 0) AS orders_to_ship,
       COALESCE(SUM(CASE WHEN payment_status = 'awaiting_payment' THEN 1 ELSE 0 END), 0) AS orders_awaiting_payment
     FROM orders`,
  );

  const monthly = get(
    `SELECT
       ROUND(COALESCE(SUM(CASE WHEN payment_status NOT IN ('paid','cancelled','refunded') OR (payment_status IN ('cancelled','refunded') AND source IS NULL) THEN 0
         ELSE gross - COALESCE(refund,0) END), 0), 2) AS monthly_sales,
       ROUND(COALESCE(SUM(CASE WHEN payment_status NOT IN ('paid','cancelled','refunded') OR (payment_status IN ('cancelled','refunded') AND source IS NULL) THEN 0
         ELSE profit END), 0), 2) AS monthly_profit,
       SUM(CASE WHEN profit IS NULL OR (payment_status NOT IN ('paid','cancelled','refunded') OR (payment_status IN ('cancelled','refunded') AND source IS NULL)) THEN 1 ELSE 0 END) AS pending
     FROM (SELECT SUM(s.sale_price) AS gross,CASE WHEN COUNT(*)=COUNT(s.net_profit) THEN SUM(s.net_profit) END AS profit,t.refund,t.source,o.payment_status
       FROM sales s LEFT JOIN orders o ON o.id=s.order_id LEFT JOIN seller_settlements t ON t.order_id=o.id
       WHERE datetime(s.date) >= datetime('now', 'start of month')
       GROUP BY s.order_id, CASE WHEN s.order_id IS NULL THEN s.id END)`,
  );

  const aging = get(
    `SELECT
       COALESCE(SUM(CASE WHEN age_days >= 90 THEN 1 ELSE 0 END), 0) AS stale_inventory_count,
       COALESCE(SUM(CASE WHEN age_days >= 180 THEN 1 ELSE 0 END), 0) AS dead_inventory_count
     FROM aging_inventory_view`,
  );

  const acquisitions = get(
    `SELECT COALESCE(SUM(total_cost), 0) AS acquisition_spend
     FROM purchases
     WHERE date >= date('now', 'start of month')`,
  );

  const turnover = get(
    `SELECT COALESCE(AVG(julianday(sold_at) - julianday(COALESCE(acquisition_date, created_at))), 0) AS turnover_days
     FROM user_items
     WHERE sale_status = 'sold' AND sold_at IS NOT NULL`,
  );

  const consignment = get(
    `SELECT COALESCE(SUM(CASE WHEN recommendation = 'consign_high_end' AND status = 'open' THEN 1 ELSE 0 END), 0) AS consignment_liability
     FROM decisions
     WHERE decision_type = 'marketplace_routing_decision'`,
  );

  return {
    totalInventoryValue: portfolio.value,
    listedInventoryValue: portfolio.listedValue,
    unlistedInventoryCount: inventory.unlisted_inventory_count,
    cashTiedUp: inventory.cash_tied_up,
    ordersToShip: shipping.orders_to_ship,
    ordersAwaitingPayment: shipping.orders_awaiting_payment,
    monthlyProfit: monthly.monthly_profit,
    monthlySales: monthly.monthly_sales,
    pendingSettlements: monthly.pending || 0,
    staleInventoryCount: aging.stale_inventory_count,
    deadInventoryCount: aging.dead_inventory_count,
    gradingCandidates: inventory.grading_candidates,
    acquisitionSpend: acquisitions.acquisition_spend,
    consignmentLiability: consignment.consignment_liability,
    inventoryTurnoverDays: turnover.turnover_days,
  };
}
