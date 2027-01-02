import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { hasImageFile, isValidImageId } from "../imageStore.js";
import { fail, string, validId, verifyBatchVersion } from "./cards.js";

// Batches are transferred explicitly. The queue contains references, never
// embedded images, provider settings, authorization or an executable job.
function checkSnapshot(session) {
  if (!session || session.version !== 1 || !validId(session.id) || !Array.isArray(session.entries)
      || !Array.isArray(session.presets) || !session.defaults || typeof session.defaults !== "object") fail("Invalid batch format.");
  if (session.groupFields != null) {
    if (typeof session.groupFields !== "object" || Array.isArray(session.groupFields)) fail("Invalid group fields.");
    for (const [id, values] of Object.entries(session.groupFields)) {
      if (!validId(id) || !values || typeof values !== "object") fail("Invalid group metadata.");
      for (const [key, content] of Object.entries(values)) {
        if (!["title", "description", "price", "shipping"].includes(key)) fail("Invalid group field.");
        string(content, key, key === "description" ? 10000 : 80);
      }
    }
  }
  const seen = new Set(), items = new Set(), photos = new Set();
  for (const entry of session.entries) {
    if (!entry?.card || typeof entry.id !== "string" || !entry.id.trim() || !validId(entry.itemId)
      || !validId(entry.listingId) || !["photo", "inventory"].includes(entry.source)
      || seen.has(entry.id) || items.has(entry.itemId)) fail("Invalid or duplicate batch card.");
    seen.add(entry.id);
    items.add(entry.itemId);
    string(entry.card.name ?? "", "Card name", 300);
    if (entry.groupHold && (!validId(entry.groupHold.id) || typeof entry.groupHold.title !== "string")) fail("Invalid batch group.");
    for (const id of [entry.frontImgId, entry.backImgId]) {
      if (id == null || id === "") continue;
      if (typeof id !== "string" || !isValidImageId(id)) fail("Invalid photo reference.");
      photos.add(id);
    }
  }
  for (const id of photos) if (!hasImageFile(id)) fail("Upload all referenced photos before sharing this batch.", 409);
  const snapshot = JSON.stringify(session);
  if (/data:image\//i.test(snapshot) || session.parked || session.sharedVersion != null) fail("Share only queue data and saved image references.");
  return snapshot;
}

export function shareBatch({ session, expectedVersion }) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) fail("A valid batch revision is required.");
  const snapshot = checkSnapshot(session);
  return runInImmediateTransaction(() => {
    const existing = get("SELECT * FROM shared_batches WHERE id=?", [session.id]);
    const version = expectedVersion + 1;
    // An interrupted response can be retried with the identical contents.
    if (existing?.version !== version || existing.snapshot !== snapshot) {
      verifyBatchVersion(session.id, expectedVersion);
      run(`INSERT INTO shared_batches (id, version, snapshot, updated_at) VALUES (?,?,?,?)
        ON CONFLICT (id) DO UPDATE SET version=excluded.version, snapshot=excluded.snapshot, updated_at=excluded.updated_at`,
      [session.id, version, snapshot, new Date().toISOString()]);
    }
    return { id: session.id, version };
  });
}

export function listSharedBatches() {
  return all(`SELECT id, version, updated_at AS updatedAt, json_array_length(snapshot,'$.entries') AS count,
    json_extract(snapshot,'$.entries[0].card.name') AS firstCard FROM shared_batches ORDER BY updated_at DESC`);
}

export function readSharedBatch(id) {
  const row = get("SELECT * FROM shared_batches WHERE id=?", [id]);
  if (!row) fail("Batch no longer exists.", 404);
  return { id, version: row.version, session: JSON.parse(row.snapshot) };
}
