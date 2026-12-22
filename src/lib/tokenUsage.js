// Device-local aggregates only. Never store request bodies, API keys, card
// data or response text. Only the proxy's numeric usage headers are counted.
const key = "cv8_openaiTokenUsage";
const changed = "cardvault-token-usage";
const valid = (value) => Number.isSafeInteger(value) && value >= 0;

function addCacheCounts(row, input, cached, writes) {
  if ((valid(cached) ? cached : 0) + (valid(writes) ? writes : 0) > input) return;
  if (valid(cached)) row.cached = (row.cached ?? 0) + cached;
  if (valid(writes)) row.cacheWrites = (row.cacheWrites ?? 0) + writes;
}

function counts(row, research = false) {
  const { requests, input, output, cached, cacheWrites, searches, measuredRequests } = row || {};
  if (![requests, input, output, input + output].every(valid)) return { requests: 0, input: 0, output: 0 };
  const result = { requests, input, output };
  addCacheCounts(result, input, cached, cacheWrites);
  if (research && valid(searches) && valid(measuredRequests) && measuredRequests <= requests && searches <= measuredRequests) {
    result.searches = searches;
    result.measuredRequests = measuredRequests;
  }
  return result;
}

export function readTokenUsage() {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return { identify: counts(data?.identify), research: counts(data?.research, true) };
  } catch {
    return { identify: counts(), research: counts() };
  }
}

export function subscribeTokenUsage(refresh) {
  const onStorage = (event) => { if (event.key === key || !event.key) refresh(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(changed, refresh);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(changed, refresh);
  };
}

function notify() {
  globalThis.window?.dispatchEvent(new Event(changed));
}

export function resetTokenUsage() {
  try {
    localStorage.removeItem(key);
    notify();
    return true;
  } catch { return false; }
}

function headerCount(headers, name) {
  const value = headers.get(name);
  return /^\d+$/.test(value) && valid(Number(value)) ? Number(value) : undefined;
}

export function recordTokenUsage(kind, headers) {
  try {
    if (kind !== "identify" && kind !== "research") return;
    const input = headerCount(headers, "x-cardvault-input-tokens");
    const output = headerCount(headers, "x-cardvault-output-tokens");
    if (input === undefined || output === undefined) return;
    const totals = readTokenUsage();
    const row = totals[kind];
    row.input += input;
    row.output += output;
    row.requests++;
    if (!valid(row.input + row.output) || !valid(row.requests)) return;
    const cached = headerCount(headers, "x-cardvault-cached-tokens");
    const writes = headerCount(headers, "x-cardvault-cache-write-tokens");
    addCacheCounts(row, input, cached, writes);
    const searches = headerCount(headers, "x-cardvault-web-searches");
    // Each research request allows at most one search. Older responses
    // lack the count so track how many requests we actually measured.
    if (kind === "research" && (searches === 0 || searches === 1)) {
      row.searches = (row.searches ?? 0) + searches;
      row.measuredRequests = (row.measuredRequests ?? 0) + 1;
    }
    localStorage.setItem(key, JSON.stringify(totals));
    notify();
  } catch {
    // Missing headers and blocked device storage must never affect a request.
  }
}
