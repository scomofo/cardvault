import { readPhotoMatch, savePhotoMatch } from "./storage.js";
import { prepareImageForAi } from "./imageForAi.js";

// The back usually has smaller print. Leave the saved listing photos intact.
export async function preparePair(front, back, resize = prepareImageForAi) {
  return Promise.all([
    resize(front, { maxEdge: 640, quality: 0.88 }),
    back ? resize(back, { maxEdge: 960, quality: 0.9 }) : null,
  ]);
}

export async function photoKey(front, back, provider) {
  if (!globalThis.crypto?.subtle) return null;
  const bytes = new TextEncoder().encode(front + "\n" + (back || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return "id-v1:" + provider + ":" + Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}

const aborted = () => new DOMException("Identification cancelled", "AbortError");

// Share identical work across single scans and batch entries. Each caller can
// cancel independently, including during a cache read or a resize.
export function createIdentifier({ read = readPhotoMatch, save = savePhotoMatch, prepare = preparePair, keyFor = photoKey } = {}) {
  const active = new Map();
  return async (front, back, { signal, provider, checkLocal }, request) => {
    if (signal?.aborted) throw aborted();
    const key = await keyFor(front, back, provider).catch(() => null);
    if (signal?.aborted) throw aborted();
    const id = key || Symbol();
    let job = active.get(id);
    const shared = Boolean(job);
    if (!job) {
      const controller = new AbortController();
      job = { controller, users: 0 };
      active.set(id, job);
      job.result = (async () => {
        const cached = key && await read(key).catch(() => null);
        if (cached?.name) return { ...cached, reused: true };
        if (controller.signal.aborted) throw aborted();
        const local = checkLocal && await checkLocal(controller.signal);
        if (controller.signal.aborted) throw aborted();
        if (local) return local;
        const [a, b] = await prepare(front, back);
        if (controller.signal.aborted) throw aborted();
        const result = await request(a, b, controller.signal);
        if (key && result?.name && !controller.signal.aborted) await save(key, result).catch(() => {});
        return result;
      })().finally(() => { if (active.get(id) === job) active.delete(id); });
    }
    job.users++;
    let released = false;
    function release() {
      if (released) return;
      released = true;
      if (--job.users === 0 && active.get(id) === job) {
        active.delete(id);
        job.controller.abort();
      }
    }
    let cancel;
    const cancelled = new Promise((_, reject) => {
      cancel = () => { release(); reject(aborted()); };
      signal?.addEventListener("abort", cancel, { once: true });
    });
    try {
      const value = await Promise.race([job.result, cancelled]);
      return shared ? { ...value, reused: true } : value;
    } finally {
      signal?.removeEventListener("abort", cancel);
      release();
    }
  };
}

const identify = createIdentifier();
export function identifyOnce(front, back, options, request) {
  return typeof document === "undefined" ? request(front, back, options.signal) : identify(front, back, options, request);
}
