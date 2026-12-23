import { useEffect, useState } from "react";
import { readTokenUsage, subscribeTokenUsage } from "../lib/tokenUsage.js";
import { costSettings, estimateCosts } from "../lib/batchCost.js";

const key = "cv8_openaiCostSettings";
const changed = "cardvault-cost-settings";

// A newly opened preview must still see an edit when storage is full.
let unsavedSettings = null;
function readSettings() {
  if (unsavedSettings) return unsavedSettings;
  try { return costSettings(JSON.parse(localStorage.getItem(key))); }
  catch { return costSettings(); }
}

// Keep the paid-action previews in sync without re-rendering the entire selling
// queue on every keystroke. Preferences are separate from resettable usage.
export function useOpenAiCosts() {
  const [usage, setUsage] = useState(readTokenUsage);
  const [settings, setSettings] = useState(readSettings);
  const [unsaved, setUnsaved] = useState(!!unsavedSettings);
  useEffect(() => {
    const refresh = () => setUsage(readTokenUsage());
    const unsubscribe = subscribeTokenUsage(refresh);
    const onChange = (event) => {
      if (event.key && event.key !== key) return;
      if (event.type === "storage") unsavedSettings = null;
      setSettings(readSettings());
      setUnsaved(!!unsavedSettings);
    };
    window.addEventListener("storage", onChange);
    window.addEventListener(changed, onChange);
    refresh();
    return () => {
      unsubscribe();
      window.removeEventListener("storage", onChange);
      window.removeEventListener(changed, onChange);
    };
  }, []);

  function update(patch) {
    const next = costSettings({ ...settings, ...patch });
    try {
      localStorage.setItem(key, JSON.stringify(next));
      unsavedSettings = null;
    } catch { unsavedSettings = next; }
    window.dispatchEvent(new Event(changed));
  }
  return { settings, usage, costs: estimateCosts(usage, settings), update, unsaved };
}
