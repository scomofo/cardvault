import { researchKey } from "./stackPlan.js";

const fields = ["name", "year", "set", "number", "parallel", "rarity", "type", "sport", "manufacturer", "team", "condition", "grade", "gradingCompany"];

// Strip photo IDs, notes, storage locations, acquisition costs and other private
// inventory fields before the request even reaches the CardVault server.
export function researchFields(card) {
  return Object.fromEntries(fields
    .filter((key) => ["string", "number"].includes(typeof card[key]) && String(card[key]).trim())
    .map((key) => [key, String(card[key]).trim()]));
}

export function approvalKey(searches) {
  return JSON.stringify(searches.map(({ ids, key }) => [key, ids]));
}

// Only the exact list the seller saw may be submitted. No automatic retries
// after an ambiguous timeout. Save each response before spending another call.
export async function runPriceChecks({ store, searches, approved, request, signal, progress }) {
  if (!searches.length || searches.length > 10 || approvalKey(searches) !== approved) {
    throw new Error("The selection changed. Preview the searches again.");
  }
  let done = 0;
  for (const { ids, key, card } of searches) {
    if (signal.aborted) return done;
    const targeted = new Set(ids);
    const matches = (row) => targeted.has(row.id) && row.stage !== "saved" && row.disposition !== "lot" &&
      row.selected && key && researchKey(row) === key && row.research?.key !== key;
    const snapshot = store.getSnapshot();
    if (snapshot.error || !snapshot.session.entries.some(matches)) break;
    progress(done + 1, searches.length);
    let result;
    try {
      const data = await request(researchFields(card), signal);
      if (!data?.summary || !Array.isArray(data.sources)) throw new Error("No readable price information returned.");
      result = { summary: data.summary, sources: data.sources };
    } catch (error) {
      result = { error: signal.aborted ? "Search stopped. The current request may still be billed." :
        "Search stopped. " + (error.status === 400 ? "Check the card details." : error.message) };
    }
    const research = { key, ...result, checkedAt: new Date().toISOString() };
    await store.mutate((session) => ({ ...session, entries: session.entries.map((row) =>
      matches(row) ? { ...row, research, researchFlag: false } : row) }));
    if (result.error) throw new Error(result.error);
    done++;
  }
  return done;
}
