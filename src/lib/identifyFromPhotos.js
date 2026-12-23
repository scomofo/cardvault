import { aiIdentifyCard } from "./ai.js";
import { matchPrintedCard, hasMatchCandidates, printedCodes, lockedClues, matchLockedCard, checkLockedSuggestion } from "./ocrMatch.js";
import { listChecklists, checklistMatches } from "./storage.js";
import { normalizeSetLock } from "./setLock.js";

async function readBack(back, options) {
  const { readCardText } = await import("./localOcr.js");
  return readCardText(back, options);
}

// Check each captured lock separately, outside the provider's shared photo
// cache. Lock settings, OCR and reference data never enter the cloud request.
export async function identifyLockedPhotos(front, back, options, catalog = [], {
  read = readBack, lookup = checklistMatches, identify = aiIdentifyCard,
} = {}) {
  const { signal, provider, beforeRequest } = options;
  const lock = normalizeSetLock(options.setLock);
  if (!lock) throw new Error("Invalid set lock. Review the set and year.");
  signal?.throwIfAborted();
  let code;
  if (back) {
    const number = lock.region ? await read(back, { signal, region: lock.region }) : "";
    const text = await read(back, { signal });
    const clues = lockedClues(text, number, lock);
    code = clues.code;
    signal?.throwIfAborted();
    if (code) {
      const refs = await lookup(code);
      signal?.throwIfAborted();
      const match = matchLockedCard(clues, refs.length ? [...catalog, ...refs] : catalog, lock);
      if (match) return match;
    }
  }
  if (provider === "local") throw new Error("No verified match for the locked set. Review the photos and checklist.");
  const result = await identify(front, back, { signal, provider, beforeRequest });
  return checkLockedSuggestion(result, lock, code);
}

// Keep the reference collection and raw OCR text on this device.
// Only the selected cloud mode may proceed to a paid request on a miss.
export function identifyFromPhotos(front, back, options, catalog) {
  if (options?.setLock) return identifyLockedPhotos(front, back, options, catalog);
  return aiIdentifyCard(front, back, {
    ...options,
    checkLocal: async (signal) => {
      if (!back) return null;
      try {
        const lists = await listChecklists();
        if (!lists.length && !hasMatchCandidates(catalog)) return null;
        if (signal?.aborted) return null;
        const text = await readBack(back, { signal });
        const [code] = printedCodes(text);
        if (!code || signal?.aborted) return null;
        const refs = lists.length ? await checklistMatches(code) : [];
        const match = matchPrintedCard(text, refs.length ? [...catalog, ...refs] : catalog);
        if (!match || !refs.length) return match;
        const source = refs.find((card) => matchPrintedCard(text, [card]))?.checklist;
        return source ? { ...match, checklist: source, evidence: "The back matches the checklist name, set, year and printed number #" + match.number + "." } : match;
      } catch (error) {
        if (signal?.aborted || options.provider === "local") throw error;
        return null;
      }
    },
  });
}
