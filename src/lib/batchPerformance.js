import { samePrintKey } from "./stackPlan.js";

// One current outcome per physical photo entry. Retries replace the prior
// outcome, and changing a photo invalidates it. No separate activity log.
export function batchPerformance(entries, jobs = {}, openAiPhotoCad = 0) {
  let photos = 0, pending = 0, completed = 0, failed = 0, local = 0, reused = 0;
  let reviewed = 0, correct = 0, elapsed = 0, timed = 0, openAiSkipped = 0;
  for (const entry of entries) {
    if (entry.source !== "photo" || !entry.frontImgId) continue;
    photos++;
    if (Object.hasOwn(jobs, entry.id)) { pending++; continue; }
    const result = entry.identification;
    if (!result || (result.status !== "failed" && !result.suggestion?.name)) continue;
    completed++;
    if (Number.isFinite(result.durationMs) && result.durationMs >= 0) {
      elapsed += result.durationMs;
      timed++;
    }
    if (result.status === "failed") { failed++; continue; }

    // A second consumer of a shared local read can carry both flags.
    if (result.provider === "local") local++;
    else if (result.reused) reused++;
    if (result.requestedProvider === "openai" && (result.provider === "local" || result.reused)) openAiSkipped++;

    if (!entry.identityConfirmed) continue;
    const expected = samePrintKey(result.suggestion);
    const actual = samePrintKey(entry.card);
    if (!expected || !actual) continue;
    reviewed++;
    if (actual === expected) correct++;
  }
  return {
    photos, pending, completed, failed, local, reused, noCall: local + reused,
    reviewed, correct, accuracy: reviewed ? 100 * correct / reviewed : null,
    timed, meanMs: timed ? elapsed / timed : null,
    openAiSkipped, savedCad: openAiSkipped * openAiPhotoCad,
  };
}
