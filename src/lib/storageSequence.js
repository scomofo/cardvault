export const DEFAULT_SEQUENCE = { enabled: false, prefix: "Box 1 · ", next: 1 };
const key = (value) => String(value ?? "").normalize("NFKC").toLowerCase().replace(/(^|\D)0+(?=\d)/g, "$1").replace(/\s+/g, "");
const prefixKey = (prefix) => "prefix:" + key(prefix);

export function configureStorageSequence(session, updates) {
  const current = session.storageSequence || DEFAULT_SEQUENCE;
  const prefix = updates.prefix ?? current.prefix;
  const enabled = updates.enabled ?? current.enabled;
  if (typeof prefix !== "string" || prefix.length > 100 || /[\r\n]/.test(prefix)) {
    throw new Error("Use a single line of up to 100 characters for the location prefix.");
  }
  const start = updates.next ?? (prefix === current.prefix ? current.next : 1);
  if (!/^\d+$/.test(String(start)) || !Number.isSafeInteger(Number(start)) || Number(start) < 1) {
    throw new Error("Choose a positive whole number for the first location.");
  }
  // Keep a separate high-water mark for every used prefix across removals,
  // clearing finished rows, switching boxes, and turning numbering off and on.
  const next = Math.max(Number(start), current.cursors?.[prefixKey(prefix)] || 1);
  return { ...session, storageSequence: { ...current, enabled, prefix, next } };
}

function availableSlot(session, catalog) {
  const sequence = session.storageSequence;
  if (!sequence?.enabled) return null;
  const used = new Set();
  for (const card of catalog) used.add(key(card.storageLocation || card.storage_location || card.binder));
  for (const entry of session.entries) {
    used.add(key(entry.storageLocation));
    used.add(key(entry.card?.storageLocation || entry.card?.storage_location || entry.card?.binder));
  }
  let next = sequence.next;
  while (Number.isSafeInteger(next) && next > 0 && next < Number.MAX_SAFE_INTEGER) {
    const location = sequence.prefix + String(next).padStart(3, "0");
    if (!used.has(key(location))) return { location, next: next + 1 };
    next++;
  }
  return null;
}

export function nextStorageLocation(session, catalog = []) {
  return availableSlot(session, catalog)?.location || "";
}

// Called inside the batch store's single revision-checked transaction.
export function appendCapture(session, entry, catalog = []) {
  const sequence = session.storageSequence;
  const inherited = !entry.storageLocation || entry.storageLocation === session.defaults?.storageLocation;
  if (!sequence?.enabled || entry.source !== "photo" || !entry.frontImgId || !inherited ||
      entry.stage === "saved" || entry.assignedStorageLocation || entry.storageLocationEdited || entry.card?.storageLocation) {
    return { ...session, entries: [...session.entries, entry] };
  }
  const slot = availableSlot(session, catalog);
  if (!slot) throw new Error("Choose a different location prefix or turn off automatic numbering.");
  const cursors = { ...sequence.cursors, [prefixKey(sequence.prefix)]: slot.next };
  return {
    ...session, storageSequence: { ...sequence, next: slot.next, cursors },
    entries: [...session.entries, { ...entry, storageLocation: slot.location, assignedStorageLocation: slot.location }],
  };
}

export function applyBatchDefaults(session) {
  return { ...session, entries: session.entries.map((entry) => {
    if (!entry.selected || entry.stage === "saved") return entry;
    const keepLocation = entry.source === "inventory" || entry.storageLocation || entry.assignedStorageLocation || entry.storageLocationEdited;
    return { ...entry, ...session.defaults, storageLocation: keepLocation ? entry.storageLocation : session.defaults.storageLocation };
  }) };
}
