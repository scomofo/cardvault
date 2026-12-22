import { loadData, saveData } from "./storage.js";

const key = "setLock";
const clean = (value) => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
const id = (value) => JSON.stringify([clean(value.set).toLowerCase(), clean(value.year)]);

export function numberRegion(value) {
  if (!value) return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      width < 0.01 || height < 0.01 || x + width > 1 || y + height > 1 || width * height > 0.35) return null;
  return { x, y, width, height };
}

export function normalizeSetLock(value) {
  const set = clean(value?.set);
  const year = clean(value?.year).replace(/[‐‑‒–—−]/g, "-");
  const region = numberRegion(value?.region);
  if (!/\p{L}/u.test(set) || set.length > 120 || !/^(?:18|19|20)\d{2}(?:[-/]\d{2}(?:\d{2})?)?$/.test(year)) return null;
  if (value.region != null && !region) return null;
  return { set, year, region };
}

// Store only coordinates and set labels. The caller captures a copy at
// intake so switching stacks cannot redirect an earlier card or a retry.
export function readSetLock() {
  return normalizeSetLock(loadData(key, {})?.active);
}

export function savedRegion(set, year) {
  const lock = normalizeSetLock({ set, year });
  return lock ? numberRegion(loadData(key, {})?.regions?.[id(lock)]) : null;
}

export function saveSetLock(value) {
  const active = normalizeSetLock(value);
  if (value !== null && !active) throw new Error("Enter a set and a year such as 2024 or 2024-25, then check the number area.");
  const regions = { ...loadData(key, {})?.regions };
  if (active?.region) regions[id(active)] = active.region;
  else if (active) delete regions[id(active)];
  if (!saveData(key, { active, regions })) throw new Error("The set lock could not be saved on this device.");
  return active;
}
