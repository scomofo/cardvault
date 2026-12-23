import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { buildPickingList } from "../lib/pickingList";
import "../styles/pickingList.css";

export default function PickingList({ orders, sales, catalog, stale }) {
  const { rows, orderCount, missing } = useMemo(() => buildPickingList({ orders, sales, catalog }), [orders, sales, catalog]);
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(new Set());
  if (!rows.length) return null;
  const count = rows.filter((row) => checked.has(row.id)).length;
  const summary = rows.length + (rows.length === 1 ? " card" : " cards") + " · " +
    orderCount + (orderCount === 1 ? " order" : " orders");
  const warning = stale && "Using saved data. Check current payment and shipping status before packing.";
  function toggle(id) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function lines(printing) {
    return <ol className="pick-lines">
      {rows.map((row) => <li key={row.id}>
        <label className="pick-line">
          {printing ? <span className="pick-box">{checked.has(row.id) ? "✓" : ""}</span> :
            <input type="checkbox" checked={checked.has(row.id)} onChange={() => toggle(row.id)} />}
          <strong className={row.location ? "pick-location" : "pick-missing"}>{row.location || "Location missing"}</strong>
          <span className="pick-card"><strong>{row.name}</strong>{row.detail && <span>{row.detail}</span>}</span>
          <span className="pick-order">{row.parcel}</span>
        </label>
      </li>)}
    </ol>;
  }
  return <details className="pick-list" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><strong>Picking list</strong> <span>{summary}</span></summary>
    {open && <>
      <p>Paid orders awaiting dispatch, sorted by location. Checks are temporary and do not change orders or shipping.</p>
      {warning && <p className="pick-missing">{warning}</p>}
      {missing > 0 && <p className="pick-missing">{missing === 1 ? "1 card needs" : missing + " cards need"} a location. Check the last rows.</p>}
      <div className="pick-actions">
        <strong role="status">{count} of {rows.length} picked</strong>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!count} onClick={() => setChecked(new Set())}>Clear checks</button>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => window.print()}>Print picking list</button>
      </div>
      {lines(false)}
      {createPortal(<section className="pick-print" aria-hidden="true">
        <h1>Picking list</h1>
        <p>{summary} · {count} picked · {new Date().toLocaleDateString()}</p>
        {warning && <p>{warning}</p>}
        {lines(true)}
      </section>, document.body)}
    </>}
  </details>;
}
