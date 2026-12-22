// Device-local aggregates only. Never store request bodies, API keys, card
// data or response text. Only the proxy's two numeric headers are counted.
const key = "cv8_openaiTokenUsage";
const changed = "cardvault-token-usage";
const valid = (value) => Number.isSafeInteger(value) && value >= 0;

function counts({ requests, input, output } = {}) {
  return [requests, input, output, input + output].every(valid)
    ? { requests, input, output } : { requests: 0, input: 0, output: 0 };
}

export function readTokenUsage() {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return { identify: counts(data?.identify), research: counts(data?.research) };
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

export function recordTokenUsage(kind, headers) {
  try {
    if (kind !== "identify" && kind !== "research") return;
    const input = headers.get("x-cardvault-input-tokens");
    const output = headers.get("x-cardvault-output-tokens");
    if (!/^\d+$/.test(input) || !/^\d+$/.test(output)) return;
    const totals = readTokenUsage();
    const row = totals[kind];
    row.input += Number(input);
    row.output += Number(output);
    row.requests++;
    if (!valid(row.input + row.output) || !valid(row.requests)) return;
    localStorage.setItem(key, JSON.stringify(totals));
    notify();
  } catch {
    // Missing headers and blocked device storage must never affect a request.
  }
}
