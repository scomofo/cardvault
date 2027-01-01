import { diffById } from "./diffById.js";

const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function validCollection(rows) {
  return Array.isArray(rows) && rows.every((row) =>
    row && typeof row.id === "string" && row.id.trim(),
  ) && byId(rows).size === rows.length;
}

// Responses can include defaults and server timestamps absent from local creates.
// An update with a lost response is acknowledged only if every edited field landed.
function matches(remote, target, before = null) {
  if (!remote || !target) return remote === target;
  return Object.keys(target).every((field) =>
    field === "createdAt" || field === "updatedAt" ||
    (before && same(before[field], target[field])) ||
    same(remote[field], target[field]),
  );
}

function overlay(rows, changes) {
  if (!changes.length) return rows;
  const overrides = new Map(changes.map(({ id, local }) => [id, local]));
  const ids = byId(rows);
  return [
    ...changes.filter(({ id, local }) => local && !ids.has(id)).map(({ local }) => local),
    ...rows.map((row) => overrides.has(row.id) ? overrides.get(row.id) : row).filter(Boolean),
  ];
}

// Only user edits enter the journal. A server read never infers deletions from
// an absent ID, and an old, unmodified cache cannot repopulate a cleared server.
export function createChangeJournal({ snapshot = {}, pending = [], savePending = () => true, onPendingChange } = {}) {
  const visible = { ...snapshot };
  const baseline = new Map();
  const changes = new Map();
  const inFlight = new Set();
  let storageError = false;

  function entries(key) {
    if (!changes.has(key)) changes.set(key, new Map());
    return changes.get(key);
  }

  for (const entry of pending) entries(entry.key).set(entry.id, entry);
  for (const [key, rows] of Object.entries(snapshot)) {
    baseline.set(key, byId(rows));
    visible[key] = overlay(rows, [...entries(key).values()]);
  }

  function allPending() {
    return [...changes.values()].flatMap((group) => [...group.values()]);
  }

  function status() {
    const rows = allPending();
    return {
      pendingCount: rows.length,
      syncConflicts: rows.filter((row) => Object.hasOwn(row, "server")),
      storageError,
    };
  }

  function persist() {
    storageError = savePending(allPending()) === false;
    onPendingChange?.(status());
  }

  function stage(key, next, offline) {
    if (!validCollection(next)) throw new Error(`Invalid ${key} data`);
    const previous = visible[key] || [];
    const old = byId(previous);
    const { added, changed, removed } = diffById(previous, next);
    const group = entries(key);
    function edit(id, local) {
      const prior = group.get(id);
      const before = prior ? prior.before : baseline.get(key)?.get(id) || old.get(id) || null;
      if (same(before, local) && !prior?.attempted && !Object.hasOwn(prior || {}, "server")) {
        group.delete(id);
      } else {
        const attempted = prior?.attempted === true ? { value: prior.local } : prior?.attempted;
        group.set(id, { ...prior, key, id, before, local, attempted, offline: offline || prior?.offline || false });
      }
    }
    for (const row of [...added, ...changed]) edit(row.id, row);
    for (const row of removed) edit(row.id, null);
    visible[key] = next;
    if (added.length || changed.length || removed.length) persist();
  }

  function hydrate(key, rows, { merge = false } = {}) {
    if (!validCollection(rows)) return visible[key];
    const incoming = byId(rows);
    const base = merge ? baseline.get(key) || new Map() : incoming;
    if (merge) for (const [id, row] of incoming) base.set(id, row);
    baseline.set(key, base);
    const group = entries(key);
    const hadPending = group.size > 0;
    for (const [id, entry] of group) {
      if (merge && !incoming.has(id)) continue;
      if (inFlight.has(JSON.stringify([key, id]))) continue;
      const server = incoming.get(id) || null;
      const superseded = entry.attempted && entry.attempted !== true;
      // A reverted field can equal the original baseline while a previous
      // request has already committed a different value on the server.
      if (matches(server, entry.local, entry.before) &&
          (!superseded || matches(server, entry.local, entry.attempted.value))) {
        group.delete(id);
      } else if (entry.parentConflict || entry.validationError) {
        group.set(id, { ...entry, server });
      } else if ((matches(server, entry.before) && matches(entry.before, server)) ||
        (superseded && matches(server, entry.attempted.value) &&
         matches(entry.attempted.value, server))) {
        // The previous response may have been lost while a newer edit was queued.
        group.set(id, { key, id, before: server, local: entry.local, offline: entry.offline });
      } else {
        group.set(id, { ...entry, server });
      }
    }
    const merged = merge
      ? [...rows, ...(visible[key] || []).filter((row) => !incoming.has(row.id))]
      : rows;
    visible[key] = overlay(merged, [...group.values()]);
    if (hadPending) persist();
    return visible[key];
  }

  function acceptServer(key, id) {
    const group = entries(key);
    const entry = group.get(id);
    if (!entry || !Object.hasOwn(entry, "server")) return;
    group.delete(id);
    visible[key] = overlay(visible[key], [{ id, local: entry.server }]);
    persist();
    return visible[key];
  }

  function restoreCache(key, rows) {
    baseline.set(key, byId(rows));
    visible[key] = overlay(rows, [...entries(key).values()]);
    return visible[key];
  }

  // A rejected parent must not attach an offline draft or sale to an unrelated
  // server record which happens to have the same ID.
  function blockedBy({ key, local }) {
    if (!local) return null;
    if (key === "catalog") return entries("purchases").get(local.purchaseId);
    if (key === "listings") return entries("catalog").get(local.cardId);
    if (key === "sales" || key === "orders" || key === "manualSales") {
      const row = local.sale || local;
      return entries("catalog").get(row.cardId || row.itemId) ||
        entries("listings").get(row.listingId) || entries("sales").get(row.saleId);
    }
    return null;
  }

  function begin(key, replay) {
    const batch = [];
    for (const entry of entries(key).values()) {
      if (Object.hasOwn(entry, "server")) continue;
      const parent = blockedBy(entry);
      if (parent && Object.hasOwn(parent, "server")) {
        // Discarding the parent edit must not silently publish a dependent
        // write on the next reconnect. Retain it for explicit review too.
        entry.parentConflict = { key: parent.key, id: parent.id };
        entry.server = baseline.get(key)?.get(entry.id) ?? null;
      } else if (!replay || !parent) {
        entry.attempted = true;
        batch.push(entry);
      }
    }
    if (entries(key).size) persist();
    if (storageError) return [];
    for (const { id } of batch) inFlight.add(JSON.stringify([key, id]));
    return batch;
  }

  function finish(key, batch, results) {
    const group = entries(key);
    const base = baseline.get(key) || new Map();
    batch.forEach((entry, index) => {
      inFlight.delete(JSON.stringify([key, entry.id]));
      const result = results[index];
      if (result.status === "rejected") {
        if (group.get(entry.id) === entry) {
          if (result.reason?.conflict) {
            group.set(entry.id, { ...entry, server: result.reason.conflict });
          } else if ([400, 422].includes(result.reason?.status)) {
            group.set(entry.id, {
              ...entry, server: base.get(entry.id) ?? null,
              validationError: result.reason.message || "Invalid record",
            });
          }
        }
        console.warn(`Sync error (${key}):`, result.reason);
        return;
      }
      const saved = entry.local && result.value?.id === entry.id ? result.value : entry.local;
      if (saved) base.set(entry.id, saved);
      else base.delete(entry.id);
      const latest = group.get(entry.id);
      if (latest === entry) {
        group.delete(entry.id);
      } else if (latest) {
        // Acknowledging one write must not drop the next local edit.
        group.set(entry.id, { ...latest, before: saved, attempted: undefined });
      }
    });
    baseline.set(key, base);
    if (batch.length) persist();
  }

  return {
    stage, hydrate, restoreCache, acceptServer, begin, finish, status, pending: allPending,
    rows: (key) => visible[key] || [],
    pendingRows: (key) => [...entries(key).values()].map(({ local }) => local).filter(Boolean),
    pendingKeys: () => [...changes].filter(([, group]) => group.size).map(([key]) => key),
  };
}
