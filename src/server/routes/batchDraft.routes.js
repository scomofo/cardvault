import { sellGroup } from "../services/intake/groupSale.js";
import { requireJsonBody } from "../validation/common.js";
import { readSharedBatch, shareBatch, listSharedBatches } from "../services/intake/shared.js";
import { groupDetail, saveGroup, listGroups, releaseDraft } from "../services/intake/groups.js";
import { all, get, run, runInImmediateTransaction } from "../database.js";
import { ITEM_FIELD_MAP, LISTING_FIELD_MAP } from "../mappers/fieldMaps.js";
import { toCamel } from "../mappers/recordMappers.js";
import { intakeCard, verifySavedCopy, verifyBatchVersion, validateCard, validId, money, string, fail } from "../services/intake/cards.js";
import { requireProtectedConfigWrite } from "../auth.js";

// Create-only draft operation: never calls a marketplace, and never overwrites
// an existing card or another workflow's draft. Item + listing commit atomically.
export function createReviewedBatchDraft(body) {
  if (!body || typeof body !== "object" || !["photo", "inventory"].includes(body.source)) fail("Invalid draft request");
  const { item, draft, batchId } = body;
  if (!item || !draft || ![item.id, draft.id, batchId].every(validId)) fail("Invalid item, draft or batch ID");
  if (draft.cardId !== item.id || draft.platform !== "ebay" || draft.format !== "fixed") fail("Only linked eBay fixed-price drafts are supported");
  validateCard(body);
  string(draft.listingTitle, "Title", 80, true);
  string(draft.listingDescription, "Description", 10000, true);
  const price = money(draft.startPrice, "Price", true), shipping = money(draft.shipping, "Buyer shipping");
  const profile = {
    currency: "CAD", estimatedPostage: money(draft.shippingProfile?.estimatedPostage, "Estimated postage"),
    packagingCost: money(draft.shippingProfile?.packagingCost, "Packaging cost"),
  };
  return runInImmediateTransaction(() => {
    verifyBatchVersion(batchId, body.sharedVersion);
    let storedItem = get("SELECT * FROM user_items WHERE id = ?", [item.id]);
    const existing = get("SELECT * FROM listings WHERE id = ?", [draft.id]);
    if (existing) {
      const channels = all("SELECT id FROM listing_channels WHERE listing_id = ?", [existing.id]);
      if (existing.card_id !== item.id || existing.export_batch_id !== batchId || existing.status !== "draft" || existing.publish_status !== "draft" || existing.external_listing_id || channels.length) {
        fail("This draft changed or entered publication. Review it in Sales before continuing.", 409);
      }
      if (!storedItem || storedItem.status === "sold" || storedItem.sale_status === "sold") fail("This card is no longer available", 409);
      if (existing.listing_title !== draft.listingTitle || existing.listing_description !== draft.listingDescription ||
          existing.start_price !== price || existing.shipping !== shipping || existing.shipping_profile !== JSON.stringify(profile)) {
        fail("The saved draft differs from this batch. Review the existing draft in Sales.", 409);
      }
      verifySavedCopy(toCamel(storedItem, ITEM_FIELD_MAP), body);
      return { item: toCamel(storedItem, ITEM_FIELD_MAP), listing: toCamel(existing, LISTING_FIELD_MAP), reused: true };
    }
    intakeCard(body);
    run(`INSERT INTO listings
      (id, card_id, card_name, card_set, card_number, platform, format, listing_title, listing_description,
       start_price, shipping, shipping_profile, item_specifics, image_count, quantity, status, publish_status,
       automation_state, export_batch_id, notes)
       VALUES (?,?,?,?,?,'ebay','fixed',?,?,?,?,?,?,2,1,'draft','draft','draft',?,?)`,
    [draft.id, item.id, item.name, item.set || "", item.number || "", draft.listingTitle, draft.listingDescription, price, shipping,
      JSON.stringify(profile), JSON.stringify({ Condition: item.condition, Parallel: item.parallel || "", Currency: "CAD" }), batchId,
      "Batch-reviewed draft only; not marketplace-validated or published."]);
    // Keep existing costs, identity, photos and condition intact; only mark the draft workflow.
    run("UPDATE user_items SET listing_status = 'draft' WHERE id = ?", [item.id]);
    storedItem = get("SELECT * FROM user_items WHERE id = ?", [item.id]);
    return { item: toCamel(storedItem, ITEM_FIELD_MAP), listing: toCamel(get("SELECT * FROM listings WHERE id = ?", [draft.id]), LISTING_FIELD_MAP), reused: false };
  });
}

export function registerBatchDraftRoutes(app) {
  const respond = (action) => (req, res) => {
    try { res.json(action(req)); }
    catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  };
  const write = [requireProtectedConfigWrite, requireJsonBody];
  app.get("/api/batch/shared", respond(listSharedBatches));
  app.get("/api/batch/shared/:id", respond((req) => readSharedBatch(req.params.id)));
  app.post("/api/batch/shared", ...write, respond((req) => shareBatch(req.body)));
  app.get("/api/batch/groups", respond(listGroups));
  app.get("/api/batch/groups/:id", respond((req) => groupDetail(req.params.id)));
  app.post("/api/batch/groups", ...write, respond((req) => saveGroup(req.body)));
  app.post("/api/batch/groups/:id/sale", ...write, respond((req) => sellGroup(req.params.id, req.body)));
  app.post("/api/batch/groups/:id/release", ...write, respond((req) => releaseDraft(req.params.id, req.body)));
  app.post("/api/batch/cards", requireProtectedConfigWrite, (req, res) => {
    try {
      const body = req.body;
      const item = validateCard(body, true);
      if (body.source !== "photo") fail("Select a new card to add to your collection.");
      const result = runInImmediateTransaction(() => {
        verifyBatchVersion(body.batchId, body.sharedVersion);
        const reused = Boolean(get("SELECT 1 FROM user_items WHERE id=?", [item.id]));
        return { item: toCamel(intakeCard(body, true), ITEM_FIELD_MAP), reused };
      });
      res.status(result.reused ? 200 : 201).json(result);
    } catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });
  app.post("/api/listings/draft", requireProtectedConfigWrite, (req, res) => {
    try { const result = createReviewedBatchDraft(req.body); res.status(result.reused ? 200 : 201).json(result); }
    catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });
}
