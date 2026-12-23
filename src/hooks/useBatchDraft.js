import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useData } from "../lib/DataContext";
import { useToast } from "../components/Toast";
import { useFeeModels } from "./useFeeModels";
import { batchDraftStore as store } from "../lib/batchDraftPersistence";
import { newDraftEntry, inventoryBlockedReason, applyDraftIdentification, draftReadiness } from "../lib/batchDraft";
import { saveDraftSelection } from "../lib/batchDraftSave";
import { loadImage, saveImage, loadData, saveData } from "../lib/storage";
import { prepareImageForAi } from "../lib/imageForAi";
import { identifyFromPhotos } from "../lib/identifyFromPhotos";
import { aiVisualSearch, researchCard } from "../lib/ai";
import { buildStackPlan, confirmBaseRows, holdGroup, releaseGroup } from "../lib/stackPlan";
import { runPriceChecks } from "../lib/priceChecks";
import { useAutoIdentify } from "./useAutoIdentify";
import { createIdentificationQueue, needsIdentification } from "../lib/identificationQueue";
import { editIdentityField, replaceEntryPhoto } from "../lib/cardIdentification";
import { imagesAPI, itemsAPI, listingsAPI } from "../lib/api";
import { appendCapture, configureStorageSequence, applyBatchDefaults } from "../lib/storageSequence";
import { readSetLock } from "../lib/setLock";
import { computeDHash } from "../lib/phash";
import { mapPool } from "../lib/pool";

// AI identify calls are network-bound (vision + web search per card); a small
// pool keeps a batch moving without hammering the proxy rate limit.
const IDENTIFY_CONCURRENCY = 3;

const fileData = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader(); reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error(`Could not read ${file.name}`)); reader.readAsDataURL(file);
});
const mergeRecord = (records, record) => [record, ...records.filter((item) => item.id !== record.id)];

export function useBatchDraft() {
  const data = useData(), toast = useToast();
  const { getFeeRate } = useFeeModels(data.useServer);
  const auto = useAutoIdentify();
  const current = useRef(null);
  const [queue] = useState(() => createIdentificationQueue({ store, readImage: loadImage,
    identify(front, back, options) {
      const reviewed = store.getSnapshot().session.entries.filter((row) => row.identityConfirmed).map((row) => row.card);
      return identifyFromPhotos(front, back, options, [...current.current.data.catalog, ...reviewed]);
    },
  }));
  const recognition = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  current.current = { data, toast, feeRate: getFeeRate("ebay"), auto };
  const active = useRef(false);
  const runId = useRef(0);
  const stopIdentifying = useCallback(() => { runId.current++; queue.cancel(); }, [queue]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stopIdentifying(); };
  }, [stopIdentifying, auto.enabled, auto.available, auto.provider]);
  function autoQueue(entry) {
    const latest = current.current.auto;
    if (active.current && auto.enabled && latest.enabled && auto.provider === latest.provider) {
      queue.add([entry], auto.provider, true);
    }
  }
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const checking = useRef(null);
  const [checkingPrice, setCheckingPrice] = useState(null);
  useEffect(() => () => checking.current?.abort(), []);
  const feeRate = getFeeRate("ebay");
  const plan = useMemo(() => snapshot.session && buildStackPlan(snapshot.session, {
    catalog: data.catalog, sales: data.sales, orders: data.orders, feeRate, jobs: recognition.jobs,
  }), [snapshot.session, data.catalog, data.sales, data.orders, feeRate, recognition.jobs]);
  const planFor = (session) => buildStackPlan(session, { ...current.current.data,
    feeRate: current.current.feeRate, jobs: queue.getSnapshot().jobs });
  const [identifyProgress, setIdentifyProgress] = useState(null);
  useEffect(() => { store.init().catch(() => {}); }, []);
  const report = (promise) => promise.catch((error) => { current.current.toast.error(error.message); return false; });
  const edit = (transform) => store.getSnapshot().busy ? Promise.resolve(false) : report(store.mutate(transform));
  const patch = (id, updates) => {
    if (updates.identityConfirmed) queue.cancel(id);
    return edit((session) => ({ ...session, entries: session.entries.map((entry) => {
      if (entry.id !== id || entry.stage === "saved") return entry;
      return { ...entry, ...updates, error: null,
        ...(updates.disposition === "sell" ? { groupHold: null } : {}),
        ...(Object.hasOwn(updates, "storageLocation") ? { storageLocationEdited: true } : {}),
        ...(Object.hasOwn(updates, "price") ? { estimatedPrice: null, priceEdited: true } : {}) };
    }) }));
  };

  async function addCapture({ front, back, allowAuto = true, setLock = readSetLock() }, intake = runId.current) {
    const entry = newDraftEntry({ id: crypto.randomUUID(), defaults: store.getSnapshot().session.defaults });
    if (!front) throw new Error("Add a front photo");
    entry.setLock = setLock;
    for (const [side, image] of [["front", front], ["back", back]]) {
      if (!image) continue;
      const id = `img_${entry.itemId}_${side}`;
      const prepared = await prepareImageForAi(image);
      await saveImage(id, prepared);
      if (side === "front") entry.card.frontImgPhash = await computeDHash(prepared);
      entry[`${side}ImgId`] = id;
    }
    entry.selected = true;
    const saved = await store.mutate((session) => appendCapture(session, entry, current.current.data.catalog));
    if (back && allowAuto && intake === runId.current) autoQueue(saved.entries.at(-1));
    return true;
  }

  async function persistDraft(payload, entry) {
    const { data: latest } = current.current;
    if (latest.loading) throw new Error("Inventory is still loading");
    let serverItem = null;
    if (latest.useServer) {
      try { serverItem = await itemsAPI.get(entry.itemId); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    // Local and server image storage are distinct; mirror real photos before DB writes.
    for (const id of [entry.frontImgId, entry.backImgId]) {
      const image = await loadImage(id);
      if (latest.useServer && image && !serverItem && entry.source === "photo") await imagesAPI.upload(id, image);
      if (!latest.useServer && !image) throw new Error("A photo is not available offline. Reconnect before saving.");
    }
    let result;
    if (latest.useServer) result = await listingsAPI.createDraft(payload);
    else {
      const catalog = loadData("catalog", latest.catalog), listings = loadData("listings", latest.listings);
      const existing = catalog.find((card) => card.id === entry.itemId);
      const prior = listings.find((listing) => listing.id === entry.listingId);
      if (existing?.status === "sold" || existing?.status === "listed") throw new Error("Card is sold or listed. Review the collection.");
      if (entry.source === "inventory" && !existing) throw new Error("The selected card no longer exists");
      if (prior && (prior.status !== "draft" || prior.externalListingId || prior.exportBatchId !== payload.batchId || prior.cardId !== entry.itemId)) throw new Error("This listing changed; review it in Sales");
      if (listings.some((listing) => listing.cardId === entry.itemId && listing.id !== entry.listingId && listing.status !== "ended")) throw new Error("Card already has a draft or listing");
      result = { item: existing || { ...payload.item, createdAt: entry.createdAt }, listing: prior || { ...payload.draft, createdAt: new Date().toISOString() } };
    }
    // Do not clear the queued entry until BOTH local records and the session checkpoint succeed.
    if (!saveData("catalog", mergeRecord(loadData("catalog", latest.catalog), result.item)) ||
        !saveData("listings", mergeRecord(loadData("listings", latest.listings), result.listing))) {
      throw new Error("Local storage is full. The queued card and stable draft ID have been retained.");
    }
    if (latest.useServer) latest.hydrateCollections({ catalog: [result.item], listings: [result.listing] }, { merge: true });
    else {
      latest.setCatalog((previous) => mergeRecord(previous, result.item));
      latest.setListings((previous) => mergeRecord(previous, result.listing));
    }
    return result;
  }

  return {
    ...snapshot, data, auto, recognition, stopIdentifying, feeRate, patch, identifyProgress, plan, checkingPrice,
    changeRules: (updates) => edit((session) => ({ ...session, sortRules: { ...session.sortRules, ...updates } })),
    hold: (group) => edit((session) => {
      const found = planFor(session).groups.find((option) => option.kind === group.kind &&
        option.title === group.title && JSON.stringify(option.members) === JSON.stringify(group.members));
      if (!found) throw new Error("The group changed. Review the cards again.");
      return holdGroup(session, found, crypto.randomUUID());
    }),
    release: (id) => edit((session) => releaseGroup(session, id)),
    confirmBases: (checks) => edit((session) => {
      const live = planFor(session);
      const ids = live.rows.filter((info) => info.allowQuick && checks.get(info.entry.id) === info.proof)
        .map((info) => info.entry.id);
      return confirmBaseRows(session, ids, live);
    }),
    stopResearch: () => checking.current?.abort(),
    checkPrices: (approved) => report(store.run("Checking completed sales", async () => {
      if (!active.current || !current.current.auto.openaiAvailable || queue.getSnapshot().pending) return false;
      const controller = new AbortController();
      checking.current = controller;
      try {
        const { searches } = planFor(store.getSnapshot().session);
        const done = await runPriceChecks({ store, approved, searches, request: researchCard, signal: controller.signal,
          progress: (number, total) => setCheckingPrice({ number, total }) });
        if (active.current) current.current.toast.info(done + " price checks complete. Review the sources before setting prices.");
      } finally {
        checking.current = null;
        setCheckingPrice(null);
      }
    })),
    reload: () => { queue.cancel(); return report(store.reload()); },
    capture: (images) => report(store.run("Saving photos", () => addCapture(images))),
    importPhotos: (files, paired) => report(store.run("Importing photos", async () => {
      const intake = runId.current, setLock = readSetLock();
      if (paired && files.length % 2) throw new Error("Front/back pairs require an even number of photos in front, back order");
      if (files.some((file) => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024)) throw new Error("Use JPEG, PNG or WebP photos up to 8 MB each");
      for (let index = 0; index < files.length; index += paired ? 2 : 1) {
        await addCapture({ setLock, front: await fileData(files[index]), back: paired ? await fileData(files[index + 1]) : null }, intake);
      }
      current.current.toast.success("Photos saved in your selling batch");
    })),
    addManual: () => edit((session) => ({ ...session, entries: [...session.entries, { ...newDraftEntry({ id: crypto.randomUUID(), defaults: session.defaults }), selected: true }] })),
    addInventory: (ids) => edit((session) => {
      const entries = [...session.entries];
      for (const id of ids) {
        const card = current.current.data.catalog.find((item) => item.id === id);
        if (!card || inventoryBlockedReason(card, current.current.data.listings, entries)) continue;
        entries.push({ ...newDraftEntry({ id: crypto.randomUUID(), card, source: "inventory", defaults: session.defaults }), selected: true });
      }
      return { ...session, entries };
    }),
    updateCard: (entry, field, value) => edit((session) => ({ ...session,
      entries: session.entries.map((row) => row.id === entry.id ? editIdentityField(row, field, value) : row),
    })),
    replacePhoto: (entry, side, image) => report(store.run("Saving photo", async () => {
      if (entry.source === "inventory") throw new Error("Edit inventory photos in Collection, then select the card again");
      const imageId = `img_${entry.itemId}_${side}_${crypto.randomUUID().slice(0, 8)}`;
      if (typeof image !== "string") {
        if (!["image/jpeg", "image/png", "image/webp"].includes(image.type) || image.size > 8 * 1024 * 1024) throw new Error("Use a JPEG, PNG or WebP photo up to 8 MB");
        image = await fileData(image);
      }
      const prepared = await prepareImageForAi(image);
      await saveImage(imageId, prepared);
      const hash = side === "front" ? await computeDHash(prepared) : null;
      queue.cancel(entry.id);
      const updated = await store.mutate((session) => ({ ...session, entries: session.entries.map((row) => {
        if (row.id !== entry.id || row.stage === "saved") return row;
        const next = replaceEntryPhoto(row, side, imageId);
        if (side === "front") next.card.frontImgPhash = hash;
        return { ...next, setLock: Object.hasOwn(row, "setLock") ? row.setLock : readSetLock() };
      }) }));
      const changed = updated.entries.find((row) => row.id === entry.id);
      if (changed) autoQueue(changed);
    })),
    retryWithCurrentSet: (id) => {
      if (!auto.available || store.getSnapshot().busy || queue.getSnapshot().jobs[id]) return;
      const lock = readSetLock(), provider = auto.provider;
      return report(store.mutate((session) => ({ ...session, entries: session.entries.map((entry) =>
        entry.id === id && entry.stage !== "saved" && entry.identification?.status === "failed"
          ? { ...entry, setLock: lock } : entry) })).then((session) => {
        const entry = session.entries.find((row) => row.id === id);
        if (active.current && current.current.auto.provider === provider && entry) queue.add([entry], provider);
      }));
    },
    identifyOnly: (id) => {
      if (!auto.available || store.getSnapshot().busy) return;
      const work = store.getSnapshot().session.entries.filter((row) =>
        (auto.provider !== "local" || row.backImgId) && (id ? row.id === id : row.selected && needsIdentification(row)));
      queue.add(work, auto.provider);
    },
    identify: (id) => report(store.run("Identifying selected photos", async () => {
      if (!id || !auto.anthropicAvailable || queue.getSnapshot().pending) return;
      const work = store.getSnapshot().session.entries.filter((entry) => entry.stage !== "saved" && entry.source === "photo" &&
        entry.frontImgId && entry.id === id && (!entry.setLock || entry.identityConfirmed));
      setIdentifyProgress({ done: 0, total: work.length });
      try {
        const outcomes = await mapPool(work, IDENTIFY_CONCURRENCY, async (entry) => {
          try {
            const [front, back] = await Promise.all([loadImage(entry.frontImgId), loadImage(entry.backImgId)]);
            if (!front || (entry.backImgId && !back)) throw new Error("Photo unavailable. Add it again.");
            return await aiVisualSearch(front, back);
          } finally {
            setIdentifyProgress((prev) => (prev ? { ...prev, done: prev.done + 1 } : prev));
          }
        });
        if (store.getSnapshot().error) {
          const failure = outcomes.find((outcome) => !outcome.ok);
          throw failure ? failure.error : new Error(store.getSnapshot().error);
        }
        // Commit the results of this manual pricing run in a single batch revision.
        const outcomeById = new Map(work.map((entry, index) => [entry.id, outcomes[index]]));
        await store.mutate((session) => ({ ...session, entries: session.entries.map((row) => {
          const outcome = outcomeById.get(row.id);
          if (!outcome || row.stage === "saved") return row;
          if (!outcome.ok) return { ...row, error: outcome.error?.message || "Identification failed. Retry or enter its details." };
          return applyDraftIdentification(row, outcome.value);
        }) }));
      } finally {
        setIdentifyProgress(null);
      }
    })),
    changeDefaults: (updates) => edit((session) => ({ ...session, defaults: { ...session.defaults, ...updates } })),
    changeStorageSequence: (updates) => edit((session) => configureStorageSequence(session, updates)),
    applyDefaults: () => edit(applyBatchDefaults),
    savePreset: (name) => edit((session) => {
      if (!name.trim()) throw new Error("Name the selling preset");
      return { ...session, presets: [...session.presets.filter((preset) => preset.name !== name.trim()), { name: name.trim().slice(0, 80), defaults: { ...session.defaults } }] };
    }),
    inspectSelected: (condition) => edit((session) => ({ ...session, entries: session.entries.map((entry) => entry.selected && entry.stage !== "saved" && entry.source === "photo" ? { ...editIdentityField(entry, "condition", condition), conditionConfirmed: Boolean(condition) } : entry) })),
    selectOnly: (ids) => edit((session) => ({ ...session, entries: session.entries.map((entry) =>
      entry.stage === "saved" ? entry : { ...entry, selected: ids.has(entry.id) }) })),
    selectAll: (selected) => edit((session) => ({ ...session, entries: session.entries.map((entry) => entry.stage === "saved" ? entry : { ...entry, selected }) })),
    remove: (id) => {
      queue.cancel(id);
      return edit((session) => ({ ...session, entries: session.entries.filter((entry) => entry.id !== id) }));
    },
    clearFinished: () => edit((session) => ({ ...session, entries: session.entries.filter((entry) => entry.stage !== "saved") })),
    saveSelected: () => report(store.run("Saving reviewed drafts", async () => {
      const session = store.getSnapshot().session;
      const summary = await saveDraftSelection({
        entries: session.entries, batchId: session.id, feeRate: current.current.feeRate,
        persist: persistDraft,
        onSaved: (entry, result) => store.mutate((value) => ({ ...value, entries: value.entries.map((row) => row.id === entry.id ? {
          ...row, stage: "saved", selected: false, error: null, savedListing: result.listing,
        } : row) })),
        onError: (entry, error) => store.mutate((value) => ({ ...value, entries: value.entries.map((row) => row.id === entry.id ? { ...row, error: error.message } : row) })),
      });
      current.current.toast.info(`${summary.savedIds.length} drafts saved; ${summary.failedIds.length} failed; ${summary.skippedIds.length} still need review. Nothing was published.`);
      return summary;
    })),
    readiness: (entry) => plan?.byId.get(entry.id)?.status || draftReadiness(entry, feeRate),
  };
}
