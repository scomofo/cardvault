import { loadData, saveData } from "../storage.js";

const changeId = (row) => JSON.stringify([row.key, row.id]);
const index = (rows) => new Map(rows.map((row) => [changeId(row), JSON.stringify(row)]));

// A stale tab may have a completely different collection cache. Apply only
// this tab's changes to the latest journal, never its entire stale snapshot.
// If the very same row changed elsewhere, keep the durable copy and flag it.
export function createPendingStore({ read = () => loadData("pendingWrites"), write = (rows) => saveData("pendingWrites", rows) } = {}) {
  const pending = read();
  let previous = index(pending);

  function savePending(rows) {
    const next = index(rows);
    const current = index(read());
    let changed = false;
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      if (current.get(id) !== previous.get(id) && current.get(id) !== next.get(id)) {
        return false;
      }
      if (previous.get(id) === next.get(id)) continue;
      if (next.has(id)) current.set(id, next.get(id));
      else current.delete(id);
      changed = true;
    }
    if (changed && !write([...current.values()].map((value) => JSON.parse(value)))) return false;
    previous = next;
    return true;
  }

  return { pending, savePending };
}
