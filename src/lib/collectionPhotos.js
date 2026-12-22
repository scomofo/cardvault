import { mapPool } from "./pool.js";
import { validCollection } from "./sync/changeJournal.js";

const photoPattern = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const safeId = /^[a-zA-Z0-9_-]{1,128}$/;

export async function photoDataUrl(blob) {
  if (!blob?.size || !["image/jpeg", "image/png", "image/webp"].includes(blob.type)) {
    throw new Error("Invalid photo response");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = "";
  // Keep chunks divisible by three so only the last adds base64 padding.
  for (let offset = 0; offset < bytes.length; offset += 24576) {
    result += btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576)));
  }
  return `data:${blob.type};base64,${result}`;
}

export async function loadCardPhoto(id, loadLocal, api) {
  if (!id) return null;
  const local = await loadLocal(id).catch(() => null);
  return local || (api ? photoDataUrl(await api.read(id)) : null);
}

function referencedIds(catalog) {
  return [...new Set(catalog.flatMap((card) => [
    card.frontImgId ?? card.front_img_id, card.backImgId ?? card.back_img_id,
  ]).filter(Boolean))];
}

function validatePhoto(id, data) {
  if (typeof id !== "string" || !safeId.test(id) || typeof data !== "string" || !photoPattern.test(data)) {
    throw new Error(`Missing or invalid photo ${id}`);
  }
  const encoded = data.slice(data.indexOf(",") + 1);
  if (encoded.length > 11184812 || encoded.length % 4 || atob(encoded).length > 8 * 1024 * 1024) {
    throw new Error(`Invalid photo size for ${id}`);
  }
}

async function processPhotos(ids, worker) {
  const results = await mapPool(ids, 3, worker);
  const failed = results.find((result) => !result.ok);
  if (failed) throw failed.error;
}

export async function collectBackupImages(catalog, localImages, api) {
  const images = { ...localImages };
  await processPhotos(referencedIds(catalog), async (id) => {
    if (!Object.hasOwn(images, id) && api) {
      try { images[id] = await photoDataUrl(await api.read(id)); }
      catch (error) { throw new Error(`Could not back up photo ${id}. Check the server connection.`, { cause: error }); }
    }
    validatePhoto(id, images[id]);
  });
  return images;
}

export function validateRestore(data) {
  if (data?._cardvaultBackup !== true) throw new Error("Choose a CardVault backup.");
  for (const name of ["catalog", "listings", "sales", "orders", "purchases", "trades", "gradings", "watchlist"]) {
    if (!validCollection(data[name])) throw new Error(`Missing or invalid ${name}. No records were replaced.`);
  }
  if (data.images != null && (Array.isArray(data.images) || typeof data.images !== "object")) {
    throw new Error("Invalid backup photos.");
  }
  for (const id of referencedIds(data.catalog)) validatePhoto(id, data.images?.[id]);
}

export async function restorePhotos({ catalog, images }, api, saveLocal, readLocal) {
  const ids = referencedIds(catalog);
  const restored = Object.fromEntries(ids.map((id) => [id, images[id]]));
  await processPhotos(ids, async (id) => {
    const previous = await readLocal(id);
    if (previous && previous !== images[id]) throw new Error(`A different device photo already uses ID ${id}.`);
  });
  if (api) {
    await processPhotos(ids, async (id) => {
      // Never overwrite an existing server photo with different bytes.
      await api.upload(id, images[id], { onlyIfMissing: true });
      if (await photoDataUrl(await api.read(id)) !== images[id]) {
        throw new Error(`Could not verify server photo ${id}`);
      }
    });
  }
  await saveLocal(restored, { replace: false });
  await processPhotos(ids, async (id) => {
    if (await readLocal(id) !== images[id]) throw new Error(`Could not verify local photo ${id}`);
  });
}
