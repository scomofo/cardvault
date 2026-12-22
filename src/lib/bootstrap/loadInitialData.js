import { loadData, loadString, saveData, saveString } from "../storage.js";
import { validCollection } from "../sync/changeJournal.js";

export const collectionKeys = [
  "purchases", "catalog", "listings", "sales", "orders", "trades", "watchlist", "gradings",
];

export function loadLocalSnapshot() {
  return {
    ...Object.fromEntries(collectionKeys.map((key) => [key, loadData(key)])),
    userName: loadString("user", ""),
    shipFrom: loadString("addr", ""),
  };
}

async function readWithRetry(read) {
  try {
    return await read();
  } catch {
    // Retry just the failed read. A second failure takes the app into local mode.
    return read();
  }
}

async function readCollections(apis) {
  const values = await Promise.all(collectionKeys.map((key) => readWithRetry(async () => {
    const rows = await apis[key === "catalog" ? "items" : key].list();
    if (!validCollection(rows)) throw new Error(`Invalid ${key} response`);
    return rows;
  })));
  return Object.fromEntries(collectionKeys.map((key, index) => [key, values[index]]));
}

// First connection can follow a mix of legacy local-only work and newer
// journaled edits. Migrate the untouched inventory plus original edited rows.
// New rows (including their photos) go through normal replay. A pending delete
// already agrees with an empty server, so never recreate the deleted record.
function migrationBaseline(local, changes) {
  for (const key of collectionKeys) {
    const pending = new Map(changes.filter((entry) => entry.key === key).map((entry) => [entry.id, entry]));
    local[key] = local[key].flatMap((row) => {
      const edit = pending.get(row.id);
      if (!edit) return [row];
      return edit.before && edit.local ? [edit.before] : [];
    });
  }
  return local;
}

export async function loadInitialData({
  checkBackend,
  apis,
  migrate,
  setState,
  hydrate,
  getPending = () => loadData("pendingWrites"),
  cancelled = () => false,
}) {
  if (!await checkBackend() || cancelled()) {
    return { useServer: false, snapshot: null };
  }

  const [server, settings] = await Promise.all([
    readCollections(apis),
    readWithRetry(async () => {
      const value = await apis.settings.get();
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid settings response");
      return value;
    }),
  ]);
  if (cancelled()) return { useServer: false, snapshot: null };

  // Legacy local-only installations get one migration. After the first server
  // snapshot an empty database is meaningful, even if this device has a cache.
  const firstEmpty = !loadData("serverSnapshotSeen", false) &&
    collectionKeys.every((key) => server[key].length === 0);
  const local = firstEmpty ? migrationBaseline(loadLocalSnapshot(), getPending()) : null;
  let snapshot = server;
  if (local && collectionKeys.some((key) => local[key].length > 0)) {
    if (apis.catalog?.prepareCreate) {
      for (const item of local.catalog) {
        if (cancelled()) return { useServer: false, snapshot: null };
        await apis.catalog.prepareCreate(item);
      }
    }
    if (cancelled()) return { useServer: false, snapshot: null };
    const result = await migrate({
      ...local,
      userName: settings.userName ?? local.userName,
      shipFrom: settings.shipFrom ?? local.shipFrom,
    });
    if (cancelled()) return { useServer: false, snapshot: null };
    if (result?.errors?.length) throw new Error("Some local records could not be migrated");
    settings.userName ??= local.userName;
    settings.shipFrom ??= local.shipFrom;
    snapshot = Object.fromEntries(collectionKeys.map((key) => [key, local[key]]));
  }

  if (hydrate) {
    hydrate(snapshot, settings);
  } else {
    for (const [key, rows] of Object.entries(snapshot)) {
      setState[key](rows);
      saveData(key, rows);
    }
    for (const [key, storageKey] of [["userName", "user"], ["shipFrom", "addr"]]) {
      if (settings[key] != null) {
        setState[key](settings[key]);
        saveString(storageKey, settings[key]);
      }
    }
  }
  saveData("serverSnapshotSeen", true);
  return { useServer: true, snapshot };
}
