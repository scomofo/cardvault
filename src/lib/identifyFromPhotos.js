import { aiIdentifyCard } from "./ai.js";
import { matchPrintedCard, hasMatchCandidates, printedCodes } from "./ocrMatch.js";
import { listChecklists, checklistMatches } from "./storage.js";

// Keep the reference collection and raw OCR text on this device.
// Only the selected cloud mode may proceed to a paid request on a miss.
export function identifyFromPhotos(front, back, options, catalog) {
  return aiIdentifyCard(front, back, {
    ...options,
    checkLocal: async (signal) => {
      if (!back) return null;
      try {
        const lists = await listChecklists();
        if (!lists.length && !hasMatchCandidates(catalog)) return null;
        const { readCardText } = await import("./localOcr.js");
        if (signal?.aborted) return null;
        const text = await readCardText(back, { signal });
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
