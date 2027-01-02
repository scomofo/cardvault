import { hasImageFile } from "../imageStore.js";
import { quantityIssue } from "../../../lib/intakeReview.js";
import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { toCamel, toCamelArray } from "../../mappers/recordMappers.js";
import { ITEM_FIELD_MAP } from "../../mappers/fieldMaps.js";
import { fail, intakeCard, money, string, validId, validateCard, verifyBatchVersion, verifySavedCopy } from "./cards.js";

export function listGroups() {
  return all(`SELECT g.id, g.kind, g.title, g.price, g.shipping, g.created_at AS createdAt,
    COUNT(m.item_id) AS count FROM grouped_drafts g JOIN grouped_draft_items m ON g.id=m.draft_id
    WHERE g.released_at IS NULL GROUP BY g.id ORDER BY g.created_at DESC`);
}

export function groupDetail(id, checkImages = true) {
  const draft = get("SELECT * FROM grouped_drafts WHERE id=? AND released_at IS NULL", [id]);
  if (!draft) fail("This group was released or no longer exists. Refresh group drafts.", 404);
  const items = all(`SELECT i.* FROM grouped_draft_items m JOIN user_items i ON i.id=m.item_id
    WHERE m.draft_id=? ORDER BY m.position`, [id]);
  if (items.length < (draft.kind === "quantity" ? 1 : 2) || items.some((item) => item.status !== "inventory" || item.sale_status === "sold" || item.listing_status !== "group_draft")) {
    fail("A reserved copy changed. Check the group before export.", 409);
  }
  if (checkImages && items.some((card) => !hasImageFile(card.front_img_id) || !hasImageFile(card.back_img_id))) {
    fail("A reserved photo is missing. Restore the photos or release the group before rebuilding it.", 409);
  }
  return { ...toCamel(draft, { batch_id: "batchId", created_at: "createdAt" }),
    quantity: draft.kind === "quantity" ? items.length : 1, items: toCamelArray(items, ITEM_FIELD_MAP) };
}

export function saveGroup(body) {
  const { id, batchId, kind, members } = body;
  if (!validId(id) || !validId(batchId) || !["lot", "quantity"].includes(kind) || body.confirmed !== true) fail("Confirm this group draft and all physical copies before saving.");
  if (!Array.isArray(members) || members.length < 2) fail("Choose at least two cards.");
  const title = string(body.title, "Group title", 80, true);
  const description = string(body.description, "Description", 10000, true);
  const price = money(body.price, "Price", true), shipping = money(body.shipping, "Buyer shipping");
  const ids = members.map((member) => {
    if (member?.batchId !== batchId) fail("All copies must be in one batch.");
    return validateCard(member).id;
  });
  if (new Set(ids).size !== ids.length) fail("Each physical copy can only appear once.");
  return runInImmediateTransaction(() => {
    verifyBatchVersion(batchId, body.sharedVersion);
    const existing = get("SELECT * FROM grouped_drafts WHERE id=?", [id]);
    if (existing) {
      if (existing.released_at) fail("This group was released. Create a new group.", 409);
      const draft = groupDetail(id);
      if (draft.batchId !== batchId || draft.kind !== kind || draft.title !== title || draft.description !== description ||
          draft.price !== price || draft.shipping !== shipping || JSON.stringify(ids) !== JSON.stringify(draft.items.map((item) => item.id))) {
        fail("A different version of this group was already saved. Review it in Batch.", 409);
      }
      draft.items.forEach((copy, index) => verifySavedCopy(copy, members[index]));
      return { ...draft, reused: true };
    }
    const cards = members.map((member) => intakeCard(member));
    const imageIds = cards.flatMap((item) => [item.front_img_id, item.back_img_id]);
    if (new Set(imageIds).size !== imageIds.length) fail("Use each copy’s own front and back photos.");
    if (kind === "quantity") {
      const issue = quantityIssue(toCamelArray(cards, ITEM_FIELD_MAP));
      if (issue) fail(issue);
    }
    run("INSERT INTO grouped_drafts (id,batch_id,kind,title,description,price,shipping) VALUES (?,?,?,?,?,?,?)",
      [id, batchId, kind, title, description, price, shipping]);
    cards.forEach((card, position) => {
      run("UPDATE user_items SET listing_status='group_draft',updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?", [card.id]);
      run("INSERT INTO grouped_draft_items(draft_id,item_id,position) VALUES (?,?,?)", [id, card.id, position]);
    });
    return { ...groupDetail(id), reused: false };
  });
}

export function releaseDraft(id, body) {
  if (body.confirmed !== true) fail("Confirm that no external listing depends on these copies.");
  return runInImmediateTransaction(() => {
    const draft = groupDetail(id, false);
    if (body.count !== draft.items.length) fail("Reserved copies changed. Refresh the group before releasing it.", 409);
    run("DELETE FROM grouped_draft_items WHERE draft_id=?", [id]);
    run("UPDATE grouped_drafts SET released_at=datetime('now') WHERE id=?", [id]);
    const items = draft.items.map((card) => {
      run("UPDATE user_items SET listing_status='not_listed',updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?", [card.id]);
      return toCamel(get("SELECT * FROM user_items WHERE id=?", [card.id]), ITEM_FIELD_MAP);
    });
    return { id, items };
  });
}
