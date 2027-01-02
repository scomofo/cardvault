import { openDB, saveData } from "./storage.js";
import { validCollection } from "./sync/changeJournal.js";

const storeName = "snapshots";
const marker = (key) => "cv8_snapshot_" + key;
const bucketCount = 128;

// Keep a record in the same chunk after a new scan changes the display order.
// Small changes then rewrite only the affected chunks in a single transaction.
function buckets(rows) {
  const groups = Array.from({ length: bucketCount }, () => []);
  for (const row of rows) {
    let value = 0;
    for (const ch of row.id) value = (31 * value + ch.charCodeAt(0)) % bucketCount;
    groups[value].push(row);
  }
  return groups;
}

async function persist(key, rows, previous) {
  // Keep the small, synchronous caches compatible with older clients. Never
  // put a large catalog in the storage reserved for pending writes.
  if (rows.length <= 200 && JSON.stringify(rows).length < 180000 && saveData(key, rows)) {
    const hadSnapshot = localStorage.getItem(marker(key));
    localStorage.removeItem(marker(key));
    if (previous || hadSnapshot) await clearChunks(key);
    return null;
  }
  const db = await openDB();
  const chunks = buckets(rows);
  const version = crypto.getRandomValues(new Uint32Array(4)).join("-");
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    request.onsuccess = () => {
      // Another tab may have refreshed the cache since our last write.
      const prior = previous && request.result?.version === previous.version ? previous.chunks : null;
      try {
        chunks.forEach((group, index) => {
          if (prior && prior[index].length === group.length && group.every((row, i) => prior[index][i] === row)) return;
          store.put(group, [key, index]);
        });
        store.put({ version, ids: rows.map((row) => row.id) }, key);
      } catch { tx.abort(); }
    };
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("Snapshot was not saved"));
  });
  localStorage.setItem(marker(key), "1");
  localStorage.removeItem("cv8_" + key);
  return { version, chunks };
}

async function clearChunks(key) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    store.delete(key);
    for (let i = 0; i < bucketCount; i++) store.delete([key, i]);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}

export async function readCachedCollection(key) {
  if (!localStorage.getItem(marker(key))) return null;
  const db = await openDB();
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName);
    const store = tx.objectStore(storeName);
    const header = store.get(key);
    const groups = Array.from({ length: bucketCount }, (_, index) => store.get([key, index]));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => {
      try {
        const byId = new Map();
        for (const group of groups) for (const row of group.result) byId.set(row.id, row);
        resolve(header.result.ids.map((id) => byId.get(id)));
      } catch (error) { reject(error); }
    };
  });
  if (!validCollection(rows)) throw new Error("Incomplete offline collection");
  return rows;
}

// Cache failures are reported separately from rejected edits. Unsynced changes
// still have their own durable journal, written before the debounce.
export function createCollectionCache(report, write = persist) {
  const current = new Map(), pending = new Map(), active = new Map();
  function enqueue(key, rows) {
    pending.set(key, rows);
    if (active.has(key)) return;
    const drain = async () => {
      while (pending.has(key)) {
        const latest = pending.get(key);
        pending.delete(key);
        try {
          current.set(key, await write(key, latest, current.get(key)));
          report(key, true);
        } catch { report(key, false); }
      }
      active.delete(key);
    };
    active.set(key, Promise.resolve().then(drain));
  }
  async function flush() {
    while (active.size) await Promise.all(active.values());
  }
  return { enqueue, flush };
}
