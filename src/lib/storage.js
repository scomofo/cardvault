// IndexedDB holds photos, resumable batches and large offline snapshots.
const DB_NAME = "cardvault";
const DB_VERSION = 4;
const LISTS = "reference_lists", CODES = "reference_codes";
const MATCH_STORE = "photo_matches";
const IMG_STORE = "images";
const SESSION_STORE = "batch_sessions";

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots");
      if (!db.objectStoreNames.contains(LISTS)) db.createObjectStore(LISTS, { keyPath: "name" });
      if (!db.objectStoreNames.contains(CODES)) {
        db.createObjectStore(CODES, { keyPath: ["name", "code"] }).createIndex("code", "code");
      }
      if (!db.objectStoreNames.contains(MATCH_STORE)) db.createObjectStore(MATCH_STORE).createIndex("savedAt", "savedAt");
      if (!db.objectStoreNames.contains(IMG_STORE)) db.createObjectStore(IMG_STORE);
      if (!db.objectStoreNames.contains(SESSION_STORE)) db.createObjectStore(SESSION_STORE);
    };
    let blocked = false;
    req.onblocked = () => { blocked = true; dbPromise = null; reject(new Error("Close other CardVault tabs and reload to update photo storage.")); };
    req.onsuccess = () => {
      if (blocked) { req.result.close(); return; }
      req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

export async function saveImage(id, dataUrl) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, "readwrite");
    tx.objectStore(IMG_STORE).put(dataUrl, id);
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Image save aborted"));
  });
}

export async function loadImage(id) {
  if (!id) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, "readonly");
    const req = tx.objectStore(IMG_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteImage(id) {
  if (!id) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, "readwrite");
    tx.objectStore(IMG_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadBatchSession(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, "readonly");
    const req = tx.objectStore(SESSION_STORE).get(key);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBatchSession(key, queue) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, "readwrite");
    const store = tx.objectStore(SESSION_STORE);
    if (queue.length) store.put(queue, key);
    else store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Batch save aborted"));
  });
}

export async function cleanupOrphanedImages(validIds) {
  const valid = new Set(validIds);
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, "readwrite");
    const store = tx.objectStore(IMG_STORE);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      if (!valid.has(cursor.key)) cursor.delete();
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// Checklists stay local unless explicitly shared with the server.
// Read only the rows for a printed number instead of loading whole files per scan.
export async function listChecklists() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(LISTS).objectStore(LISTS).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Older checklist imports do not have set metadata. Page through their index
// only when the set picker is opened, keeping at most one page of rows here.
export async function checklistSets() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const sets = new Map();
    const tx = db.transaction(CODES);
    const store = tx.objectStore(CODES);
    tx.onabort = () => reject(tx.error || new Error("Could not read checklist sets."));
    tx.oncomplete = () => resolve([...sets.values()].sort((a, b) => b.year.localeCompare(a.year) || a.set.localeCompare(b.set)));
    function page(after) {
      const request = store.getAll(after, 500);
      request.onsuccess = () => {
        const rows = request.result;
        for (const row of rows) {
          for (const { set, year } of row.cards) {
            if (set && year) sets.set(JSON.stringify([set.toLowerCase(), year]), { set, year: String(year) });
          }
        }
        const last = rows.at(-1);
        if (rows.length === 500) page(IDBKeyRange.lowerBound([last.name, last.code], true));
      };
    }
    page();
  });
}

// Only load the checklist the collector chooses for set completion.
export async function readChecklist(name) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(CODES).objectStore(CODES).getAll(IDBKeyRange.bound([name], [name, []]));
    request.onsuccess = () => resolve(request.result.flatMap((row) => row.cards));
    request.onerror = () => reject(request.error);
  });
}

export async function checklistMatches(code) {
  if (!code) return [];
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(CODES).objectStore(CODES).index("code").getAll(code);
    request.onsuccess = () => resolve(request.result.flatMap((group) =>
      group.cards.map((card) => ({ ...card, checklist: group.name }))));
    request.onerror = () => reject(request.error);
  });
}

// A replacement and its index commit together. Pass null to remove the file.
export async function writeChecklist(name, byCode) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([LISTS, CODES], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("Could not update the reference list."));
    try {
      const codes = tx.objectStore(CODES), lists = tx.objectStore(LISTS);
      codes.delete(IDBKeyRange.bound([name], [name, []]));
      if (!byCode) { lists.delete(name); return; }
      let count = 0;
      for (const [code, cards] of byCode) {
        count += cards.length;
        codes.put({ name, code, cards });
      }
      if (!count) throw new Error("No usable references.");
      lists.put({ name, count });
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

// Store only a fingerprint and its suggested fields. Never duplicate photo data.
export async function readPhotoMatch(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(MATCH_STORE).objectStore(MATCH_STORE).get(key);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result?.suggestion);
  });
}

export async function savePhotoMatch(key, suggestion) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MATCH_STORE, "readwrite");
    const store = tx.objectStore(MATCH_STORE);
    store.put({ savedAt: Date.now(), suggestion }, key);
    const count = store.count();
    count.onsuccess = () => {
      let excess = count.result - 500;
      if (excess <= 0) return;
      const oldest = store.index("savedAt").openKeyCursor();
      oldest.onsuccess = () => {
        const cursor = oldest.result;
        if (cursor && excess-- > 0) { store.delete(cursor.primaryKey); cursor.continue(); }
      };
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export async function clearAllImages() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IMG_STORE, SESSION_STORE, MATCH_STORE, LISTS, CODES, "snapshots"], "readwrite");
    tx.objectStore("snapshots").clear();
    tx.objectStore(LISTS).clear();
    tx.objectStore(CODES).clear();
    tx.objectStore(MATCH_STORE).clear();
    tx.objectStore(IMG_STORE).clear();
    tx.objectStore(SESSION_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Storage clear aborted"));
  });
}

export async function exportAllImages() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, "readonly");
    const store = tx.objectStore(IMG_STORE);
    const images = {};
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      images[cursor.key] = cursor.value;
      cursor.continue();
    };
    tx.oncomplete = () => resolve(images);
    tx.onerror = () => reject(tx.error);
  });
}

export async function importAllImages(images = {}, { replace = true } = {}) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IMG_STORE, "readwrite");
    const store = tx.objectStore(IMG_STORE);
    if (replace) store.clear();
    Object.entries(images).forEach(([id, dataUrl]) => {
      if (id && dataUrl) store.put(dataUrl, id);
    });
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("Image restore aborted"));
  });
}

export function compressImage(dataUrl, maxDim = 1200, quality = 0.85) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const { naturalWidth: w, naturalHeight: h } = img;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

export function checkImageQuality(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth, h = img.naturalHeight;
      const minEdge = Math.min(w, h);
      if (minEdge < 400) {
        resolve({ ok: false, warning: `Image too small (${w}×${h}). Use a closer shot for better results.` });
      } else if (minEdge < 600) {
        resolve({ ok: true, warning: `Low resolution (${w}×${h}). Consider a higher-quality photo.` });
      } else {
        resolve({ ok: true, warning: null });
      }
    };
    img.onerror = () => resolve({ ok: false, warning: "Could not read image" });
    img.src = dataUrl;
  });
}

// Structured data in localStorage with versioning
const SCHEMA_VERSION = 1;
const migrations = {
  // Future: { from: 1, to: 2, migrate: (data) => data }
};

function storageKey(key) { return `cv8_${key}`; }

export function loadData(key, fallback = []) {
  try {
    const raw = localStorage.getItem(storageKey(key));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    let data = parsed.data ?? parsed;
    let version = parsed.v ?? 0;
    while (version < SCHEMA_VERSION) {
      const m = Object.values(migrations).find((m) => m.from === version);
      if (!m) break;
      data = m.migrate(data);
      version = m.to;
    }
    return data;
  } catch { return fallback; }
}

export function saveData(key, data) {
  try {
    localStorage.setItem(storageKey(key), JSON.stringify({ v: SCHEMA_VERSION, data }));
    return true;
  } catch (e) {
    if (e.name === "QuotaExceededError" || e.code === 22) {
      console.error(`Storage quota exceeded for ${key}`);
      return false;
    }
    console.error(`Storage save failed for ${key}:`, e);
    return false;
  }
}

export function loadString(key, fallback = "") {
  return localStorage.getItem(storageKey(key)) || fallback;
}

export function saveString(key, value) {
  if (value !== undefined && value !== null) localStorage.setItem(storageKey(key), value);
}

export function clearAppData() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith("cv8_")) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
}

// One transaction migrates old batches and their photos, or rolls everything back.
// Revisions also reject stale writes from a second tab instead of losing its work.
export async function transactSellingBatch(transform) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([SESSION_STORE, IMG_STORE], "readwrite");
    const store = tx.objectStore(SESSION_STORE);
    const values = {};
    let remaining = 3, result, failure;
    for (const key of ["selling", "scan", "tools"]) {
      const request = store.get(key);
      request.onsuccess = () => {
        values[key] = request.result;
        if (--remaining) return;
        try {
          const change = transform(values);
          result = change.session;
          store.put(result, "selling");
          if (change.migrate) {
            for (const queue of [values.scan || [], values.tools || []]) {
              for (const item of queue) {
                const front = item.front || item.frontImg, back = item.back || item.backImg;
                if (front) tx.objectStore(IMG_STORE).put(front, `img_${item.id}_front`);
                if (back) tx.objectStore(IMG_STORE).put(back, `img_${item.id}_back`);
              }
            }
            store.delete("scan"); store.delete("tools");
          }
        } catch (error) { failure = error; tx.abort(); }
      };
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(failure || tx.error || new Error("Selling batch storage failed"));
  });
}
