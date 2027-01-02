import { gradingIssue } from "../../../lib/intakeReview.js";
import { ITEM_FIELD_MAP } from "../../mappers/fieldMaps.js";
import { toCamel } from "../../mappers/recordMappers.js";
import { get, run } from "../../database.js";
import { isValidImageId, hasImageFile } from "../imageStore.js";

const CONDITIONS = new Set(["gem_mint", "mint", "near_mint", "excellent", "very_good", "good", "fair", "poor"]);
export const validId = (id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(id);
export function fail(message, status = 400) { const error = new Error(message); error.status = status; throw error; }
export function string(value, name, max, required = false) {
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) fail(`${name} is missing or invalid`);
  return value;
}
export function money(value, name, positive = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < (positive ? 0.01 : 0) || value > 1000000) fail(`${name} is invalid`);
  return Math.round(value * 100) / 100;
}

export function verifyBatchVersion(batchId, expected) {
  if (!validId(batchId)) fail("Invalid batch ID");
  const stored = get("SELECT version FROM shared_batches WHERE id=?", [batchId]);
  if ((stored?.version ?? 0) !== (expected ?? 0)) {
    fail("Another device changed this batch. Resume the latest server copy before saving.", 409);
  }
}

export function validateCard(body, keep = false) {
  const item = body?.item;
  if (!["photo", "inventory"].includes(body?.source) || !validId(item?.id) || !validId(body?.batchId)) fail("Invalid card, source or batch ID");
  if (body.identityConfirmed !== true) fail("Confirm the exact identity and variant");
  if (!keep && (body.conditionConfirmed !== true || !CONDITIONS.has(item.condition))) fail("Confirm the inspected condition");
  if (item.condition && !CONDITIONS.has(item.condition)) fail("Invalid condition");
  if (!keep && item.frontImgId && item.frontImgId === item.backImgId) fail("Use distinct front and back photos.");
  if (item.costBasisKnown != null && ![true, false, 1, 0].includes(item.costBasisKnown)) fail("Invalid acquisition cost status.");
  string(item.name, "Card name", 300, true);
  for (const field of ["set", "number", "year", "parallel", "rarity", "type", "storageLocation", "sport", "team", "manufacturer",
    "grade", "gradingCompany", "certNumber", "serialNumber", "binder"]) string(item[field] ?? "", field, 500);
  const issue = gradingIssue(item);
  if (issue) fail(issue);
  string(item.notes ?? "", "Notes", 10000);
  money(item.costBasis ?? 0, "Acquisition cost");
  if (!Array.isArray(item.priceHistory ?? [])) fail("Invalid price history");
  if (JSON.stringify(item.priceEstimate ?? {}).length > 50000 || JSON.stringify(item.priceHistory ?? []).length > 50000) fail("Pricing evidence is too large");
  return item;
}

// An interrupted save can be retried. A different card or changed details
// cannot turn into an apparent success with stale data or photos.
export function verifySavedCopy(saved, body) {
  const { item, source } = body;
  const keys = ["name", "set", "year", "number", "type", "parallel", "sport", "manufacturer", "team", "rarity",
    "grade", "gradingCompany", "certNumber", "serialNumber", "frontImgId", "backImgId"];
  if (source === "photo") keys.push("binder", "storageLocation", "notes", "condition");
  const mismatch = keys.some((key) => String(saved[key] ?? "") !== String(item[key] ?? ""));
  const known = item.costBasisKnown ?? item.priceEstimate?.costBasisKnown ?? (item.costBasis != null);
  if (mismatch || (source === "photo" && (Number(saved.costBasis) !== money(item.costBasis ?? 0, "Acquisition cost") ||
      Boolean(saved.costBasisKnown) !== Boolean(known)))) {
    fail("The saved copy differs from this batch. Review its photos and details in Collection before continuing.", 409);
  }
}

// Called within an immediate transaction. Only the workflow owning a photo
// intake may replay its create. Inventory selections never update card details.
export function intakeCard(body, keep = false) {
  const { item, batchId, source } = body;
  const stored = get("SELECT * FROM user_items WHERE id=?", [item.id]);
  if (source === "inventory" && !stored) fail("The selected card no longer exists", 404);
  if (stored && (stored.status !== "inventory" || stored.sale_status === "sold"
    || get("SELECT 1 FROM sales WHERE card_id=? LIMIT 1", [item.id]))) fail("This card is sold or already listed", 409);
  if (stored && (["listed", "active", "publishing", "needs_review", "publish_unknown"].includes(stored.listing_status) ||
      get("SELECT 1 FROM user_items WHERE id=? AND json_valid(listed_on) AND json_array_length(listed_on)>0", [item.id]))) {
    fail("This card already has marketplace activity. Check Sales first.", 409);
  }
  if (get("SELECT 1 FROM orders WHERE item_id=? LIMIT 1", [item.id]) ||
      get("SELECT 1 FROM ebay_order_lines WHERE item_id=? LIMIT 1", [item.id])) fail("This card already has an order. Check Sales first.", 409);
  if (get("SELECT 1 FROM grouped_draft_items WHERE item_id=?", [item.id])) fail("Release this copy from its group draft first.", 409);
  if (get("SELECT 1 FROM listings WHERE card_id = ? AND status != 'ended' LIMIT 1", [item.id])) fail("This card already has a draft or listing. Open it in Sales.", 409);
  if (get("SELECT 1 FROM listing_channels c JOIN listings l ON l.id = c.listing_id WHERE l.card_id = ? AND c.status NOT IN ('ended', 'sold') LIMIT 1", [item.id])) fail("This card has marketplace activity that needs review", 409);
  if (body.expectedItemUpdatedAt && stored?.updated_at !== body.expectedItemUpdatedAt) fail("This card changed since selection. Remove it from the batch and select it again.", 409);
  if (stored && source === "photo" && (stored.intake_batch_id !== batchId || !keep)) fail("This card already exists. Select it from inventory.", 409);
  if (stored) verifySavedCopy(toCamel(stored, ITEM_FIELD_MAP), body);
  if (stored && !keep && (stored.condition !== item.condition || stored.condition_known === 0)) fail("Review this copy’s condition in Collection.", 409);
  for (const id of [item.frontImgId, item.backImgId]) {
    if (keep && !id) continue;
    if (typeof id !== "string" || !isValidImageId(id) || !hasImageFile(id)) {
      fail(keep ? "A selected photo has not reached the server." : "Both front and back photos must reach the server before saving a draft", 409);
    }
  }
  if (stored) return stored;
  const hash = typeof item.frontImgPhash === "string" && /^[a-f0-9]{16}$/i.test(item.frontImgPhash) ? item.frontImgPhash : null;
  const known = item.costBasisKnown ?? item.priceEstimate?.costBasisKnown ?? (item.costBasis != null);
  const inspected = Boolean(item.condition && body.conditionConfirmed === true);
  run(`INSERT INTO user_items
    (id, intake_batch_id, name, card_set, card_number, year, parallel, rarity, type, condition, storage_location,
     sport, team, manufacturer, notes, front_img_id, back_img_id, front_img_phash, cost_basis, price_estimate, price_history,
     grade, grading_company, cert_number, serial_number, binder, cost_basis_known, condition_known, status, listing_status, sale_status, listed_on)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'inventory','not_listed','available','[]')`,
  [item.id, batchId, item.name, item.set || "", item.number || "", item.year || "", item.parallel || "", item.rarity || "", item.type || "sports",
    inspected ? item.condition : "", item.storageLocation || "", item.sport || "", item.team || "", item.manufacturer || "", item.notes || "",
    item.frontImgId || null, item.backImgId || null, hash, money(item.costBasis ?? 0, "Acquisition cost"),
    JSON.stringify({ ...item.priceEstimate, costBasisKnown: Boolean(known) }), JSON.stringify(item.priceHistory || []),
    item.grade || "", item.gradingCompany || "", item.certNumber || "", item.serialNumber || "", item.binder || "", Number(Boolean(known)), Number(inspected)]);
  return get("SELECT * FROM user_items WHERE id=?", [item.id]);
}
