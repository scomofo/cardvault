import { useState } from "react";
import { useData } from "../lib/DataContext";
import { useToast } from "./Toast";
import { CONDITIONS, TYPES } from "../lib/constants";
import { conditionLabel } from "../lib/batchDraft";
import { checkImageQuality, saveImage } from "../lib/storage";
import { imagesAPI, itemsAPI } from "../lib/api";
import { computeDHash } from "../lib/phash";
import { prepareImageForAi } from "../lib/imageForAi";
import { photoDataUrl } from "../lib/collectionPhotos";
import { bulkLocationPatch, canChangeIdentity, editModel, editPatch, gradeFields, identityFields, locationFields } from "../lib/collectionEditor";
import { catalogStatus } from "../lib/valuation";

export function useSaveCard() {
  const { setCatalog, useServer, flushSync, hydrateCollections } = useData();
  const toast = useToast();
  return async (card, patch) => {
    if (!Object.keys(patch).length) return;
    if (useServer) {
      const state = await flushSync();
      if (state.pendingCount) throw new Error("Finish syncing before saving changes.");
      const response = await itemsAPI.update(card.id, { name: card.name, ...patch, expectedUpdatedAt: card.updatedAt });
      hydrateCollections({ catalog: [response] }, { merge: true });
      toast.success("Card saved");
    } else {
      setCatalog((previous) => previous.map((row) => row.id === card.id ? { ...row, ...patch } : row));
      if ((await flushSync()).storageError) throw new Error("Device storage full. Keep this page open and back up your cards.");
      toast.info("Saved on this device. Reconnect to sync.");
    }
  };
}

function Fields({ fields, values, change }) {
  return fields.map(([field, label]) => <label key={field}>{label}
    <input className="inp" required={field === "name"} maxLength={field === "name" ? 300 : 500}
      value={values[field]} onChange={(e) => change(field, e.target.value)} />
  </label>);
}

export function BulkMove({ selected, onDone }) {
  const { setCatalog, catalog, hydrateCollections, useServer, flushSync } = useData();
  const [values, setValues] = useState({ binder: "", storageLocation: "", acquisitionDate: "", acquisitionSource: "", costBasis: "" });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const move = async (event) => {
    event.preventDefault();
    try {
      const patch = bulkLocationPatch(values);
      if (!window.confirm(`Update ${selected.size} cards? These details apply to each selected copy.
${Object.entries(patch).filter(([key]) => key !== "costBasisKnown").map(([key, value]) => key + " · " + value).join("\n")}`)) return;
      setBusy(true);
      if (useServer) {
        if ((await flushSync()).pendingCount) throw new Error("Finish syncing before bulk edits.");
        const copies = catalog.filter((row) => selected.has(row.id)).map(({ id, updatedAt }) => ({ id, updatedAt }));
        if (copies.length !== selected.size) throw new Error("A card was removed. Select the cards again.");
        const updated = await itemsAPI.bulkEdit(copies, patch);
        hydrateCollections({ catalog: updated }, { merge: true });
        toast.success(`Updated ${updated.length} cards`);
      } else {
        if (selected.size > 20) throw new Error("Edit up to 20 cards at a time while offline.");
        setCatalog((current) => current.map((card) => selected.has(card.id) && catalogStatus(card) !== "sold" ? { ...card, ...patch } : card));
        const result = await flushSync();
        if (result.storageError) throw new Error("Device storage full. Check sync before leaving.");
        toast.info("Saved on this device. Reconnect to sync.");
      }
      onDone();
    } catch (error) { toast.error(error.message); }
    finally { setBusy(false); }
  };
  return <form className="card collection-form" onSubmit={move}>
    <strong>Edit {selected.size} selected cards</strong>
    <p>Blank fields stay unchanged. Selections include other pages and filters.</p>
    <div className="collection-fields">
      <Fields fields={[...locationFields, ["acquisitionSource", "Acquired from"]]} values={values} change={(key, value) => setValues({ ...values, [key]: value })} />
      <label>Acquisition date<input className="inp" type="date" value={values.acquisitionDate}
        onChange={(event) => setValues({ ...values, acquisitionDate: event.target.value })} /></label>
      <label>Cost per card (CAD)<input type="number" className="inp" min="0" step=".01" value={values.costBasis}
        onChange={(event) => setValues({ ...values, costBasis: event.target.value })} /></label>
    </div>
    <div className="collection-actions"><button disabled={busy} className="btn btn-primary">Apply changes</button>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={onDone}>Clear selection</button></div>
  </form>;
}

export default function CollectionEditor({ card, images, close }) {
  const { listings, useServer } = useData();
  const [values, setValues] = useState(() => editModel(card));
  const [photos, setPhotos] = useState({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = useSaveCard();
  const change = (field, value) => setValues((prior) => ({ ...prior, [field]: value }));
  const locked = !canChangeIdentity(card, listings);
  const replace = async (side, file) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error("Use a JPEG, PNG or WebP up to 8 MB.");
      const data = await prepareImageForAi(await photoDataUrl(file));
      const quality = await checkImageQuality(data);
      if (!quality.ok) throw new Error(quality.warning);
      setPhotos((prior) => ({ ...prior, [side]: data }));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const patch = editPatch(card, values);
      for (const [side, data] of Object.entries(photos)) {
        const id = `photo_${crypto.randomUUID()}`;
        await saveImage(id, data);
        if (useServer) await imagesAPI.upload(id, data, { onlyIfMissing: true });
        patch[side + "ImgId"] = id;
        if (side === "front") {
          patch.frontImgPhash = await computeDHash(data);
          Object.assign(patch, { cvProcessed: 0, cvCenteringScore: null, cvCenteringLr: null, cvCenteringTb: null });
        }
      }
      await save(card, patch);
      close();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <form onSubmit={submit} className="card collection-form">
    <h2>Edit card</h2>
    {locked ? <p>Identity and photos are locked while this copy is listed, sold or reserved.</p> :
      <p>Changing the identity, grade or condition clears its current valuation. Review any saved listing text again before publishing.</p>}
    <fieldset disabled={busy || locked}>
      <div className="collection-fields">
        {["front", "back"].map((side) => <label key={side}>
          {side === "front" ? "Front photo" : "Back photo"}
          {(photos[side] || images[side]) && <img src={photos[side] || images[side]} alt={side} />}
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => replace(side, e.target.files[0])} />
        </label>)}
        <Fields fields={identityFields} values={values} change={change} />
        <label>Card type<select className="inp" value={values.type} onChange={(e) => change("type", e.target.value)}>
          {TYPES.map(({ v, l }) => <option value={v} key={v}>{l}</option>)}</select></label>
        <label>Inspected condition<select className="inp" value={values.condition} onChange={(e) => change("condition", e.target.value)}>
          <option value="">Uninspected</option>
          {CONDITIONS.map(({ v }) => <option key={v} value={v}>{conditionLabel(v)}</option>)}</select></label>
      </div>
      <h3>Professional grading</h3><p>Leave blank for raw cards.</p>
      <div className="collection-fields"><Fields fields={gradeFields} values={values} change={change} /></div>
    </fieldset>
    <fieldset disabled={busy}>
      <h3>Storage and acquisition</h3>
      <div className="collection-fields">
        <Fields fields={locationFields} values={values} change={change} />
        <label>Cost (CAD)<input className="inp" type="number" step=".01" min="0" value={values.costBasis}
          placeholder="Unknown" onChange={(e) => change("costBasis", e.target.value)} /></label>
        <label>Acquired<input type="date" className="inp" value={values.acquisitionDate} onChange={(e) => change("acquisitionDate", e.target.value)} /></label>
        <Fields fields={[[ "acquisitionSource", "Acquired from" ]]} values={values} change={change} />
        <label>Notes<textarea className="inp" maxLength={10000} value={values.notes} onChange={(e) => change("notes", e.target.value)} /></label>
      </div>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <div className="collection-actions"><button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}
