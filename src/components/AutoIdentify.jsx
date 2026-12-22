import { useEffect, useState } from "react";
import { settingsAPI } from "../lib/api";
import { useData } from "../lib/DataContext";
import { AutoIdentifyContext, identificationPreference, providerNames, savePreference, useAutoIdentify } from "../hooks/useAutoIdentify";
import "../styles/identification.css";

export function AutoIdentifyProvider({ active, children }) {
  const { useServer } = useData();
  const [keys, setKeys] = useState(null);
  const [preference, setPreference] = useState(() => identificationPreference());
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!active || !useServer) return;
    let current = true;
    setKeys(null);
    settingsAPI.aiStatus().then((status) => {
      if (current) { setKeys(status); setPreference(identificationPreference(status)); }
    }).catch(() => { if (current) setKeys({ failed: true }); });
    return () => { current = false; };
  }, [active, useServer, refresh]);

  if (!active) return children;
  const { provider, requested } = preference;
  const anthropicAvailable = useServer && !!(keys?.anthropic?.configured ?? keys?.configured);
  const openaiAvailable = useServer && !!keys?.openai?.configured;
  const available = provider === "local" ? (!useServer || !!keys) : provider === "openai" ? openaiAvailable : anthropicAvailable;
  const status = available ? "ready" : !useServer ? "offline" : !keys ? "checking" : keys.failed ? "error" : "missing";
  function change(next, consent) {
    if (savePreference(next, consent)) {
      setError("");
      setPreference({ provider: next, requested: consent });
    } else {
      // Always honor a request to stop, even with a full device.
      if (!consent) setPreference({ provider, requested: false });
      setError("Could not save this preference. Free up device storage before reloading.");
    }
  }
  return <AutoIdentifyContext.Provider value={{
    provider, requested, enabled: available && requested, available, status, error,
    openaiAvailable, anthropicAvailable, refresh: () => setRefresh((value) => value + 1), change,
  }}>{children}</AutoIdentifyContext.Provider>;
}

export default function AutoIdentify({ onNavigate }) {
  const { provider, requested, available, status, error, openaiAvailable, anthropicAvailable, change, refresh } = useAutoIdentify();
  const name = providerNames[provider];
  const configured = { openai: openaiAvailable, anthropic: anthropicAvailable, local: true };
  return <section className="auto-id card" aria-label="Automatic card identification">
    <div className="auto-id-controls">
      <label><input type="checkbox" checked={requested} disabled={!available && !requested}
        onChange={(event) => change(provider, event.target.checked)} />Auto-identify new pairs</label>
      {status !== "checking" && <select className="inp" aria-label="Identification method" value={provider}
        onChange={(event) => change(event.target.value, false)}>
        {Object.entries(providerNames).map(([key, label]) => <option key={key} disabled={!configured[key]} value={key}>
          {key === "local" ? label : "OCR then " + label}{!configured[key] ? " (needs key)" : ""}
        </option>)}
      </select>}
      {(status === "missing" || (provider === "local" && !openaiAvailable && !anthropicAvailable)) && onNavigate &&
        <button type="button" className="btn btn-outline btn-sm" onClick={() => onNavigate("settings")}>Add API key</button>}
      {status === "error" && <button type="button" className="btn btn-outline btn-sm" onClick={refresh}>Retry connection</button>}
    </div>
    <p>{status === "checking" ? "Checking identification settings…" :
      status === "offline" ? "Offline. Save photos now and identify them when connected." :
      status === "error" ? "Could not check API keys. Automatic identification is paused." :
      status === "missing" ? name + " key unavailable. Automatic identification is paused." :
      provider === "local" ? "Checks card backs against your collection and imported checklists. No API charge. Add checklists in Settings." :
      "Checks identical photos, your collection and imported checklists first. Unmatched pairs go to " + name + " as smaller copies. API charges may apply. You review each match."}</p>
    {error && <p role="alert">{error}</p>}
  </section>;
}
