import { createChangeJournal } from "./changeJournal.js";

async function write(api, { id, before, local, offline }) {
  if (local) {
    if (offline && api.prepareCreate) await api.prepareCreate(local, before);
    return before ? api.update(id, local) : api.create(local);
  }
  try {
    return await api.delete(id);
  } catch (error) {
    // A confirmed missing record already matches a requested deletion.
    if (error?.status !== 404) throw error;
  }
}

export function createSyncEngine({ onSyncStateChange, ...options } = {}) {
  const journal = createChangeJournal(options);
  const timers = new Map();
  const active = new Map();
  const queued = new Map();

  function start(key, task) {
    if (active.has(key)) {
      queued.set(key, task);
      return active.get(key);
    }
    if (!active.size) onSyncStateChange?.(true);
    const promise = (async () => {
      do {
        queued.delete(key);
        await task();
        task = queued.get(key);
      } while (task);
    })().finally(() => {
      active.delete(key);
      if (!active.size) onSyncStateChange?.(false);
    });
    active.set(key, promise);
    return promise;
  }

  function schedule(key, task, delay) {
    clearTimeout(timers.get(key)?.timer);
    const run = () => {
      timers.delete(key);
      return start(key, task);
    };
    timers.set(key, { timer: setTimeout(run, delay), run });
  }

  function sync(key, api, replay = false) {
    return async () => {
      const batch = journal.begin(key, replay);
      const results = await Promise.allSettled(batch.map((entry) => write(api, entry)));
      journal.finish(key, batch, results);
    };
  }

  function scheduleCollectionSync(key, api, current, delay = 500) {
    // Save the intent before the debounce starts, including in local mode.
    journal.stage(key, current, !api);
    if (api) schedule(key, sync(key, api), delay);
  }

  function scheduleValueSync(key, syncer, value, delay = 500) {
    schedule(key, async () => {
      try { await syncer(value); }
      catch (error) { console.warn(`Sync error (${key}):`, error); }
    }, delay);
  }

  async function flushSync() {
    while (timers.size || active.size) {
      for (const { timer, run } of [...timers.values()]) {
        clearTimeout(timer);
        run();
      }
      await Promise.allSettled([...active.values()]);
    }
    return journal.status();
  }

  async function replay(apis, cancelled = () => false) {
    // The caller orders collections so parents (cards, listings, sales) exist
    // before their dependent records (listings, sales, orders) are submitted.
    const pending = new Set(journal.pendingKeys());
    for (const [key, api] of Object.entries(apis)) {
      if (cancelled()) break;
      if (pending.has(key)) await start(key, sync(key, api, true));
    }
    return journal.status();
  }

  function clearTimers() {
    for (const { timer } of timers.values()) clearTimeout(timer);
    timers.clear();
    queued.clear();
  }

  function setSnapshot(snapshot) {
    for (const [key, rows] of Object.entries(snapshot)) journal.hydrate(key, rows);
  }

  return {
    clearTimers, flushSync, replay, scheduleCollectionSync, scheduleValueSync, setSnapshot, restoreCache: journal.restoreCache,
    pending: journal.pending, pendingRows: journal.pendingRows, hydrate: journal.hydrate, rows: journal.rows, status: journal.status, acceptServer: journal.acceptServer,
  };
}

export function createCollectionSetter({
  key,
  persist,
  scheduleSync,
  setState,
  useServerRef,
}) {
  return (updater) => {
    setState((previous) => {
      const next =
        typeof updater === "function" ? updater(previous) : updater;
      persist(next);
      if (useServerRef.current) {
        scheduleSync(key, next);
      }
      return next;
    });
  };
}
