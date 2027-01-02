import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useData } from "../lib/DataContext";
import { useToast } from "../components/Toast";
import { useFeeModels } from "./useFeeModels";
import { batchDraftStore as store } from "../lib/batchDraftPersistence";
import { newDraftEntry, inventoryBlockedReason, applyDraftIdentification, draftReadiness } from "../lib/batchDraft";
import { groupPayload, photoPairs, shareIntake, resumeIntake, uploadIntakePhotos, switchBatch } from "../lib/batchIntake";
import { saveDraftSelection } from "../lib/batchDraftSave";
import { loadImage, saveImage } from "../lib/storage";
import { prepareImageForAi } from "../lib/imageForAi";
import { identifyFromPhotos } from "../lib/identifyFromPhotos";
import { aiVisualSearch, researchCard } from "../lib/ai";
import { buildStackPlan, confirmBaseRows, holdGroup, releaseGroup } from "../lib/stackPlan";
import { runPriceChecks } from "../lib/priceChecks";
import { useAutoIdentify } from "./useAutoIdentify";
import { createIdentificationQueue, needsIdentification } from "../lib/identificationQueue";
import { editIdentityField, replaceEntryPhoto } from "../lib/cardIdentification";
import { imagesAPI, batchIntakeAPI, listingsAPI } from "../lib/api";
import { appendCapture, configureStorageSequence, applyBatchDefaults } from "../lib/storageSequence";
import { readSetLock } from "../lib/setLock";
import { computeDHash } from "../lib/phash";
import { mapPool } from "../lib/pool";

// AI identify calls are network-bound (vision + web search per card); a small
// pool keeps a batch moving without hammering the proxy rate limit.
const IDENTIFY_CONCURRENCY = 3;
const transfer = { store, images: imagesAPI, api: batchIntakeAPI, load: loadImage, save: saveImage };

const fileData = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader(); reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error(`Could not read ${file.name}`)); reader.readAsDataURL(file);
});
const mergeRecord = (records, record) => [record, ...records.filter((item) => item.id !== record.id)];

export function useBatchDraft(onCardsSaved) {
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
        ...(updates.disposition && updates.disposition !== "lot" ? { groupHold: null } : {}),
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

  function requireConnected() {
    if (!current.current.data.useServer) throw new Error("Reconnect to the collection server first.");
    if (queue.getSnapshot().pending) throw new Error("Wait for identification to finish or stop it first.");
  }

  async function startSave() {
    const session = store.getSnapshot().session;
    if (!session.sharedVersion) return session;
    // Claim the server revision first. A stale device cannot issue card writes.
    requireConnected();
    return shareIntake(transfer);
  }

  async function finishSave() {
    if (!store.getSnapshot().session.sharedVersion) return;
    try { await shareIntake(transfer); }
    catch (error) { current.current.toast.error("Cards saved. The shared batch needs an update. " + error.message); }
  }

  async function persistDraft(payload, entry) {
    const { data: latest } = current.current;
    const { session } = store.getSnapshot();
    if (latest.loading) throw new Error("Inventory is still loading");
    if (latest.useServer) {
      await uploadIntakePhotos([entry], transfer, session.sharedPhotos);
      payload.sharedVersion = session.sharedVersion;
      const result = payload.draft ? await listingsAPI.createDraft(payload) : await batchIntakeAPI.keep(payload);
      const patch = { catalog: [result.item] };
      if (result.listing) patch.listings = [result.listing];
      latest.hydrateCollections(patch, { merge: true });
      return result;
    }
    if (session.sharedVersion) throw new Error("Reconnect to check the shared batch before saving.");
    for (const id of [entry.frontImgId, entry.backImgId]) {
      if (id && !await loadImage(id)) throw new Error("A photo is not available offline. Reconnect before saving.");
    }
    const existing = latest.catalog.find((card) => card.id === entry.itemId);
    const prior = latest.listings.find((listing) => listing.id === entry.listingId);
    if (existing?.status === "sold" || existing?.status === "listed" || existing?.listingStatus === "group_draft") throw new Error("Card is sold, listed or reserved. Review the collection.");
    if (entry.source === "inventory" && !existing) throw new Error("The selected card no longer exists");
    if (prior && (!payload.draft || prior.status !== "draft" || prior.externalListingId || prior.exportBatchId !== payload.batchId || prior.cardId !== entry.itemId)) throw new Error("This listing changed. Review it in Sales.");
    if (latest.listings.some((listing) => listing.cardId === entry.itemId && listing.id !== entry.listingId && listing.status !== "ended")) throw new Error("Card already has a draft or listing");
    const item = existing || { ...payload.item, createdAt: entry.createdAt };
    const listing = prior || (payload.draft && { ...payload.draft, createdAt: new Date().toISOString() });
    if (!existing) latest.setCatalog((previous) => mergeRecord(previous, item));
    if (listing && !prior) latest.setListings((previous) => mergeRecord(previous, listing));
    if ((await latest.flushSync()).storageError) throw new Error("Local storage is full. Free space and retry with this batch.");
    return { item, listing };
  }

  return {
    ...snapshot, data, auto, recognition, stopIdentifying, feeRate, patch, identifyProgress, plan, checkingPrice,
    share: () => report(store.run("Sharing this batch and its photos", async () => {
      requireConnected();
      const saved = await shareIntake(transfer);
      current.current.toast.success("Shared batch saved · revision " + saved.sharedVersion);
      return saved;
    })),
    resume: (id) => report(store.run("Restoring shared photos and review details", async () => {
      requireConnected();
      return resumeIntake(id, transfer);
    })),
    switchLocal: (index) => {
      queue.cancel();
      return edit((session) => {
        const next = index < 0 ? { version: 1, id: crypto.randomUUID(), defaults: session.defaults,
          presets: session.presets, entries: [], storageSequence: session.storageSequence, sortRules: session.sortRules } : session.parked[index];
        return { ...switchBatch(session, next, index), sharedRevision: null };
      });
    },
    disposition: (value) => edit((session) => ({ ...session, entries: session.entries.map((row) =>
      row.selected && !row.groupHold && row.source === "photo" && row.stage !== "saved" ? { ...row, disposition: value } : row) })),
    holdSelected: (kind) => edit((session) => {
      const entries = session.entries.filter((row) => row.selected && row.stage !== "saved" && !row.groupHold && !["keep", "lot"].includes(row.disposition));
      if (entries.length < 2) throw new Error("Select at least two ungrouped selling cards.");
      return holdGroup(session, { kind, title: kind === "quantity" ? entries[0].card.name : entries.length + " card lot",
        members: entries.map((entry) => entry.id) }, crypto.randomUUID());
    }),
    editGroup: (id, key, content) => edit((session) => ({ ...session, groupFields: {
      ...session.groupFields, [id]: { ...session.groupFields?.[id], [key]: content },
    } })),
    saveGroup: (group, details) => report(store.run("Saving the group and reserving its copies", async () => {
      requireConnected();
      const session = await startSave();
      const body = groupPayload(session, group, details);
      const members = session.entries.filter((entry) => entry.groupHold?.id === group.id);
      await uploadIntakePhotos(members, transfer, session.sharedPhotos);
      const saved = await batchIntakeAPI.saveGroup(body);
      current.current.data.hydrateCollections({ catalog: saved.items }, { merge: true });
      await store.mutate((value) => ({ ...value, entries: value.entries.map((row) => row.groupHold?.id === group.id
        ? { ...row, selected: false, stage: "saved", error: null, savedGroup: saved.id } : row) }));
      onCardsSaved?.(session.id, members);
      await finishSave();
      current.current.toast.success("Group saved. Export it from Group drafts below.");
      return saved;
    })),
    sellDraft: (id, body) => report(store.run("Recording group payment", async () => {
      requireConnected();
      const receipt = await batchIntakeAPI.sellGroup(id, body);
      current.current.data.hydrateCollections({ catalog: receipt.items, sales: receipt.sales, orders: [receipt.order] }, { merge: true });
      current.current.toast.success("Payment recorded. Open the paid order in Sales to ship these copies.");
      return receipt;
    })),
    releaseDraft: (id, count) => report(store.run("Releasing reserved copies", async () => {
      requireConnected();
      const result = await batchIntakeAPI.releaseGroup(id, count);
      current.current.data.hydrateCollections({ catalog: result.items }, { merge: true });
      current.current.toast.success("Copies returned to available inventory.");
      return result;
    })),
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
      for (const { front, back } of photoPairs(files, paired)) {
        await addCapture({ setLock, front: await fileData(front), back: back ? await fileData(back) : null }, intake);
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
      entries: session.entries.map((row) => {
        if (row.id !== entry.id) return row;
        const next = editIdentityField(row, field, value);
        if (next === row || !["grade", "gradingCompany", "serialNumber", "certNumber"].includes(field)) return next;
        return { ...next, identityConfirmed: false };
      }),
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
    saveSelected: () => report(store.run("Saving reviewed cards", async () => {
      const session = await startSave();
      let kept = 0;
      const summary = await saveDraftSelection({
        entries: session.entries, batchId: session.id, feeRate: current.current.feeRate,
        persist: persistDraft,
        onSaved: async (entry, result) => {
          await store.mutate((value) => ({ ...value, entries: value.entries.map((row) => row.id === entry.id ? {
            ...row, stage: "saved", selected: false, error: null, savedListing: result.listing,
          } : row) }));
          onCardsSaved?.(session.id, [entry]);
          if (!result.listing) kept++;
        },
        onError: (entry, error) => store.mutate((value) => ({ ...value, entries: value.entries.map((row) => row.id === entry.id ? { ...row, error: error.message } : row) })),
      });
      await finishSave();
      current.current.toast.info(`${kept} added to collection, ${summary.savedIds.length - kept} drafts saved · ${summary.failedIds.length} failed · ${summary.skippedIds.length} still need review. Nothing was published.`);
      return summary;
    })),
    readiness: (entry) => plan?.byId.get(entry.id)?.status || draftReadiness(entry, feeRate),
  };
}
