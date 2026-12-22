import { useState } from "react";
import { configureStorageSequence, DEFAULT_SEQUENCE, nextStorageLocation } from "../../lib/storageSequence";
import "../../styles/storageSequence.css";

export default function StorageSequencePanel({ actions, disabled }) {
  const { session, data } = actions;
  const sequence = session.storageSequence || DEFAULT_SEQUENCE;
  const next = nextStorageLocation(session, data.catalog);
  return <details className="card storage-sequence">
    <summary>Automatic storage locations <span>{sequence.enabled ? "Next · " + (next || "Change prefix") : "Off"}</span></summary>
    <SequenceForm key={JSON.stringify([sequence.prefix, sequence.next, sequence.enabled])}
      sequence={sequence} actions={actions} disabled={disabled} />
  </details>;
}

function SequenceForm({ sequence, actions, disabled }) {
  const [prefix, setPrefix] = useState(sequence.prefix);
  const [start, setStart] = useState(String(sequence.next));
  const changes = { prefix, next: start, enabled: true };
  let preview, error;
  try {
    const session = configureStorageSequence(actions.session, changes);
    preview = nextStorageLocation(session, actions.data.catalog);
    if (!preview) error = "Choose a different prefix or starting number.";
  } catch (problem) {
    error = problem.message;
  }
  return <fieldset className="batch-fields" disabled={disabled}>
    <p className="batch-help">Number each new photo card in capture or import order. Existing locations stay put. You can edit any new location during review.</p>
    <div className="sequence-inputs">
      <label>Location prefix<input className="inp" maxLength={100} value={prefix} onChange={(event) => setPrefix(event.target.value)} placeholder="Optional" /></label>
      <label>Starting number<input className="inp" inputMode="numeric" value={start} onChange={(event) => setStart(event.target.value)} /></label>
    </div>
    {error ? <span role="alert" className="batch-error">{error}</span> :
      <div className="sequence-preview" role="status">Next available <strong>{preview}</strong></div>}
    <p className="batch-help">Skips locations in your collection or queue. Removing a card keeps its number reserved on this device.</p>
    <div className="batch-toolbar">
      <button type="button" className="btn btn-outline" disabled={!!error} onClick={() => actions.changeStorageSequence(changes)}>
        {sequence.enabled ? "Update numbering" : "Enable numbering"}
      </button>
      {sequence.enabled && <button type="button" className="btn btn-ghost" onClick={() => actions.changeStorageSequence({ enabled: false })}>Turn off numbering</button>}
    </div>
  </fieldset>;
}
