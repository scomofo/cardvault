import { applyIdentification } from "./cardIdentification.js";

export function canIdentify(entry) {
  return entry?.source === "photo" && entry.stage !== "saved" && !entry.identityConfirmed && !!entry.frontImgId;
}

export function needsIdentification(entry) {
  return canIdentify(entry) && !entry.card.name.trim() && !entry.identification?.suggestion;
}

// Independent from the store's foreground lock so the camera stays available.
// Queue IDs, never image data. A reload preserves the photos without replaying
// a potentially billable request whose outcome is unknown.
export function createIdentificationQueue({ store, readImage, identify, now = Date.now,
  schedule = setTimeout, unschedule = clearTimeout, limit = 18 }) {
  const jobs = new Map(), listeners = new Set();
  const starts = [];
  let waiting = 0, cooldown = 0, paused = "", latest = null;
  let snapshot = { jobs: {}, pending: 0, waiting: false, paused, latest };
  function emit() {
    snapshot = {
      jobs: Object.fromEntries(Array.from(jobs, ([id, job]) => [id, job.running ? "reading" : "queued"])),
      pending: jobs.size, waiting: waiting > 0, paused, latest,
    };
    listeners.forEach((listener) => listener());
  }
  function current(job, beforeRead = false) {
    const { session, error, loading } = store.getSnapshot();
    if (error || loading || session?.id !== job.session || jobs.get(job.id) !== job) return false;
    const row = session.entries.find((entry) => entry.id === job.id);
    return canIdentify(row) && (!beforeRead || !job.automatic || needsIdentification(row)) && row.frontImgId === job.front && row.backImgId === job.back;
  }
  function cancel(id) {
    for (const [key, job] of jobs) {
      if (id != null && key !== id) continue;
      jobs.delete(key);
      job.controller.abort();
    }
    if (id == null) { paused = ""; latest = null; }
    pump();
  }
  // Reserve quota only for actual provider calls. A run of cached pairs or
  // locally matched cards must never hit the cloud request limit.
  async function beforeRequest(signal) {
    while (true) {
      if (signal.aborted || paused) throw new DOMException("Identification paused", "AbortError");
      const time = now();
      while (starts.length && time - starts[0] >= 60_000) starts.shift();
      const until = Math.max(cooldown, starts.length >= limit ? starts[0] + 60_000 : 0);
      if (until <= time) { starts.push(time); return; }
      waiting++;
      emit();
      try {
        await new Promise((resolve) => {
          const timer = schedule(done, until - time);
          function done() {
            unschedule(timer);
            signal.removeEventListener("abort", done);
            resolve();
          }
          signal.addEventListener("abort", done, { once: true });
        });
      } finally { waiting--; emit(); }
    }
  }
  async function read(job) {
    const started = now();
    let result, failure;
    try {
      const [front, back] = await Promise.all([readImage(job.front), job.back && readImage(job.back)]);
      if (!front || (job.back && !back)) throw new Error("Photo unavailable. Add it again or enter details manually.");
      if (!current(job, true)) return;
      result = await identify(front, back || null, { signal: job.controller.signal, provider: job.provider, setLock: job.setLock, beforeRequest });
      if (!result?.name) throw new Error("No match. Check the photos or enter the card manually.");
    } catch (error) {
      if (!current(job) || error.name === "AbortError") return;
      failure = error.message || "Could not identify the card. Enter details manually or try again.";
      if (error.status === 429) cooldown = now() + 60_000;
      if ([0, 401, 403, 503].includes(error.status)) {
        paused = failure;
        for (const [id, waiting] of jobs) if (!waiting.running) jobs.delete(id);
      }
    }
    if (!current(job)) return;
    // Record the read itself, including any provider wait, without the
    // queue backlog or the time taken to commit the session to disk.
    const elapsed = now() - started;
    const readStats = { requestedProvider: job.provider, durationMs: elapsed >= 0 ? elapsed : null };
    await store.mutate((session) => ({
      ...session, entries: session.entries.map((row) => {
        if (row.id !== job.id) return row;
        if (failure) return { ...row, identification: { ...readStats, status: "failed", reasons: [failure] } };
        const next = applyIdentification(row, result);
        return { ...next, identification: {
          ...next.identification, ...readStats, provider: result.local ? "local" : job.provider,
          locked: !!result.locked, checklist: result.checklist, reused: !!result.reused,
          ...(result.local && result.referenceDetails?.length ? {
            referenceDetails: result.referenceDetails, referenceDetailsTruncated: !!result.referenceDetailsTruncated,
          } : {}),
        } };
      }),
    }));
    if (current(job)) latest = job.id;
  }
  function pump() {
    let running = Array.from(jobs.values()).filter((job) => job.running).length;
    for (const job of jobs.values()) {
      if (running >= 2 || paused) break;
      if (job.running) continue;
      if (!current(job, true)) { jobs.delete(job.id); continue; }
      job.running = true;
      running++;
      read(job).catch(() => {
        // A failed durable write is reported by the store. Do not dispatch more.
        if (jobs.get(job.id) === job) cancel();
      }).finally(() => {
        if (jobs.get(job.id) !== job) return;
        jobs.delete(job.id);
        pump();
      });
    }
    emit();
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot, cancel,
    add(entries, provider, automatic = false) {
      if (automatic && paused) return;
      paused = "";
      const { session } = store.getSnapshot();
      for (const row of entries) {
        if (!canIdentify(row) || jobs.has(row.id)) continue;
        if (automatic && (!needsIdentification(row) || !row.backImgId)) continue;
        jobs.set(row.id, { id: row.id, session: session.id, setLock: row.setLock ?? null, provider, automatic, front: row.frontImgId,
          back: row.backImgId, controller: new AbortController(), running: false });
      }
      pump();
    },
  };
}
