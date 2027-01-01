import { get, run, runInImmediateTransaction } from "../database.js";
import { readOrders } from "../services/orderRead.js";
import { ORDER_FIELD_MAP } from "../mappers/fieldMaps.js";
import { toCamel, toSnake } from "../mappers/recordMappers.js";
import { markListingSold, restoreListingAfterOperationalDelete, syncItemState } from "../services/listingStateSync.js";
import { requireJsonBody, validateNumberLike, sendValidationError } from "../validation/common.js";
import { uid } from "./shared.js";
import { requireProtectedConfigWrite } from "../auth.js";
import { syncOrderFeed, orderFeedStatus } from "../services/marketplaces/orderFeed.js";
import { readDestination, dispatchTogether, uploadTracking } from "../services/marketplaces/ebayParcel.js";
import { manualSaleConflict } from "../services/manualSale.js";
import { restockReturn } from "../services/marketplaces/restockReturn.js";
import { recordSettlement } from "../services/marketplaces/settlement.js";
import { confirmShipmentDispatch } from "../services/automation/dispatchShipment.js";

// Fulfillment states written by shipping automation; a stale create-retry
// must not revert them (e.g. un-ship a shipped order).
const PROTECTED_FULFILLMENT_STATES = new Set(["shipped", "delivered", "shipping_exception"]);

// Shared by PUT /api/orders/:id and the POST upsert path. Merges `updates`
// over the existing row, validates the sale link, applies the UPDATE and
// sale-link transitions. Returns { status, error } on failure, null on
// success.
function applyOrderUpdate(orderId, existing, updates) {
  // Only a marketplace refresh can update payment and grouped sale links.
  // Old browser snapshots are not evidence that payment cleared.
  if (existing.external_order_id || ["needs_review", "refunded", "cancelled"].includes(existing.payment_status)
    || get("SELECT 1 FROM seller_settlements WHERE order_id=?", [orderId])
    || get("SELECT 1 FROM ebay_order_lines WHERE order_id = ?", [orderId])) return null;
  if (PROTECTED_FULFILLMENT_STATES.has(existing.fulfillment_status)) delete updates.fulfillment_status;
  const body = { ...existing, ...updates };
  const nextSaleId = body.sale_id || null;
  if (nextSaleId) {
    const linkedSale = get("SELECT id, order_id FROM sales WHERE id = ?", [nextSaleId]);
    if (!linkedSale) {
      return { status: 404, error: "linked sale not found" };
    }
    if (linkedSale.order_id && linkedSale.order_id !== orderId) {
      return { status: 409, error: "sale already linked to a different order" };
    }
  }
  run(
    `UPDATE orders SET
      sale_id=?, listing_id=?, item_id=?, platform=?, external_order_id=?,
      buyer_handle=?, sale_price=?, fees=?, shipping_charge=?, tax_collected=?,
      destination_country=?, destination_postal_code=?, payment_status=?,
      fulfillment_status=?, sold_at=?
     WHERE id=?`,
    [
      body.sale_id,
      body.listing_id,
      body.item_id,
      body.platform,
      body.external_order_id,
      body.buyer_handle,
      body.sale_price ?? 0,
      body.fees ?? 0,
      body.shipping_charge ?? 0,
      body.tax_collected ?? 0,
      body.destination_country ?? "CA",
      body.destination_postal_code,
      body.payment_status ?? "paid",
      body.fulfillment_status ?? "pending",
      body.sold_at,
      orderId,
    ],
  );
  if (existing.sale_id && existing.sale_id !== nextSaleId) {
    run(
      `UPDATE sales
       SET order_id = NULL
       WHERE id = ?
         AND order_id = ?`,
      [existing.sale_id, orderId],
    );
  }
  if (nextSaleId) {
    run(
      `UPDATE sales
       SET order_id = ?
       WHERE id = ?`,
      [orderId, nextSaleId],
    );
  }
  return null;
}

export function registerOrderRoutes(app) {
  const action = (path, work) => app.post("/api/orders/" + path, requireProtectedConfigWrite, requireJsonBody, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try { res.json(await work(req)); }
    catch (error) { res.status(error.status || 409).json({ error: error.message }); }
  });
  app.get("/api/orders/ebay-feed", (_req, res) => res.json(orderFeedStatus()));
  action("ebay-feed/sync", (req) => syncOrderFeed(req.body));
  action("combined-dispatch", (req) => dispatchTogether(req.body));
  action(":id/destination", (req) => readDestination(req.params.id));
  action(":id/restock", (req) => restockReturn(req.params.id, req.body));
  action(":id/settlement", (req) => recordSettlement(req.params.id, req.body));
  action(":id/ebay-dispatch", (req) => uploadTracking(req.params.id, req.body));
  app.post("/api/orders/:id/dispatch", requireProtectedConfigWrite, requireJsonBody, async (req, res) => {
    try {
      if (get(`SELECT 1 FROM ebay_parcels p JOIN orders o ON p.order_id=o.id
               WHERE p.order_id=? AND o.fulfillment_status NOT IN ('shipped','delivered')`, [req.params.id])) {
        await readDestination(req.params.id);
      }
      res.json(confirmShipmentDispatch(req.params.id, req.body));
    }
    catch (error) { res.status(error.message === "Order not found" ? 404 : 409).json({ error: error.message }); }
  });
  app.get("/api/orders", (_req, res) => {
    try {
      res.json(readOrders());
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/orders", requireJsonBody, (req, res) => {
    try {
      const body = req.body;
      // Upsert: a sync-engine create retry updates the record; automation-set
      // fulfillment states are preserved so a stale retry can't un-ship.
      const bodyId = body.id || null;
      const existingOrder = bodyId ? get("SELECT * FROM orders WHERE id = ?", [bodyId]) : null;
      if (existingOrder) {
        const updates = toSnake(body);
        const failure = runInImmediateTransaction(() => applyOrderUpdate(existingOrder.id, existingOrder, updates));
        if (failure) return res.status(failure.status).json({ error: failure.error });
        return res.json(toCamel(get("SELECT * FROM orders WHERE id = ?", [existingOrder.id]), ORDER_FIELD_MAP));
      }
      const linkedSaleId = body.saleId || body.sale_id || null;
      const linkedSale = linkedSaleId
        ? get(
          `SELECT id, card_id, listing_id, order_id, sale_price, net_profit, date, platform, buyer_handle
           FROM sales
           WHERE id = ?`,
          [linkedSaleId],
        )
        : null;
      if (linkedSaleId && !linkedSale) {
        return res.status(404).json({ error: "linked sale not found" });
      }
      if (
        linkedSale
        && (body.listingId || body.listing_id)
        && (body.listingId || body.listing_id) !== linkedSale.listing_id
      ) {
        return res.status(409).json({ error: "listing does not match linked sale" });
      }
      if (
        linkedSale
        && (body.itemId || body.item_id)
        && (body.itemId || body.item_id) !== linkedSale.card_id
      ) {
        return res.status(409).json({ error: "item does not match linked sale" });
      }
      if (
        linkedSale
        && body.platform
        && body.platform !== linkedSale.platform
      ) {
        return res.status(409).json({ error: "platform does not match linked sale" });
      }
      if (
        linkedSale
        && (body.salePrice != null || body.sale_price != null)
        && Number(body.salePrice ?? body.sale_price) !== Number(linkedSale.sale_price)
      ) {
        return res.status(409).json({ error: "sale price does not match linked sale" });
      }
      if (
        linkedSale
        && (body.buyerHandle || body.buyer_handle)
        && (body.buyerHandle || body.buyer_handle) !== linkedSale.buyer_handle
      ) {
        return res.status(409).json({ error: "buyer handle does not match linked sale" });
      }
      if (
        linkedSale
        && (body.soldAt || body.sold_at)
        && (body.soldAt || body.sold_at) !== linkedSale.date
      ) {
        return res.status(409).json({ error: "sold_at does not match linked sale" });
      }
      const resolvedPlatform = body.platform || linkedSale?.platform || null;
      if (!resolvedPlatform) return res.status(400).json({ error: "platform required" });
      const resolvedSalePrice = body.salePrice ?? body.sale_price ?? linkedSale?.sale_price;
      const numericChecks = [
        validateNumberLike(resolvedSalePrice, "sale_price"),
        validateNumberLike(body.fees, "fees"),
        validateNumberLike(body.shippingCharge ?? body.shipping_charge, "shipping_charge"),
        validateNumberLike(body.taxCollected ?? body.tax_collected, "tax_collected"),
      ];
      for (const err of numericChecks) {
        if (err) return sendValidationError(res, err);
      }
      if (linkedSale?.order_id) {
        return res.status(409).json({ error: "sale already linked to an order" });
      }
      const id = body.id || uid();
      const linkedListingId = body.listingId || body.listing_id || linkedSale?.listing_id || null;
      const listingRecord = linkedListingId
        ? get("SELECT id, card_id FROM listings WHERE id = ?", [linkedListingId])
        : null;
      if (linkedListingId && !listingRecord) {
        return res.status(404).json({ error: "linked listing not found" });
      }
      if (linkedSale?.card_id && listingRecord?.card_id && linkedSale.card_id !== listingRecord.card_id) {
        return res.status(409).json({ error: "linked sale item does not match linked listing" });
      }
      const explicitItemId = body.itemId || body.item_id || null;
      if (explicitItemId && listingRecord?.card_id && explicitItemId !== listingRecord.card_id) {
        return res.status(409).json({ error: "item does not match listing" });
      }
      const linkedItemId = explicitItemId || linkedSale?.card_id || listingRecord?.card_id || null;
      const itemRecord = linkedItemId
        ? get("SELECT id, sale_status FROM user_items WHERE id = ?", [linkedItemId])
        : null;
      if (linkedItemId && !itemRecord) {
        return res.status(404).json({ error: "linked item not found" });
      }
      const conflict = manualSaleConflict(linkedItemId);
      if (conflict) return res.status(409).json({ error: conflict });
      const soldAt = body.soldAt || body.sold_at || linkedSale?.date || new Date().toISOString();
      const saved = runInImmediateTransaction(() => {
        run(
          `INSERT INTO orders
           (id, sale_id, listing_id, item_id, platform, external_order_id, buyer_handle, sale_price, fees, shipping_charge, tax_collected, destination_country, destination_postal_code, payment_status, fulfillment_status, sold_at, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`,
          [
            id,
            linkedSaleId,
            linkedListingId,
            linkedItemId,
            resolvedPlatform,
            body.externalOrderId || body.external_order_id || null,
            body.buyerHandle || body.buyer_handle || linkedSale?.buyer_handle || null,
            resolvedSalePrice || 0,
            body.fees || 0,
            body.shippingCharge || body.shipping_charge || 0,
            body.taxCollected || body.tax_collected || 0,
            body.destinationCountry || body.destination_country || "CA",
            body.destinationPostalCode || body.destination_postal_code || null,
            body.paymentStatus || body.payment_status || (body.externalOrderId || body.external_order_id ? "awaiting_payment" : "paid"),
            body.fulfillmentStatus || body.fulfillment_status || "pending",
            soldAt,
          ],
        );
        if (linkedSaleId) {
          run(
            `UPDATE sales
             SET order_id = COALESCE(order_id, ?)
             WHERE id = ?`,
            [id, linkedSaleId],
          );
        }
        if (linkedListingId) {
          markListingSold(linkedListingId, resolvedSalePrice || 0, soldAt);
        }
        if (linkedItemId) {
          run(
            `UPDATE user_items
             SET status = 'sold',
                  listing_status = CASE WHEN ? IS NOT NULL THEN 'ended' ELSE listing_status END,
                  sale_status = 'sold',
                  profit_realized = CASE
                    WHEN profit_realized IS NULL OR profit_realized = 0 THEN ?
                    ELSE profit_realized
                  END,
                  sold_at = COALESCE(?, sold_at),
                  updated_at = datetime('now')
               WHERE id = ?`,
            [
              linkedListingId,
              linkedSale?.net_profit ?? null,
              soldAt,
              linkedItemId,
            ],
          );
        }
        return get(`SELECT * FROM orders WHERE id = ?`, [id]);
      });
      res.status(201).json(toCamel(saved, ORDER_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/orders/:id", requireJsonBody, (req, res) => {
    try {
      const existing = get("SELECT * FROM orders WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Order not found" });

      const failure = runInImmediateTransaction(() => applyOrderUpdate(req.params.id, existing, toSnake(req.body)));
      if (failure) return res.status(failure.status).json({ error: failure.error });

      res.json(toCamel(get("SELECT * FROM orders WHERE id = ?", [req.params.id]), ORDER_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/orders/:id", (req, res) => {
    try {
      const existing = get("SELECT * FROM orders WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Order not found" });

      const changes = runInImmediateTransaction(() => {
        if (get("SELECT 1 FROM seller_settlements WHERE order_id=? UNION SELECT 1 FROM ebay_parcels WHERE order_id=?", [existing.id,existing.id])) return -1;
        const result = run("DELETE FROM orders WHERE id = ?", [req.params.id]);
        if (existing.sale_id) {
          run(
            `UPDATE sales
             SET order_id = NULL
             WHERE id = ?`,
            [existing.sale_id],
          );
        }
        if (existing.listing_id) {
          restoreListingAfterOperationalDelete(existing.listing_id);
        }
        if (existing.item_id) {
          syncItemState(existing.item_id);
        }
        return result.changes;
      });
      if (changes < 0) return res.status(409).json({ error: "Keep the original order and reconcile adjustments in Sales." });
      if (changes === 0) return res.status(404).json({ error: "Order not found" });
      res.json({ deleted: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });
}
