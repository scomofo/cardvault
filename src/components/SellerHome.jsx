import { useMemo, useState } from "react";
import { useData } from "../lib/DataContext";
import { deriveSellerWorkflow, orderContents } from "../lib/sellerWorkflow";
import VaultOverview from "./VaultOverview";
import { IconChevron, Skeleton } from "./Icons";
import DraftPreparation from "./DraftPreparation";
import PickingList from "./PickingList";
import "../styles/seller.css";

const GROUPS = {
  prepare: { label: "Prepare cards", description: "Review prices and create drafts in one batch." },
  drafts: { label: "Review drafts", description: "These listings have not been confirmed live. Open a draft to review and publish." },
  live: { label: "Live listings", description: "Publication confirmed by a marketplace. Check the account sync in Sales for new orders." },
  ship: { label: "Pack & ship", description: "Paid orders, oldest first. Prepare postage and confirm dispatch after carrier handoff." },
  review: { label: "Check publication", description: "Open these listings and check the marketplace before retrying publication." },
  handoff: { label: "Handoffs", description: "Review and submit these consignments from Sales." },
  publishing: { label: "Publishing", description: "Publication is in progress. Check the listing before attempting another publish." },
  heldOrders: { label: "Orders on hold", description: "Check these orders on eBay. Cancelled, refunded or unmatched orders cannot be shipped." },
  awaitingPayment: { label: "Awaiting payment", description: "These orders are waiting for payment before shipping." },
};

export default function SellerHome({ onNavigate }) {
  const { catalog, listings, orders, sales, loading, useServer } = useData();
  const contents = useMemo(() => orderContents(sales, catalog), [sales, catalog]);
  const workflow = useMemo(() => deriveSellerWorkflow({ catalog, listings, orders }), [catalog, listings, orders]);
  const [selectedGroup, setSelectedGroup] = useState(null);
  const group = selectedGroup || workflow.nextGroup;
  const [index, setIndex] = useState(0);
  const rows = workflow[group];
  const start = Math.min(index, Math.max(0, Math.floor((rows.length - 1) / 40) * 40));
  const select = (key) => { setIndex(0); setSelectedGroup(key); };
  const openRecord = (record) => onNavigate({ view: "sales", focus: { type: ["ship", "awaitingPayment", "heldOrders"].includes(group) ? "order" : "listing", id: record.id } });

  return <section className="seller-home" aria-label="Selling workspace">
    <VaultOverview catalog={catalog} onNavigate={onNavigate} />
    <div className="seller-heading">
      <h2>Sales desk</h2>
      <button className="btn btn-ghost" onClick={() => onNavigate("settings")}>Selling setup</button>
    </div>
    {loading ? <Skeleton h={120} /> : <>
      <div className="seller-stages" aria-label="Selling tasks">
        {["prepare", "drafts", "live", "ship"].map((key) => <button key={key} aria-pressed={group === key} className={`seller-stage ${group === key ? "is-selected" : ""}`} onClick={() => select(key)}>
          <strong>{workflow[key].length.toLocaleString()}</strong><span>{GROUPS[key].label}</span>
        </button>)}
      </div>
      <div className="seller-exceptions">
        {["review", "handoff", "publishing", "awaitingPayment", "heldOrders"].filter((key) => workflow[key].length).map((key) => <button className="btn btn-outline" aria-pressed={group === key} key={key} onClick={() => select(key)}>{GROUPS[key].label} · {workflow[key].length}</button>)}
      </div>
      <div className="card seller-work">
        <h2>{GROUPS[group].label}</h2>
        {group === "prepare" ? <DraftPreparation cards={rows} onNavigate={onNavigate} onWorkStarted={() => setSelectedGroup("prepare")} /> : <>
          <p>{GROUPS[group].description}</p>
          {group === "ship" && <PickingList orders={orders} sales={sales} catalog={catalog} stale={!useServer} />}
          {rows.length === 0 && <p className="seller-note">Nothing waiting here.</p>}
          {rows.length > 40 && <div className="seller-pager">
            <span>{start + 1}–{Math.min(start + 40, rows.length)} of {rows.length}</span>
            <button className="btn btn-outline" disabled={!start} onClick={() => setIndex(start - 40)}>Previous</button>
            <button className="btn btn-outline" disabled={start + 40 >= rows.length} onClick={() => setIndex(start + 40)}>Next</button>
          </div>}
          {rows.slice(start, start + 40).map((record) => <button className="seller-task" key={record.id} onClick={() => openRecord(record)}>
            <span><strong>{contents.get(record.id)?.length > 1 ? `${contents.get(record.id).length} cards · ${record.externalOrderId || "One parcel"}` : record.cardName || record.card_name || "Open record"}</strong>
              <span className="seller-note">{[record.platform, record.storageLocation && `Pick from ${record.storageLocation}`, record.soldAt && new Date(record.soldAt).toLocaleDateString()].filter(Boolean).join(" · ")}</span>
            </span><IconChevron size={18} />
          </button>)}
        </>}
      </div>
    </>}
  </section>;
}
