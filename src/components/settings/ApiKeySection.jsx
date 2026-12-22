import { useState, useEffect } from "react";
import { useToast } from "../Toast";
import { settingsAPI } from "../../lib/api";
import { IconZap, IconCheck, IconEye } from "../Icons";
import { identificationPreference, providerNames, savePreference } from "../../hooks/useAutoIdentify";

function KeyField({ provider, status, onSaved }) {
  const toast = useToast();
  const name = providerNames[provider];
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  async function save(event) {
    event.preventDefault();
    if (saving || !key.trim()) return;
    setSaving(true);
    try {
      const result = await settingsAPI.saveAiKey(key.trim(), provider);
      setKey("");
      setShow(false);
      toast.success(name + " API key saved");
      onSaved(provider, result[provider] || result);
    } catch (error) {
      toast.error(error.message || "Failed to save key");
    } finally { setSaving(false); }
  }
  return <form className="api-choice" onSubmit={save}>
    <div className="flex items-center gap-8 flex-wrap">
      <label className="text-sm fw-700" htmlFor={provider + "-key"}>{name} API key</label>
      {status?.configured && <span className="badge badge-grn"><IconCheck size={10} /> Saved {status.masked}</span>}
    </div>
    <p>{provider === "openai" ? "Identify cards from photos. Batch also offers paid, text-only searches for completed sales after you approve them." : "Identify cards and optionally look up prices or estimate grades."}</p>
    <div className="flex gap-8 mt-8">
      <div className="flex-1" style={{ position: "relative" }}>
        <input id={provider + "-key"} className="inp" type={show ? "text" : "password"}
          placeholder={status?.configured ? "Enter a replacement key" : provider === "openai" ? "sk-proj-…" : "sk-ant-…"}
          value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off"
          spellCheck={false} autoCapitalize="none" disabled={saving} />
        <button type="button" className="btn-icon" aria-label={(show ? "Hide " : "Show ") + name + " key"}
          style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", color: "var(--dim)" }}
          onClick={() => setShow(!show)}><IconEye size={14} /></button>
      </div>
      <button className="btn btn-primary btn-sm" type="submit" aria-label={"Save " + name + " key"} disabled={saving || !key.trim()}>{saving ? "Saving…" : "Save"}</button>
    </div>
  </form>;
}

export default function ApiKeySection({ onStatusChange }) {
  const toast = useToast();
  const [status, setStatus] = useState({});
  const [preference, setPreference] = useState(() => identificationPreference());
  useEffect(() => {
    let current = true;
    settingsAPI.aiStatus().then((result) => {
      if (!current) return;
      setStatus((saved) => ({ ...result, ...saved }));
      setPreference(identificationPreference(result));
    }).catch(() => { if (current) toast.error("Could not check API key status."); });
    return () => { current = false; };
  }, [toast]);
  function select(provider) {
    if (savePreference(provider)) setPreference({ provider, requested: false });
    else toast.error("Could not save your provider. Check device storage.");
  }
  function saved(provider, result) {
    setStatus((prior) => ({ ...prior, [provider]: result }));
    if (!status[preference.provider]?.configured && !preference.requested) select(provider);
    onStatusChange?.();
  }
  return <section className="card mb-12" aria-label="AI providers">
    <div className="flex items-center gap-8 mb-8"><IconZap size={16} /><h2 className="lbl" style={{ margin: 0 }}>Card identification</h2></div>
    <p className="text-xs text-dim mb-12">Keys are saved on the CardVault server. Local OCR and checklist matches use no API credits. Cloud requests can incur charges. Turn on automatic identification in Scan or Batch.</p>
    {["openai", "anthropic"].map((provider) => <KeyField key={provider} provider={provider} status={status[provider]} onSaved={saved} />)}
    {(status.openai?.configured || status.anthropic?.configured) && <div className="api-choice">
      <label className="text-xs fw-700">Photo identification provider
        <select className="inp mt-8" value={preference.provider} onChange={(event) => select(event.target.value)}>
          {Object.entries(providerNames).map(([provider, name]) => <option key={provider} value={provider} disabled={provider !== "local" && !status[provider]?.configured}>{name}{provider !== "local" && !status[provider]?.configured ? " (needs key)" : ""}</option>)}
        </select>
      </label>
      <p>Switching providers turns off automatic identification on this device until you opt in again.</p>
    </div>}
  </section>;
}
