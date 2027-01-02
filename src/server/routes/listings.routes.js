import { all, get, run, runInImmediateTransaction } from "../database.js";
import { LISTING_FIELD_MAP, ITEM_FIELD_MAP } from "../mappers/fieldMaps.js";
import { requireProtectedConfigWrite } from "../auth.js";
import { requireJsonBody } from "../validation/common.js";
import { ebayPublishReadiness, hasEbayPublicationEvidence, saveDraftReview } from "../services/listings/draftReviewService.js";
import { getEbayStatus } from "../integrations/ebay/ebayAuth.js";
import {
  json,
  toCamel,
  toCamelArray,
  toSnake,
} from "../mappers/recordMappers.js";
import { prepareInventoryDraft } from "../services/listings/prepareInventoryDraft.js";
import { syncItemState } from "../services/listingStateSync.js";
import { validateListingPayload } from "../validation/writeValidators.js";
import { uid } from "./shared.js";

function normalizeStatus(status, fallback = "") {
  return String(status || fallback).toLowerCase();
}

function derivePublishStatus(status, fallback = null) {
  const normalized = normalizeStatus(status);
  if (["draft", "active", "revised", "ended", "sold"].includes(normalized)) {
    return normalized;
  }
  return fallback;
}

// Local notes can change during a provider request, but a delayed create
// or edit cannot move the claim to another physical card or undo a reprice.
function protectEbayListing(existing, updates) {
  const channel = get("SELECT status,external_listing_id FROM listing_channels WHERE listing_id=? AND marketplace='ebay'", [existing.id]);
  if (!hasEbayPublicationEvidence(existing, channel)) return false;
  for (const key of Object.keys(updates)) if (key !== "notes") delete updates[key];
  return true;
}

export function registerListingRoutes(app) {
  app.post("/api/listings/prepare", requireProtectedConfigWrite, requireJsonBody, (req, res) => {
    try { res.json(prepareInventoryDraft(req.body)); }
    catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });

  app.get("/api/listings/:id/ebay-readiness", (req, res) => {
    try {
      const listing = get("SELECT * FROM listings WHERE id = ?", [req.params.id]);
      if (!listing) return res.status(404).json({ error: "Listing not found" });
      res.json({ ...ebayPublishReadiness(listing), connected: getEbayStatus().connected });
    } catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });

  app.post("/api/listings/:id/review", requireProtectedConfigWrite, requireJsonBody, (req, res) => {
    try {
      const result = saveDraftReview(req.params.id, req.body);
      res.json({ listing: toCamel(result.listing, LISTING_FIELD_MAP), item: toCamel(result.item, ITEM_FIELD_MAP) });
    } catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });

  app.get("/api/listings", (req, res) => {
    try {
      const { status } = req.query;
      let sql = "SELECT * FROM listings";
      const params = [];
      if (status) {
        sql += " WHERE status = ?";
        params.push(status);
      }
      sql += " ORDER BY created_at DESC";
      res.json(toCamelArray(all(sql, params), LISTING_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/listings", validateListingPayload, (req, res) => {
    try {
      const body = toSnake(req.body);
      if (body.card_id && !get("SELECT id FROM user_items WHERE id = ?", [body.card_id])) {
        return res.status(404).json({ error: "linked item not found" });
      }
      // Upsert: the client sync engine retries creates after partial failures and
      // the scan flow creates listings directly before the debounced sync runs.
      // The conflict path only writes client-owned columns — publish_status,
      // publish_error, external_listing_id, last_sync_at, and sold_* stay
      // server-managed so a redundant re-POST can't clobber marketplace state.
      const existing = body.id
        ? get("SELECT * FROM listings WHERE id = ?", [body.id])
        : null;
      if (existing) {
        protectEbayListing(existing, body);
        const merged = { ...existing, ...body };
        // Terminal statuses are server-set (marketplace sync marks sales); a
        // stale create-retry must not revive a sold/ended listing.
        const existingStatus = normalizeStatus(existing.status);
        const mergedStatus = ["sold", "ended"].includes(existingStatus)
          ? existingStatus
          : normalizeStatus(merged.status, "active");
        const saved = runInImmediateTransaction(() => {
          run(
            `UPDATE listings SET card_id=?, card_name=?, card_set=?, card_number=?, platform=?,
             listing_title=?, listing_description=?, format=?, start_price=?, buy_now_price=?,
             auction_end_date=?, shipping=?, current_bid=?, quantity=?, status=?, notes=?
             WHERE id=?`,
            [
              merged.card_id,
              merged.card_name,
              merged.card_set,
              merged.card_number,
              merged.platform,
              merged.listing_title,
              merged.listing_description,
              merged.format,
              merged.start_price,
              merged.buy_now_price,
              merged.auction_end_date,
              merged.shipping,
              merged.current_bid,
              merged.quantity,
              mergedStatus || "active",
              merged.notes,
              existing.id,
            ],
          );
          syncItemState(
            merged.card_id,
            mergedStatus === "sold" ? merged.sold_date || new Date().toISOString() : null,
          );
          if (existing.card_id && existing.card_id !== merged.card_id) {
            syncItemState(existing.card_id);
          }
          return get("SELECT * FROM listings WHERE id = ?", [existing.id]);
        });
        return res.json(toCamel(saved, LISTING_FIELD_MAP));
      }
      const id = body.id || uid();
      const normalizedStatus = normalizeStatus(body.status, "active");
      const saved = runInImmediateTransaction(() => {
        run(
          `INSERT INTO listings (id, card_id, external_listing_id, card_name, card_set, card_number,
           platform, listing_title, listing_description, category_path, item_specifics, shipping_profile,
           image_count, automation_state, pricing_strategy, format, start_price, buy_now_price, auction_end_date,
           shipping, shipping_weight_oz, export_batch_id, current_bid, quantity, status, publish_status, publish_error, last_sync_at, sold_price, sold_date, notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            id,
            body.card_id,
            body.external_listing_id,
            body.card_name,
            body.card_set,
            body.card_number,
            body.platform,
            body.listing_title,
            body.listing_description,
            body.category_path,
            json(body.item_specifics),
            json(body.shipping_profile),
            body.image_count || 0,
            body.automation_state || "draft",
            body.pricing_strategy || "market",
            body.format || "fixed",
            body.start_price,
            body.buy_now_price,
            body.auction_end_date,
            body.shipping || 0,
            body.shipping_weight_oz || 0,
            body.export_batch_id,
            body.current_bid,
            body.quantity ?? 1,
            normalizedStatus || "active",
            derivePublishStatus(normalizedStatus || "active", body.publish_status || "active"),
            body.publish_error || null,
            body.last_sync_at || null,
            normalizedStatus === "sold" ? (body.sold_price ?? null) : null,
            normalizedStatus === "sold" ? (body.sold_date || null) : null,
            body.notes,
          ],
        );
        syncItemState(
          body.card_id,
          normalizedStatus === "sold" ? body.sold_date || new Date().toISOString() : null,
        );
        return get("SELECT * FROM listings WHERE id = ?", [id]);
      });
      res.status(201).json(toCamel(saved, LISTING_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/listings/:id", validateListingPayload, (req, res) => {
    try {
      const existing = get("SELECT * FROM listings WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Listing not found" });
      const updates = toSnake(req.body);
      const channelBacked = protectEbayListing(existing, updates) || Boolean(get("SELECT id FROM listing_channels WHERE listing_id = ? LIMIT 1", [existing.id]));
      if (channelBacked) {
        // A delayed sync must not reset provider-confirmed or uncertain state.
        for (const key of ["publish_status", "publish_error", "external_listing_id", "last_sync_at", "status", "sold_price", "sold_date"]) delete updates[key];
      }
      const body = { ...existing, ...updates };
      if (body.card_id && !get("SELECT id FROM user_items WHERE id = ?", [body.card_id])) {
        return res.status(404).json({ error: "linked item not found" });
      }
      const normalizedStatus = normalizeStatus(body.status);
      const nextPublishStatus = channelBacked ? existing.publish_status : derivePublishStatus(normalizedStatus, body.publish_status);
      const hasSoldSignal = updates.sold_price != null || updates.sold_date != null;
      const nextSoldPrice = channelBacked ? existing.sold_price : (normalizedStatus === "sold" || hasSoldSignal ? body.sold_price : null);
      const nextSoldDate = channelBacked ? existing.sold_date : (normalizedStatus === "sold" || hasSoldSignal ? body.sold_date : null);
      const saved = runInImmediateTransaction(() => {
        run(
          `UPDATE listings SET card_id=?, external_listing_id=?, card_name=?, card_set=?, card_number=?,
           platform=?, listing_title=?, listing_description=?, category_path=?, item_specifics=?, shipping_profile=?,
           image_count=?, automation_state=?, pricing_strategy=?, format=?, start_price=?, buy_now_price=?, auction_end_date=?,
           shipping=?, shipping_weight_oz=?, export_batch_id=?, current_bid=?, quantity=?, status=?, publish_status=?, publish_error=?, last_sync_at=?, sold_price=?, sold_date=?, notes=?
           WHERE id=?`,
          [
            body.card_id,
            body.external_listing_id,
            body.card_name,
            body.card_set,
            body.card_number,
            body.platform,
            body.listing_title,
            body.listing_description,
            body.category_path,
            json(body.item_specifics),
            json(body.shipping_profile),
            body.image_count,
            body.automation_state,
            body.pricing_strategy,
            body.format,
            body.start_price,
            body.buy_now_price,
            body.auction_end_date,
            body.shipping,
            body.shipping_weight_oz,
            body.export_batch_id,
            body.current_bid,
            body.quantity,
            normalizedStatus,
            nextPublishStatus,
            body.publish_error,
            body.last_sync_at,
            nextSoldPrice,
            nextSoldDate,
            body.notes,
            req.params.id,
          ],
        );
        syncItemState(
          body.card_id,
          normalizedStatus === "sold" ? body.sold_date || new Date().toISOString() : null,
        );
        if (existing.card_id && existing.card_id !== body.card_id) {
          syncItemState(existing.card_id);
        }
        return get("SELECT * FROM listings WHERE id = ?", [req.params.id]);
      });
      res.json(toCamel(saved, LISTING_FIELD_MAP));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/listings/:id", (req, res) => {
    try {
      const existing = get("SELECT * FROM listings WHERE id = ?", [req.params.id]);
      if (!existing) return res.status(404).json({ error: "Listing not found" });
      const channel = get("SELECT status,external_listing_id FROM listing_channels WHERE listing_id=? AND marketplace='ebay'", [existing.id]);
      if (hasEbayPublicationEvidence(existing, channel) && !["ended", "sold"].includes(channel?.status || existing.status)) {
        return res.status(409).json({ error: "End or resolve the eBay listing before deleting it." });
      }
      runInImmediateTransaction(() => {
        run("DELETE FROM listings WHERE id = ?", [req.params.id]);
        if (existing.card_id) {
          syncItemState(existing.card_id);
        }
      });
      res.json({ deleted: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });
}
