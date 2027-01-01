import { useEffect, useState } from "react";
import { batchIntakeAPI } from "../../lib/api";

export default function BatchTransferPanel({ actions, disabled }) {
  const { session, recognition, data } = actions;
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [batches, setBatches] = useState([]);
  const [error, setError] = useState("");
  const shared = Boolean(session.sharedVersion);
  const stale = shared && session.sharedRevision !== session.revision;
  const online = data.useServer;
  const blocked = disabled || actions.saving || recognition.pending > 0;
  useEffect(() => {
    if (!online || !open) return;
    let active = true;
    batchIntakeAPI.shared().then((rows) => {
      if (active) { setBatches(rows); setError(""); }
    }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [online, open, refresh, session.sharedVersion, session.id]);
  const newer = online && batches.find((row) => row.id === session.id && row.version > (session.sharedVersion || 0));

  return <details className="card batch-transfer" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Share or resume a batch <span>{shared ? "· revision " + session.sharedVersion + (stale ? " · local changes" : "") : "· device only"}</span></summary>
    <p className="batch-help">Share the queue and photos with your private collection server. After editing, update the shared copy before switching devices. Saving cards updates a shared batch automatically.</p>
    {!online && <p className="batch-warning">Reconnect to share or resume from the server.</p>}
    {error && <p className="batch-error" role="alert">{error}</p>}
    {newer && <p className="batch-warning">There is a newer server copy. Resume it below. Your local changes stay available on this device.</p>}
    <div className="batch-toolbar">
      <button className="btn btn-primary" disabled={blocked || !online || Boolean(newer) || (!shared && !session.entries.length)}
        onClick={async () => { await actions.share(); setRefresh((value) => value + 1); }}>{shared ? "Update shared batch" : "Share batch"}</button>
      <button className="btn btn-outline" disabled={disabled || !online} onClick={() => setRefresh((value) => value + 1)}>Refresh batches</button>
      <button className="btn btn-ghost" disabled={blocked || (!shared && !session.entries.length)} onClick={() => actions.switchLocal(-1)}>Start another batch</button>
    </div>
    <p className="batch-help">Switching batches keeps unsent changes on this device. Identification and publication never start on resume.</p>
    <div className="batch-transfer-list">
      {(session.parked || []).map((local, index) => <div key={local.id + index}>
        <span>On this device · {local.entries.length} cards · {local.entries[0]?.card.name || local.id.slice(0, 8)}</span>
        <button className="btn btn-outline" disabled={blocked} onClick={() => actions.switchLocal(index)}>Open local copy</button>
      </div>)}
      {online && batches.map((row) => <div key={row.id}>
        <span>{row.firstCard || row.id.slice(0, 8)} · {row.count} cards · revision {row.version}<small>{new Date(row.updatedAt).toLocaleString()}</small></span>
        <button className="btn btn-outline" disabled={blocked || (row.id === session.id && session.sharedVersion === row.version && !stale)}
          onClick={() => actions.resume(row.id)}>Resume</button>
      </div>)}
    </div>
  </details>;
}
