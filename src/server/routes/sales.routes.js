import { all, get, run, runInImmediateTransaction } from "../database.js";
import { SALE_FIELD_MAP } from "../mappers/fieldMaps.js";
import {
  toCamel,
  toCamelArray,
  toSnake,
} from "../mappers/recordMappers.js";
import { markListingSold, restoreListingAfterOperationalDelete, syncItemState } from "../services/listingStateSync.js";
import { saleCost } from "../services/saleCost.js";
import { recordManualSale, manualSaleConflict } from "../services/manualSale.js";
import { requireProtectedConfigWrite } from "../auth.js";
import { requireJsonBody } from "../validation/common.js";
import { validateSalePayload } from "../validation/writeValidators.js";
import { uid } from "./shared.js";

// Shared by PUT /api/sales/:id and the POST upsert path. Merges `updates`
// over the existing row, validates the order link, applies the UPDATE and
// order-link transitions. Returns { status, error } on failure, null on
// success.
function applySaleUpdate(saleId, existing, updates) {
  // A marketplace order can have several sale rows. A stale sync retry must
  // neither break the grouping nor revert provider totals or actual postage.
  if (existing.order_id && get(`SELECT 1 FROM orders o WHERE o.id = ? AND (
      EXISTS(SELECT 1 FROM seller_settlements t WHERE t.order_id=o.id) OR
      NULLIF(o.external_order_id, '') IS NOT NULL OR EXISTS (
        SELECT 1 FROM shipments s WHERE s.order_id = o.id
        AND (s.label_status = 'purchased' OR s.status IN ('shipped','delivered'))
      ))`, [existing.order_id])) return null;
  const body = { ...existing, ...updates };
  const basis = body.card_id ? saleCost(get("SELECT * FROM user_items WHERE id=?", [body.card_id])) : body.cost_basis ?? null;
  const nextOrderId = body.order_id || null;
  if (nextOrderId) {
    const linkedOrder = get("SELECT id, sale_id, external_order_id FROM orders WHERE id = ?", [nextOrderId]);
    if (!linkedOrder) {
      return { status: 404, error: "linked order not found" };
    }
    if (linkedOrder.external_order_id) return { status: 409, error: "Marketplace manages the order's sale links" };
    if (linkedOrder.sale_id && linkedOrder.sale_id !== saleId) {
      return { status: 409, error: "order already linked to a different sale" };
    }
  }
  run(
    `UPDATE sales SET
      card_id=?, order_id=?, card_name=?, card_set=?, sale_price=?, cost_basis=?,
      platform=?, buyer_handle=?, fees=?, shipping_cost=?, packaging_cost=?,
      grading_cost=?, tax_collected=?, payout_amount=?, net_profit=?,
      tracking_number=?, listing_id=?, date=?
     WHERE id=?`,
    [
      body.card_id,
      body.order_id,
      body.card_name,
      body.card_set,
      body.sale_price ?? 0,
      basis,
      body.platform,
      body.buyer_handle,
      body.fees ?? 0,
      body.shipping_cost ?? 0,
      body.packaging_cost ?? 0,
      body.grading_cost ?? 0,
      body.tax_collected ?? 0,
      body.payout_amount ?? 0,
      basis == null ? null : body.net_profit ?? null,
      body.tracking_number ?? null,
      body.listing_id,
      body.date,
      saleId,
    ],
  );
  if (existing.order_id && existing.order_id !== nextOrderId) {
    run(
      `UPDATE orders
       SET sale_id = NULL
       WHERE id = ?
         AND sale_id = ?`,
      [existing.order_id, saleId],
    );
  }
  if (nextOrderId) {
    run(
      `UPDATE orders
       SET sale_id = ?
       WHERE id = ?`,
      [saleId, nextOrderId],
    );
  }
  return null;
}

export function registerSalesRoutes(app) {
  app.post("/api/sales/manual", requireProtectedConfigWrite, requireJsonBody, (req, res) => {
    try {
      const { created, receipt } = recordManualSale(req.body);
      res.status(created ? 201 : 200).json(receipt);
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  });

  app.get("/api/sales", (_req, res) => {
    try {
      res.json(toCamelArray(all("SELECT * FROM sales ORDER BY date DESC"), SALE_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/sales", validateSalePayload, (req, res) => {
    try {
      const body = toSnake(req.body);
      // Upsert: a sync-engine create retry updates the record; the linked
      // listing/item side effects already ran on the original create.
      const existingSale = body.id ? get("SELECT * FROM sales WHERE id = ?", [body.id]) : null;
      if (existingSale) {
        const failure = runInImmediateTransaction(() => applySaleUpdate(existingSale.id, existingSale, body));
        if (failure) return res.status(failure.status).json({ error: failure.error });
        return res.json(toCamel(get("SELECT * FROM sales WHERE id = ?", [existingSale.id]), SALE_FIELD_MAP));
      }
      const id = body.id || uid();
      const linkedOrderId = body.order_id || null;
      const linkedOrder = linkedOrderId
        ? get(
          `SELECT id, item_id, listing_id, sale_price, sold_at, platform, buyer_handle, sale_id, external_order_id
           FROM orders
            WHERE id = ?`,
          [linkedOrderId],
        )
        : null;
      if (linkedOrderId && !linkedOrder) {
        return res.status(404).json({ error: "linked order not found" });
      }
      if (linkedOrder?.external_order_id) return res.status(409).json({ error: "Marketplace manages the order's sale links" });
      if (
        linkedOrder
        && body.listing_id
        && body.listing_id !== linkedOrder.listing_id
      ) {
        return res.status(409).json({ error: "listing does not match linked order" });
      }
      if (
        linkedOrder
        && body.card_id
        && body.card_id !== linkedOrder.item_id
      ) {
        return res.status(409).json({ error: "item does not match linked order" });
      }
      if (
        linkedOrder
        && body.platform
        && body.platform !== linkedOrder.platform
      ) {
        return res.status(409).json({ error: "platform does not match linked order" });
      }
      if (
        linkedOrder
        && body.sale_price != null
        && Number(body.sale_price) !== Number(linkedOrder.sale_price)
      ) {
        return res.status(409).json({ error: "sale price does not match linked order" });
      }
      if (
        linkedOrder
        && body.buyer_handle
        && body.buyer_handle !== linkedOrder.buyer_handle
      ) {
        return res.status(409).json({ error: "buyer handle does not match linked order" });
      }
      if (
        linkedOrder
        && body.date
        && body.date !== linkedOrder.sold_at
      ) {
        return res.status(409).json({ error: "date does not match linked order" });
      }
      const linkedListingId = body.listing_id || linkedOrder?.listing_id || null;
      const listingRecord = linkedListingId
        ? get("SELECT id, card_id FROM listings WHERE id = ?", [linkedListingId])
        : null;
      if (linkedListingId && !listingRecord) {
        return res.status(404).json({ error: "linked listing not found" });
      }
      if (linkedOrder?.item_id && listingRecord?.card_id && linkedOrder.item_id !== listingRecord.card_id) {
        return res.status(409).json({ error: "linked order item does not match linked listing" });
      }
      if (body.card_id && listingRecord?.card_id && body.card_id !== listingRecord.card_id) {
        return res.status(409).json({ error: "item does not match listing" });
      }
      const linkedCardId = body.card_id || linkedOrder?.item_id || listingRecord?.card_id || null;
      const itemRecord = linkedCardId
        ? get("SELECT id,sale_status,cost_basis,cost_basis_known,price_estimate FROM user_items WHERE id = ?", [linkedCardId])
        : null;
      if (linkedCardId && !itemRecord) {
        return res.status(404).json({ error: "linked item not found" });
      }
      const conflict = manualSaleConflict(linkedCardId);
      if (conflict) return res.status(409).json({ error: conflict });
      const basis = itemRecord ? saleCost(itemRecord) : body.cost_basis ?? null;
      const saleDate = body.date || linkedOrder?.sold_at || new Date().toISOString();
      const salePrice = body.sale_price ?? linkedOrder?.sale_price ?? 0;
      const resolvedPlatform = body.platform || linkedOrder?.platform || null;
      const resolvedBuyerHandle = body.buyer_handle || linkedOrder?.buyer_handle || null;
      if (linkedOrder?.sale_id) {
        return res.status(409).json({ error: "order already linked to a sale" });
      }
      const saved = runInImmediateTransaction(() => {
        run(
          `INSERT INTO sales (id, card_id, order_id, card_name, card_set, sale_price,
           cost_basis, platform, buyer_handle, fees, shipping_cost, packaging_cost,
           grading_cost, tax_collected, payout_amount, net_profit, tracking_number, listing_id, date)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            id,
            linkedCardId,
            linkedOrderId,
            body.card_name,
            body.card_set,
            salePrice,
            basis,
            resolvedPlatform,
            resolvedBuyerHandle,
            body.fees || 0,
            body.shipping_cost || 0,
            body.packaging_cost || 0,
            body.grading_cost || 0,
            body.tax_collected || 0,
            body.payout_amount || 0,
            basis == null ? null : body.net_profit ?? null,
            body.tracking_number || null,
            linkedListingId,
            saleDate,
          ],
        );
        if (linkedOrderId) {
          run(
            `UPDATE orders
             SET sale_id = COALESCE(sale_id, ?)
             WHERE id = ?`,
            [id, linkedOrderId],
          );
        }
        if (linkedListingId) {
          markListingSold(linkedListingId, salePrice, saleDate);
        }
        if (linkedCardId) {
          run(
            `UPDATE user_items
             SET status = 'sold',
                 listing_status = CASE WHEN ? IS NOT NULL THEN 'ended' ELSE listing_status END,
                 sale_status = 'sold',
                 profit_realized = ?,
                 sold_at = ?,
                 updated_at = datetime('now')
              WHERE id = ?`,
            [
              linkedListingId,
              basis == null ? null : body.net_profit ?? null,
              saleDate,
              linkedCardId,
            ],
          );
        }
        return get("SELECT * FROM sales WHERE id = ?", [id]);
      });
      res.status(201).json(toCamel(saved, SALE_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/sales/:id", requireJsonBody, (req, res) => {
    try {
      const existing = get("SELECT * FROM sales WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Sale not found" });

      const failure = runInImmediateTransaction(() => applySaleUpdate(req.params.id, existing, toSnake(req.body)));
      if (failure) return res.status(failure.status).json({ error: failure.error });

      res.json(toCamel(get("SELECT * FROM sales WHERE id = ?", [req.params.id]), SALE_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/sales/:id", (req, res) => {
    try {
      const existing = get("SELECT * FROM sales WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Sale not found" });

      if (existing.order_id && get("SELECT 1 FROM seller_settlements WHERE order_id=? UNION SELECT 1 FROM ebay_parcels WHERE order_id=?", [existing.order_id, existing.order_id])) {
        return res.status(409).json({ error: "Keep the booked sale and reconcile adjustments in Sales." });
      }
      const changes = runInImmediateTransaction(() => {
        const result = run("DELETE FROM sales WHERE id = ?", [req.params.id]);
        if (existing.order_id) {
          run(
            `UPDATE orders
             SET sale_id = NULL
             WHERE id = ?`,
            [existing.order_id],
          );
        }
        if (existing.listing_id) {
          restoreListingAfterOperationalDelete(existing.listing_id);
        }
        if (existing.card_id) {
          syncItemState(existing.card_id);
        }
        return result.changes;
      });
      if (changes === 0) return res.status(404).json({ error: "Sale not found" });
      res.json({ deleted: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });
}
