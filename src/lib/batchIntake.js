import { buildDraftPayload, draftReadiness } from "./batchDraft.js";
import { photoDataUrl } from "./collectionPhotos.js";
import { mapPool } from "./pool.js";

// Validate the complete selection before appending any cards. Keep browser
// selection order, even if names collide or the files read at different speeds.
export function photoPairs(files, paired) {
  if (paired && files.length % 2) throw new Error("Front/back pairs require an even number of photos in front, back order");
  if (files.some((file) => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || !file.size || file.size > 8 * 1024 * 1024)) {
    throw new Error("Use JPEG, PNG or WebP photos up to 8 MB each");
  }
  const cards = [];
  for (let i = 0; i < files.length; i += paired ? 2 : 1) cards.push({ front: files[i], back: paired ? files[i + 1] : null });
  return cards;
}

function references(entries) {
  return [...new Set(entries.flatMap((card) => [card.frontImgId, card.backImgId]).filter(Boolean))];
}

async function transfer(ids, work) {
  const outcomes = await mapPool(ids, 3, work);
  const failed = outcomes.find((result) => !result.ok);
  if (failed) throw failed.error;
}

export function sharedSnapshot(session) {
  const data = { ...session };
  for (const key of ["parked", "sharedVersion", "sharedRevision", "sharedPhotos", "revision"]) delete data[key];
  return data;
}

export async function uploadIntakePhotos(entries, { load, images }, sharedPhotos = []) {
  const known = new Set(sharedPhotos);
  const ids = references(entries.filter((row) => row.source === "photo"));
  await transfer(ids.filter((id) => !known.has(id)), async (id) => {
    const data = await load(id);
    if (!data) throw new Error("A photo is missing from this device. Restore it before saving.");
    await images.upload(id, data, { onlyIfMissing: true });
  });
}

// Committing the local revision comes last so a failed network call keeps the
// previous server version for a safe retry. Images use write-once IDs.
export async function shareIntake({ store, api, ...io }) {
  const source = store.getSnapshot().session;
  await uploadIntakePhotos(source.entries, io, source.sharedPhotos);
  const result = await api.share({ session: sharedSnapshot(source), expectedVersion: source.sharedVersion || 0 });
  return store.mutate((session) => {
    if (session !== source) throw new Error("The batch changed while sharing. Review the server copy.");
    return { ...session, sharedVersion: result.version, sharedRevision: session.revision + 1, sharedPhotos: references(source.entries) };
  });
}

// Keep any unsent work on this device. Parked batches never travel inside a
// different batch and swapping never merges cards or starts identification.
export function switchBatch(current, incoming, localIndex = -1) {
  const parked = (current.parked || []).filter((_, index) => index !== localIndex);
  if (current.entries.length && current.sharedRevision !== current.revision) {
    const copy = { ...current };
    delete copy.parked;
    parked.push(copy);
  }
  const clean = localIndex < 0 || incoming.sharedRevision === incoming.revision;
  return { ...incoming, parked, sharedRevision: clean ? current.revision + 1 : null };
}

export async function resumeIntake(id, { store, api, images, load, save }) {
  const before = store.getSnapshot().session;
  const { session, version } = await api.resume(id);
  if (session.id !== id || session.version !== 1 || !Array.isArray(session.entries)) throw new Error("Invalid shared batch.");
  const sharedPhotos = references(session.entries);
  await transfer(sharedPhotos, async (photoId) => {
    const photo = await photoDataUrl(await images.read(photoId));
    const previous = await load(photoId);
    if (previous && previous !== photo) throw new Error("A different local photo uses this ID. Your batch has not been replaced.");
    if (!previous) await save(photoId, photo);
  });
  return store.mutate((current) => {
    if (current !== before) throw new Error("Your local batch changed during transfer. Try again.");
    return switchBatch(current, { ...session, sharedVersion: version, sharedPhotos });
  });
}

export function groupPayload(session, group, details) {
  const entries = session.entries.filter((entry) => entry.groupHold?.id === group.id && entry.stage !== "saved");
  if (entries.length < 2 || JSON.stringify(entries.map((entry) => entry.id)) !== JSON.stringify(group.members)) {
    throw new Error("Review the group membership before saving.");
  }
  if (entries.some((entry) => draftReadiness(entry, 0).issues.length || entry.disposition !== "lot")) {
    throw new Error("Confirm the identity and inspected condition of each copy and add both photos.");
  }
  if (String(details.price).trim() === "" || String(details.shipping).trim() === "") throw new Error("Enter price and buyer shipping.");
  return { id: group.id, batchId: session.id, sharedVersion: session.sharedVersion, kind: group.kind === "quantity" ? "quantity" : "lot",
    title: details.title, description: details.description, price: Number(details.price), shipping: Number(details.shipping),
    confirmed: details.confirmed === true,
    members: entries.map((entry) => {
      const payload = buildDraftPayload(entry, session.id);
      delete payload.draft;
      return payload;
    }) };
}

function cell(input) {
  let text = String(input ?? "");
  if (/^[\s\p{Cc}]*[=+@-]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

// One row per offer. Each physical ID and photo pair is retained in the same
// order as the manifest. There is no marketplace command or publication flag.
export function groupedDraftCsv(draft) {
  const members = draft.items.map((item) => ({ id: item.id, location: item.storageLocation || item.binder,
    name: item.name, year: item.year, set: item.set, number: item.number, variant: item.parallel, condition: item.condition,
    grade: item.grade, gradingCompany: item.gradingCompany, certNumber: item.certNumber, serialNumber: item.serialNumber,
    front: item.frontImgId, back: item.backImgId }));
  return [
    ["Draft ID", "Type", "Title", "Description", "Quantity", "Price CAD", "Buyer shipping CAD", "Physical copies", "Member details JSON"],
    [draft.id, draft.kind, draft.title, draft.description, draft.quantity, draft.price.toFixed(2), draft.shipping.toFixed(2), members.length, JSON.stringify(members)],
  ].map((row) => row.map(cell).join(",")).join("\r\n");
}
