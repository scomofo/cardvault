import { useEffect, useState } from "react";
import { backupsAPI, settingsAPI } from "../../lib/api";
import { useData } from "../../lib/DataContext";

export default function ServerBackups() {
  const { flushSync } = useData();
  const [state, setState] = useState(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const [selected, setSelected] = useState("");
  const busy = working || state?.busy;

  useEffect(() => {
    let active = true;
    let timer;
    function refresh() {
      backupsAPI.list().then(result => {
        if (!active) return;
        setState(result);
        if (result.busy) timer = setTimeout(refresh, 5000);
      }).catch(error => { if (active) setMessage(error.message); });
    }
    refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [working]);

  async function perform(action) {
    setWorking(true);
    setMessage("");
    try {
      if (action === "verify") {
        setState(await backupsAPI.verify(snapshot.id));
        setMessage("Verified the database, card count, photo references and checksums.");
        return;
      }
      if (action === "toggle") {
        await settingsAPI.update({ autoBackup: !state.automatic });
        if (state.automatic) return;
      }
      const status = await flushSync();
      if (status.pendingCount || status.storageError) throw new Error("Sync pending changes before backing up this device.");
      setState(await backupsAPI.create(action === "toggle"));
      setSelected("");
      setMessage(action === "toggle" ? "Daily backups enabled." : "Backup created and verified.");
    } catch (error) { setMessage(error.message); }
    finally { setWorking(false); }
  }

  const snapshot = state?.snapshots.find(s => s.id === selected) || state?.snapshots[0];
  return <section className="server-backups">
    <h4>Full server backup</h4>
    <p>Includes saved photos, account credentials and sales. Protect this folder and keep an encrypted copy on another drive. Sync local edits and share any unfinished batches first.</p>
    {state && <>
      <label><input type="checkbox" checked={state.automatic} disabled={busy} onChange={() => perform("toggle")} /> Save daily while the server runs</label>
      <p>Keep seven automatic backups and all manual backups.</p>
      <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => perform("create")}>Back up now</button>
      {snapshot && <>
        <select className="inp" aria-label="Server backup" value={snapshot.id} onChange={e => setSelected(e.target.value)}>
          {state.snapshots.map(s => <option key={s.id} value={s.id}>
            {new Date(s.created).toLocaleString()} · {s.id.startsWith("auto") ? "Daily" : "Manual"}
          </option>)}
        </select>
        <p>{snapshot.cards.toLocaleString()} {snapshot.cards === 1 ? "card" : "cards"} · {snapshot.photos.toLocaleString()} {snapshot.photos === 1 ? "photo" : "photos"} · {(snapshot.bytes / 1048576).toFixed(1)} MB</p>
        <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => perform("verify")}>Verify selected backup</button>
        <details>
          <summary>Recover to a new folder</summary>
          <p>From the server project directory, replace the destination below with an unused folder. The command verifies the source and the recovered copy. The running vault stays unchanged.</p>
          <code>npm run restore:backup -- "{state.folder}/{snapshot.id}" "recovered-vault"</code>
          <p>Stop CardVault before setting CARDVAULT_DB_PATH to the recovered cardvault.db and restarting.</p>
        </details>
      </>}
      {state.lastError && <p role="alert">Last backup failed. {state.lastError}</p>}
    </>}
    <p role="status">{busy ? "Checking server files…" : message}</p>
  </section>;
}
