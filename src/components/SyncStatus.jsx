import { useEffect, useState } from "react";
import { useData } from "../lib/DataContext";
import { useToast } from "./Toast";

export default function SyncStatus() {
  const {
    syncConflicts = [], pendingCount, retrySync, resolveSyncConflict,
    syncing, storageError, cacheError, useServer,
  } = useData();
  const [retrying, setRetrying] = useState(false);
  const toast = useToast();
  const [delayed, setDelayed] = useState(false);
  const waiting = pendingCount > 0 && !syncing;
  useEffect(() => {
    if (!waiting) { setDelayed(false); return; }
    // Don't move the whole screen during a routine debounced save.
    const timer = setTimeout(() => setDelayed(true), 1200);
    return () => clearTimeout(timer);
  }, [waiting]);
  if (useServer && !storageError && !cacheError && !syncConflicts.length && (!waiting || !delayed)) return null;

  const retry = async () => {
    setRetrying(true);
    try {
      const result = await retrySync();
      if (!result.useServer) toast.warning("Still offline. Check the server connection.");
      else if (result.pendingCount || result.storageError || result.cacheError) toast.warning("Some changes still need attention.");
      else toast.success("Up to date");
    } catch (error) { toast.error(error.message); }
    finally { setRetrying(false); }
  };

  return (
    <aside className="card mb-12 text-xs" role="status">
      {storageError && <p className="text-red">Device storage failed. Keep this page open and back up your changes.</p>}
      {cacheError && <p>Offline copy unavailable. Free device storage and retry sync. Server confirmations still apply.</p>}
      {!useServer && <p>Working from this device. Reconnect to sync changes.</p>}
      {pendingCount > 0 && <p>{pendingCount} unsynced {pendingCount === 1 ? "change" : "changes"}</p>}
      {syncConflicts.length > 0 && <details>
        <summary>Review conflicting changes ({syncConflicts.length})</summary>
        <p>Both copies changed. Save a backup before discarding a local edit.</p>
        {syncConflicts.map(({ key, id, local, server, validationError }) => (
          <details key={key + id} className="mb-8">
            <summary>{key} · {local?.name || server?.name || local?.cardName || server?.cardName || id}</summary>
            {validationError && <p className="text-red">{validationError}</p>}
            {["Device", "Server"].map((label, index) => (
              <div key={label}>{label}
                <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {JSON.stringify(index ? server : local, null, 2) ?? "Deleted"}
                </pre>
              </div>
            ))}
            <button className="btn btn-outline btn-sm" onClick={() => {
              if (window.confirm("Discard this device’s change and use the server version?")) resolveSyncConflict(key, id);
            }}>Use server version</button>
          </details>
        ))}
      </details>}
      <button className="btn btn-outline btn-sm" disabled={syncing || retrying} onClick={retry}>
        {retrying ? "Checking…" : useServer ? "Retry sync" : "Reconnect"}
      </button>
    </aside>
  );
}
