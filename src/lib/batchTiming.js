export const GENERAL_WORK = "Handling and general review";

export function startTiming(now, focus = GENERAL_WORK) {
  return { status: "running", since: now, focus, times: {}, saved: [] };
}

// An interval is assigned to one filter, even if its cards have several issues.
export function changeTiming(timer, now, status, focus = GENERAL_WORK) {
  if (timer.status === "finished") return timer;
  const times = { ...timer.times };
  if (timer.status === "running") {
    const elapsed = Math.max(0, now - timer.since);
    times[timer.focus] = (times[timer.focus] || 0) + elapsed;
  }
  return { ...timer, times, status, since: now, focus };
}

export function recordSaves(timer, entries) {
  if (timer?.status !== "running") return timer;
  const saved = new Set(timer.saved);
  for (const entry of entries) saved.add(entry.itemId);
  return { ...timer, saved: [...saved] };
}

export function timingSummary(timer, rows, now) {
  const times = changeTiming(timer, now, timer.status).times;
  const total = Object.values(times).reduce((sum, ms) => sum + ms, 0);
  const counts = new Map();
  for (const { reasons } of rows) {
    for (const reason of reasons) counts.set(reason, (counts.get(reason) || 0) + 1);
  }
  const reasons = new Set([...counts.keys(), ...Object.keys(times)]);
  reasons.delete(GENERAL_WORK);
  const exceptions = Array.from(reasons, reason => ({
    reason, ms: times[reason] || 0, remaining: counts.get(reason) || 0,
  })).sort((a, b) => b.ms - a.ms || b.remaining - a.remaining);
  return { total, general: times[GENERAL_WORK] || 0, exceptions,
    per100: timer.saved.length ? total * 100 / timer.saved.length : null };
}

// Monotonic clock values only have meaning inside the page that recorded them.
export function restoreTiming(snapshot) {
  if (!snapshot || !["paused", "finished"].includes(snapshot.status) ||
    !Array.isArray(snapshot.saved) || !snapshot.saved.every(id => typeof id === "string") ||
    !snapshot.times || typeof snapshot.times !== "object" || Array.isArray(snapshot.times) ||
    !Object.values(snapshot.times).every(ms => Number.isFinite(ms) && ms >= 0)) return null;
  return { ...startTiming(0), status: snapshot.status, saved: snapshot.saved, times: snapshot.times };
}
