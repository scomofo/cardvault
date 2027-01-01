import { useState } from "react";
import { fmtShort, uid } from "../../lib/utils";
import { conditionLabel } from "../../lib/batchDraft";
import BatchPhoto from "./BatchPhoto";

export default function GroupSale({ draft, disabled, onSale }) {
  const lot = draft.kind === "lot";
  const [ids, setIds] = useState(() => lot ? draft.items.map((card) => card.id) : []);
  const [orderId] = useState(() => "group_" + uid());
  const [fields, setFields] = useState({ price: "", shipping: "", fees: "", buyer: "", postalCode: "" });
  const [confirmed, setConfirmed] = useState(false);
  const edit = (key) => (event) => {
    setConfirmed(false);
    setFields({ ...fields, [key]: event.target.value });
  };
  const amounts = ["price", "shipping", "fees"];
  const ready = ids.length > 0 && +fields.price > 0 && amounts.every((key) => fields[key] !== "" && +fields[key] >= 0 &&
    +fields[key] <= 1000000 && Math.round(fields[key] * 100) / 100 === +fields[key]);
  const submit = () => onSale(draft.id, { orderId, itemIds: ids, confirmed, ...fields,
    price: +fields.price, shipping: +fields.shipping, fees: +fields.fees });
  return <fieldset className="batch-fields" disabled={disabled}>
    <legend>{lot ? "All cards sell together" : "Select each physical copy sold"}</legend>
    <div className="batch-transfer-list">{draft.items.map((card) => <div key={card.id}>
      <input type="checkbox" aria-label={"Sold copy " + card.id} checked={ids.includes(card.id)} disabled={lot}
        onChange={(event) => {
          setConfirmed(false);
          setIds(event.target.checked ? [...ids, card.id] : ids.filter((id) => id !== card.id));
        }} />
      <span><BatchPhoto imageId={card.frontImgId} alt="Front" /> <BatchPhoto imageId={card.backImgId} alt="Back" /></span>
      <span>{card.year} {card.set} {card.name} #{card.number} · {conditionLabel(card.condition)}<small>{card.storageLocation || card.binder || "No location"} · {card.id}</small></span>
    </div>)}</div>
    <p className="batch-help">Record a paid sale outside marketplace sync. One parcel covers all selected copies. The card total is split equally across copies. Enter actual postage in Sales when shipping.</p>
    <div className="batch-form-grid">
      {amounts.map((key, i) => <label key={key}>{["All cards sold", "Buyer shipping", "Total fees"][i]} (CAD)
        <input className="inp" type="number" min={i === 0 ? "0.01" : "0"} step="0.01" value={fields[key]} onChange={edit(key)} /></label>)}
      <label>Buyer (optional)<input className="inp" value={fields.buyer} maxLength={200} onChange={edit("buyer")} /></label>
      <label>Postal code (optional)<input className="inp" value={fields.postalCode} maxLength={20} onChange={edit("postalCode")} /></label>
    </div>
    {ready && <p>Payout before postage · {fmtShort(+fields.price + +fields.shipping - +fields.fees)} CAD</p>}
    <label className="batch-check"><input type="checkbox" disabled={!ready} checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
      I verified payment and fees for these {ids.length} cards and adjusted any external listings.</label>
    <button className="btn btn-primary" disabled={!ready || !confirmed} onClick={submit}>Record paid group sale</button>
  </fieldset>;
}
