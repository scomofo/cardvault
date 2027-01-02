import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { loadImage, saveString } from "./storage";
import { createCollectionCache, readCachedCollection } from "./collectionCache";
import { scheduleAuctionNotification, clearAllTimers } from "./notifications";
import {
  checkBackend, itemsAPI, imagesAPI, salesAPI, ordersAPI, listingsAPI, tradesAPI,
  watchlistAPI, gradingsAPI, purchasesAPI, settingsAPI, migrateAPI,
} from "./api";
import { collectionKeys, loadInitialData, loadLocalSnapshot } from "./bootstrap/loadInitialData";
import { backfillFrontImgPhashes } from "./phashBackfill";
import { createPendingStore } from "./sync/pendingStore";
import { createSyncEngine } from "./sync/syncEngine";
import { queueSale, saleReplay, withPendingSales } from "./sync/offlineSales";
import { validCollection } from "./sync/changeJournal";

const DataCtx = createContext(null);
const apis = {
  purchases: purchasesAPI,
  catalog: {
    ...itemsAPI,
    async prepareCreate(item, before) {
      // Offline scans have already committed photos to IndexedDB. Send those
      // before the card and any linked draft, using the original image IDs.
      for (const id of [item.frontImgId, item.backImgId]) {
        if (!id || before?.frontImgId === id || before?.backImgId === id) continue;
        const image = await loadImage(id);
        if (!image) throw new Error("Missing local scan photo");
        await imagesAPI.upload(id, image, { onlyIfMissing: true });
      }
    },
  },
  listings: listingsAPI,
  sales: salesAPI,
  orders: ordersAPI,
  trades: tradesAPI,
  watchlist: watchlistAPI,
  gradings: gradingsAPI,
  settings: {
    update: (id, row) => settingsAPI.update({ [id]: row.value }),
  },
};
const profileKeys = { userName: "user", shipFrom: "addr" };
const profileRows = (values) => Object.keys(profileKeys).map((id) => ({ id, value: values[id] ?? "" }));

function asState(key, rows) {
  return key === "settings" ? Object.fromEntries(rows.map(({ id, value }) => [id, value])) : { [key]: rows };
}

function migrate({ userName, shipFrom, ...collections }) {
  return migrateAPI.send({ ...collections, restoreEmpty: true, userName, shipFrom, settings: { userName, shipFrom } });
}

export function useData() {
  return useContext(DataCtx);
}

export function DataProvider({ children }) {
  const [useServer, setUseServer] = useState(false);
  const [loading, setLoading] = useState(true);
  const [inventoryProgress, setInventoryProgress] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState(null);
  const useServerRef = useRef(false);
  const cacheFailures = useRef(new Set());
  const initialized = useRef(false);
  const generation = useRef(0);
  const connecting = useRef(null);

  const [engine] = useState(() => {
    const { userName, shipFrom, ...collections } = loadLocalSnapshot();
    return createSyncEngine({
      snapshot: { ...collections, manualSales: [], settings: profileRows({ userName, shipFrom }) },
      ...createPendingStore(),
      onPendingChange: setSyncStatus,
      onSyncStateChange: setSyncing,
    });
  });
  const [data, setData] = useState(() => ({
    ...Object.fromEntries(collectionKeys.map((key) => [key, engine.rows(key)])),
    ...asState("settings", engine.rows("settings")),
  }));

  const status = useCallback(() => {
    const state = engine.status();
    return {
      ...state, useServer: useServerRef.current,
      cacheError: cacheFailures.current.size > 0,
    };
  }, [engine]);

  const [cache] = useState(() => createCollectionCache((key, saved) => {
    if (saved) cacheFailures.current.delete(key);
    else cacheFailures.current.add(key);
    setSyncStatus(status());
  }));

  const showRows = useCallback((key, rows) => {
    const patch = asState(key, rows);
    try {
      if (key === "settings") {
        for (const [id, value] of Object.entries(patch)) saveString(profileKeys[id], value);
      } else cache.enqueue(key, rows);
      cacheFailures.current.delete(key);
    } catch {
      cacheFailures.current.add(key);
    }
    setData((previous) => ({ ...previous, ...patch }));
    setSyncStatus(status());
  }, [cache, status]);

  // Use the engine's synchronous working copy, not a React state updater, so
  // StrictMode cannot duplicate side effects and a same-tick flush sees edits.
  const setters = useMemo(() => {
    function edit(key, updater) {
      const next = typeof updater === "function" ? updater(engine.rows(key)) : updater;
      engine.scheduleCollectionSync(key, useServerRef.current ? apis[key] : null, next);
      showRows(key, next);
    }
    const methods = {};
    for (const key of collectionKeys) {
      methods[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value) => edit(key, value);
    }
    for (const id of Object.keys(profileKeys)) {
      methods[`set${id[0].toUpperCase()}${id.slice(1)}`] = (value) =>
        edit("settings", (rows) => rows.map((row) => row.id === id ? { id, value } : row));
    }
    return methods;
  }, [engine, showRows]);

  const hydrateCollections = useCallback((patch, options) => {
    for (const [key, rows] of Object.entries(patch)) {
      if (!collectionKeys.includes(key) || !validCollection(rows)) continue;
      showRows(key, engine.hydrate(key, rows, options));
    }
  }, [engine, showRows]);

  const resolveSyncConflict = useCallback((key, id) => {
    const rows = engine.acceptServer(key, id);
    if (rows && key !== "manualSales") showRows(key, rows);
  }, [engine, showRows]);

  const queueManualSale = useCallback(async (attempt) => queueSale(engine, attempt), [engine]);

  const flushSync = useCallback(async () => {
    await engine.flushSync();
    await cache.flush();
    return status();
  }, [engine, cache, status]);

  const retrySync = useCallback(() => {
    if (connecting.current) return connecting.current;
    const token = generation.current;
    const cancelled = () => token !== generation.current;
    async function init() {
      let hydrated = false;
      try {
        await engine.flushSync();
        if (cancelled()) return status();
        useServerRef.current = false;
        const result = await loadInitialData({
          checkBackend,
          apis: {
            ...apis,
            items: { list: () => itemsAPI.list(undefined, (progress) => {
              if (!cancelled() && !initialized.current) setInventoryProgress(progress);
            }) },
            settings: settingsAPI,
          },
          migrate,
          getPending: engine.pending,
          cancelled,
          hydrate(snapshot, settings) {
            hydrated = true;
            hydrateCollections(snapshot);
            showRows("settings", engine.hydrate("settings", profileRows(settings)));
          },
        });
        if (cancelled()) return status();
        useServerRef.current = result.useServer;
        setUseServer(result.useServer);
        if (result.useServer) {
          await engine.replay({ ...apis, manualSales: saleReplay(engine, salesAPI, hydrateCollections) }, cancelled);
        }
      } catch (error) {
        if (!cancelled()) {
          console.warn("Failed to load from server, using local data:", error);
          setUseServer(false);
          useServerRef.current = false;
        }
      } finally {
        if (!hydrated && !cancelled() && !initialized.current) {
          // This is a local baseline, never evidence that a pending write
          // reached the server. Read large snapshots only on failed startup.
          await Promise.all(collectionKeys.map(async (key) => {
            try {
              const rows = await readCachedCollection(key);
              if (!rows || cancelled()) return;
              const visible = engine.restoreCache(key, rows);
              setData((previous) => ({ ...previous, [key]: visible }));
            } catch { cacheFailures.current.add(key); }
          }));
          if (!cancelled()) setSyncStatus(status());
        }
        if (!cancelled()) {
          initialized.current = true;
          setInventoryProgress(null);
          setLoading(false);
          connecting.current = null;
        }
      }
      return status();
    }
    connecting.current = init();
    return connecting.current;
  }, [engine, hydrateCollections, showRows, status]);

  useEffect(() => {
    retrySync();
    window.addEventListener("online", retrySync);
    return () => {
      generation.current += 1;
      connecting.current = null;
      engine.clearTimers();
      window.removeEventListener("online", retrySync);
    };
  }, [engine, retrySync]);

  const { listings, catalog } = data;
  const { setCatalog } = setters;

  useEffect(() => {
    listings
      .filter((listing) => listing.status === "active" && listing.format === "auction")
      .forEach(scheduleAuctionNotification);
    return () => clearAllTimers();
  }, [listings]);

  useEffect(() => {
    if (loading) return;
    backfillFrontImgPhashes(catalog, setCatalog);
    // Run once after initial load; subsequent catalog changes don't retrigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const value = useMemo(() => ({
    ...withPendingSales(data, engine.pendingRows("manualSales")), ...setters, ...(syncStatus ?? engine.status()),
    storageError: engine.status().storageError, cacheError: cacheFailures.current.size > 0,
    useServer, loading, inventoryProgress, syncing, flushSync, hydrateCollections, retrySync, resolveSyncConflict, queueManualSale,
  }), [
    data, setters, syncStatus, engine, useServer, loading, inventoryProgress, syncing, flushSync,
    hydrateCollections, retrySync, resolveSyncConflict, queueManualSale,
  ]);

  return <DataCtx.Provider value={value}>{children}</DataCtx.Provider>;
}
