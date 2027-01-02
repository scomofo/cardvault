import { quantityIssue } from "../../lib/intakeReview";
import { useEffect, useState } from "react";
import { batchIntakeAPI } from "../../lib/api";
import { groupedDraftCsv } from "../../lib/batchIntake";
import { conditionLabel } from "../../lib/batchDraft";
import { fmtShort } from "../../lib/utils";
import GroupSale from "./GroupSale";

export function GroupEditor({ actions, disabled, group }) {
  const rows = group.members.map((id) => actions.plan.byId.get(id));
  const quantity = group.kind === "quantity";
  const mismatch = quantity && quantityIssue(rows.map(({ entry }) => entry.card));
  const blocked = rows.length < 2 || rows.some(({ status }) => status.issues.length);
  const values = {
    title: (quantity ? rows[0].entry.card.name : group.title).slice(0, 80), price: quantity ? rows[0].entry.price : "",
    shipping: rows[0].entry.buyerShipping,
    description: (quantity ? rows.slice(0, 1) : rows).map(({ entry }) => {
      const { card } = entry;
      return [card.year, card.set, card.name, card.number && "#" + card.number, card.parallel, card.serialNumber, card.gradingCompany, card.grade, conditionLabel(card.condition)].filter(Boolean).join(" · ");
    }).join("\n"),
    ...actions.session.groupFields?.[group.id],
  };
  const [approved, setApproved] = useState("");
  const fingerprint = JSON.stringify([values, rows.map(({ entry }) => [entry.itemId, entry.card, entry.frontImgId, entry.backImgId])]);
  const confirmed = fingerprint === approved;
  const edit = (key) => (event) => {
    setApproved("");
    actions.editGroup(group.id, key, event.target.value);
  };
  const ready = !blocked && !mismatch && actions.data.useServer && !actions.recognition.pending && values.title.trim() && values.description.trim() &&
    +values.price >= .01 && +values.shipping >= 0 && values.shipping !== "";
  return <fieldset className="batch-fields" disabled={disabled}>
    <p className="batch-help">{quantity ? "One offer with " + rows.length + " interchangeable copies. Price applies per copy." : "All " + rows.length + " cards sell together for one price."} The finished draft reserves each physical copy for export.</p>
    {!blocked && mismatch && <p className="batch-warning">{mismatch}</p>}
    {blocked && <p className="batch-warning">Use at least two cards. Confirm each identity and inspected condition, then check both photos.</p>}
    <div className="batch-form-grid">
      <label>Group title<input className="inp" maxLength={80} value={values.title} onChange={edit("title")} /></label>
      <label>{quantity ? "Price per copy" : "Lot price"} (CAD)<input className="inp" type="number" min=".01" step=".01" value={values.price} onChange={edit("price")} /></label>
      <label>Buyer shipping (CAD)<input className="inp" type="number" min="0" step=".01" value={values.shipping} onChange={edit("shipping")} /></label>
    </div>
    <label>Group description<textarea className="inp" rows={3} maxLength={10000} value={values.description} onChange={edit("description")} /></label>
    <label className="batch-check"><input type="checkbox" disabled={!ready} checked={confirmed} onChange={(event) => setApproved(event.target.checked ? fingerprint : "")} />I checked these physical copies, the group description, quantity and price.</label>
    {!actions.data.useServer && <span>Reconnect to reserve the copies.</span>}
    <button className="btn btn-primary" disabled={!ready || !confirmed} onClick={() => actions.saveGroup(group, { ...values, confirmed })}>
      Save {quantity ? "quantity" : "lot"} draft
    </button>
  </fieldset>;
}

function exportDraft(draft) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff", groupedDraftCsv(draft)], { type: "text/csv;charset=utf-8" }));
  link.download = "CardVault-" + draft.kind + "-" + draft.id.slice(0, 8) + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function GroupDrafts({ actions, disabled }) {
  const [rows, setRows] = useState([]);
  const [selected, setSelected] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const saved = actions.session.entries.filter((row) => row.savedGroup).length;
  const online = actions.data.useServer;
  useEffect(() => {
    if (!online) return;
    let active = true;
    batchIntakeAPI.groups().then((groups) => {
      if (active) { setRows(groups); setSelected(null); setError(""); }
    }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [refresh, saved, online, actions.session.id]);
  const read = async (id, download = false) => {
    setLoading(true);
    try {
      const draft = await batchIntakeAPI.group(id);
      setSelected(draft);
      if (download) exportDraft(draft);
      setError("");
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  };
  const release = async (row) => {
    if (!window.confirm("Confirm that no external listing uses these copies. Release the draft and return every card to inventory?")) return;
    await actions.releaseDraft(row.id, row.count);
    setRefresh((value) => value + 1);
  };
  return <details className="card batch-transfer">
    <summary>Group drafts <span>· {online ? rows.length + " reserved" : "offline"}</span></summary>
    <p className="batch-help">Select selling cards and choose a lot or quantity group. Save the group in Selling plan. Each export contains one offer and its private copy manifest. Review it before using it outside CardVault. Exporting does not publish.</p>
    <button className="btn btn-outline" disabled={!online || disabled || loading} onClick={() => setRefresh((value) => value + 1)}>Refresh group drafts</button>
    {error && <p role="alert" className="batch-error">{error}</p>}
    {online && rows.map((row) => <article className="stack-group" key={row.id}>
      <div><strong>{row.title}</strong><span>{row.count} cards · {fmtShort(row.price)} {row.kind === "quantity" ? "each" : "per lot"}</span></div>
      <div className="batch-toolbar">
        <button className="btn btn-outline" disabled={disabled || loading} onClick={() => read(row.id)}>Review copies</button>
        <button className="btn btn-outline" disabled={disabled || loading} onClick={() => read(row.id, true)}>Export draft CSV</button>
        <button className="btn btn-ghost" disabled={disabled || loading} onClick={() => release(row)}>Release reservation</button>
      </div>
      {selected?.id === row.id && <>
        <p>{selected.description}</p><p>Quantity {selected.quantity} · {fmtShort(selected.shipping)} buyer shipping</p>
        <GroupSale key={selected.items.map((item) => item.id).join(":")} draft={selected} disabled={disabled || loading} onSale={async (id, body) => {
          if (await actions.sellDraft(id, body)) {
            setSelected(null);
            setRefresh((value) => value + 1);
          }
        }} />
      </>}
    </article>)}
  </details>;
}
