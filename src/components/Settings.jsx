import { useMemo, useRef, useState, useEffect } from "react";
import { useToast } from "./Toast";
import { useData } from "../lib/DataContext";
import { fmtShort } from "../lib/utils";
import {
  itemsAPI, ordersAPI, automationAPI, marketplacesAPI, feeModelsAPI, listingTemplatesAPI, imagesAPI, migrateAPI,
  settingsAPI,
} from "../lib/api";
import { PLATFORMS, PLATFORM_FEES } from "../lib/constants";
import { clearFeeModelCache } from "../hooks/useFeeModels";
import { createBackupPayload, missingBackupRecords, normalizeBackupState } from "../lib/backupState";
import { summarizeCatalog } from "../lib/valuation";
import { saleSummary } from "../lib/salesViewState";
import { genSalesCSV } from "../lib/exports";
import { collectBackupImages, restorePhotos, validateRestore } from "../lib/collectionPhotos";
import { clearAppData, clearAllImages, exportAllImages, importAllImages, loadImage } from "../lib/storage";
import { IconDownload, IconUpload, IconTrash, IconBarChart, IconCheck, IconZap, IconPlus, Spinner } from "./Icons";

import ServerBackups from "./settings/ServerBackups";
import ReferenceChecklists from "./settings/ReferenceChecklists";
import ApiKeySection from "./settings/ApiKeySection";
import EbayConnectionSection from "./settings/EbayConnectionSection";
import ShippingProviderConnectionsSection from "./settings/ShippingProviderConnectionsSection";

function MacAppSection() {
  const isMacApp = typeof window !== "undefined" && window.cardvault?.platform === "darwin";
  const toast = useToast();
  const [autostartCv, setAutostartCv] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!isMacApp) return;
    let active = true;
    settingsAPI.get()
      .then((settings) => {
        if (!active) return;
        setAutostartCv(settings?.cv_service_autostart === "true");
        setLoaded(true);
      })
      .catch(() => active && setLoaded(true));
    return () => { active = false; };
  }, [isMacApp]);

  const updateAutostart = async (next) => {
    setAutostartCv(next);
    try {
      await settingsAPI.update({ cv_service_autostart: next ? "true" : "false" });
      toast.success(next ? "Card detection will auto-start with CardVault" : "Auto-start disabled");
    } catch (e) {
      setAutostartCv(!next);
      toast.error(`Failed to save: ${e.message || e}`);
    }
  };

  if (!isMacApp) return null;

  return (
    <div className="card mb-12">
      <div className="lbl">Mac App</div>
      <label className="flex items-center gap-8 mt-8" style={{ cursor: loaded ? "pointer" : "wait" }}>
        <input
          type="checkbox"
          checked={autostartCv}
          disabled={!loaded}
          onChange={(e) => updateAutostart(e.target.checked)}
        />
        <span>Auto-start card detection service when CardVault opens</span>
      </label>
      <div className="text-xxs text-dim mt-4">
        Spawns the local Python CV service on port 8000. Requires <code>python3</code> on your Mac.
      </div>
    </div>
  );
}

const HANDOFF_MARKETPLACES = new Set(["comc", "consignment"]);

function cloneDefaultMarketplaceConnection() {
  return {
    marketplace: "ebay",
    accountLabel: "",
    shopName: "",
    accessToken: "",
    metadata: {
      handoffSubmissionUrl: "",
      handoffStatusUrl: "",
      apiKeyHeader: "Authorization",
      apiKeyPrefix: "Bearer ",
      handoffSubmissionTimeoutMs: 10000,
      handoffStatusTimeoutMs: 10000,
    },
  };
}

function isHandoffConnection(conn) {
  return HANDOFF_MARKETPLACES.has(String(conn.marketplace || "").toLowerCase());
}

function MarketplaceConnectionsSection() {
  const toast = useToast();
  const [connections, setConnections] = useState([]);
  const [marketplaces, setMarketplaces] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [newConn, setNewConn] = useState(cloneDefaultMarketplaceConnection);
  const [saving, setSaving] = useState(false);
  const [testingMarketplaceId, setTestingMarketplaceId] = useState(null);
  const isHandoffMarketplace = HANDOFF_MARKETPLACES.has(String(newConn.marketplace).toLowerCase());

  useEffect(() => {
    Promise.all([
      marketplacesAPI.list().catch(() => []),
      marketplacesAPI.connections().catch(() => []),
    ]).then(([mp, conn]) => {
      setMarketplaces(Array.isArray(mp) ? mp : []);
      setConnections(Array.isArray(conn) ? conn : []);
      setLoading(false);
    });
  }, []);

  const updateMarketplaceMetadata = (updates) => {
    setNewConn((current) => ({
      ...current,
      metadata: { ...current.metadata, ...updates },
    }));
  };

  const saveConnection = async () => {
    if (!newConn.marketplace) return;
    setSaving(true);
    try {
      const connectionPayload = {
        marketplace: newConn.marketplace,
        accountLabel: newConn.accountLabel,
        shopName: newConn.shopName,
      };
      if (isHandoffMarketplace) connectionPayload.metadata = newConn.metadata;
      if (isHandoffMarketplace && newConn.accessToken) connectionPayload.accessToken = newConn.accessToken;
      const result = await marketplacesAPI.connect(connectionPayload);
      setConnections((p) => [...p, result]);
      setShowAdd(false);
      setNewConn(cloneDefaultMarketplaceConnection());
      toast.success("Marketplace connection saved");
    } catch (e) {
      toast.error(e.message || "Failed to connect");
    }
    setSaving(false);
  };

  const testConnection = async (conn) => {
    setTestingMarketplaceId(conn.id);
    try {
      const result = await marketplacesAPI.testConnection(conn.id, {
        listingId: "connection-test",
        submissionReference: "connection-test",
      });
      setConnections((current) => current.map((entry) => (
        entry.id === conn.id ? { ...entry, authStatus: result.authStatus || "connected" } : entry
      )));
      const checked = Object.values(result.endpointValidation || {}).filter((entry) => entry.attempted).length;
      toast.success(`Partner validation ready: ${checked} endpoint${checked === 1 ? "" : "s"} checked`);
    } catch (error) {
      toast.error(error.message || "Partner validation failed");
    } finally {
      setTestingMarketplaceId(null);
    }
  };

  return (
    <div className="card mb-12">
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-8">
          <IconBarChart size={16} style={{ color: "var(--acc)" }} />
          <div className="lbl" style={{ margin: 0 }}>Marketplace Connections</div>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setShowAdd(!showAdd)}>
          <IconPlus size={12} /> Add
        </button>
      </div>

      {loading ? (
        <div className="text-xs text-dim">Loading...</div>
      ) : connections.length === 0 ? (
        <div className="text-xs text-dim">No marketplace connection metadata saved yet.</div>
      ) : (
        connections.map((conn, i) => (
          <div key={conn.id || i} className="flex justify-between items-center mt-6" style={{ padding: "8px 12px", background: "var(--s3)", borderRadius: "var(--radius)" }}>
            <div>
              <span className="text-xs fw-700" style={{ textTransform: "capitalize" }}>{conn.marketplace}</span>
              {conn.accountLabel && <span className="text-xxs text-dim ml-8">{conn.accountLabel}</span>}
            </div>
            <div className="flex items-center gap-8">
              <span className={`badge ${conn.authStatus === "connected" ? "badge-grn" : "badge-dim"}`}>
                <IconCheck size={10} /> {conn.authStatus || "configured"}
              </span>
              {isHandoffConnection(conn) && (
                <button className="btn btn-outline btn-sm" onClick={() => testConnection(conn)} disabled={testingMarketplaceId === conn.id}>
                  {testingMarketplaceId === conn.id ? <Spinner size={12} /> : <IconCheck size={12} />} Test
                </button>
              )}
            </div>
          </div>
        ))
      )}

      {showAdd && (
        <div className="fade mt-10" style={{ padding: 12, background: "var(--acc-bg)", borderRadius: "var(--radius)", border: "1px solid var(--acc-brd)" }}>
          <div className="text-xxs text-dim mb-8">
            Save partner account metadata for publishing, exports, and external handoff submission workflows.
          </div>
          <div className="form-grid mt-4">
            <label className="fld">
              <span className="text-xxs text-dim">Marketplace</span>
              <select className="inp" value={newConn.marketplace} onChange={(e) => setNewConn((p) => ({ ...p, marketplace: e.target.value }))}>
                {(marketplaces.length > 0 ? marketplaces : ["ebay", "comc", "shopify"]).map((mp) => (
                  <option key={typeof mp === "string" ? mp : mp.name} value={typeof mp === "string" ? mp : mp.name}>
                    {(typeof mp === "string" ? mp : mp.name).toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            <label className="fld">
              <span className="text-xxs text-dim">Account Label</span>
              <input className="inp" placeholder="Storefront label" value={newConn.accountLabel} onChange={(e) => setNewConn((p) => ({ ...p, accountLabel: e.target.value }))} />
            </label>
            <label className="fld">
              <span className="text-xxs text-dim">Shop Name (optional)</span>
              <input className="inp" placeholder="my-store" value={newConn.shopName} onChange={(e) => setNewConn((p) => ({ ...p, shopName: e.target.value }))} />
            </label>
            {isHandoffMarketplace && (
              <>
                <label className="fld">
                  <span className="text-xxs text-dim">Access Token</span>
                  <input className="inp" type="password" value={newConn.accessToken} onChange={(e) => setNewConn((p) => ({ ...p, accessToken: e.target.value }))} placeholder="Partner API token" autoComplete="off" />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Handoff Submission URL</span>
                  <input className="inp" value={newConn.metadata.handoffSubmissionUrl} onChange={(e) => updateMarketplaceMetadata({ handoffSubmissionUrl: e.target.value })} placeholder="https://partner.example/handoffs/{listingId}" />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Handoff Status URL</span>
                  <input className="inp" value={newConn.metadata.handoffStatusUrl} onChange={(e) => updateMarketplaceMetadata({ handoffStatusUrl: e.target.value })} placeholder="https://partner.example/handoffs/{listingId}/status" />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Auth Header</span>
                  <input className="inp" value={newConn.metadata.apiKeyHeader} onChange={(e) => updateMarketplaceMetadata({ apiKeyHeader: e.target.value })} placeholder="Authorization" />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Auth Prefix</span>
                  <input className="inp" value={newConn.metadata.apiKeyPrefix} onChange={(e) => updateMarketplaceMetadata({ apiKeyPrefix: e.target.value })} placeholder="Bearer " />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Submission Timeout (ms)</span>
                  <input className="inp" type="number" min="1" step="100" value={newConn.metadata.handoffSubmissionTimeoutMs} onChange={(e) => updateMarketplaceMetadata({ handoffSubmissionTimeoutMs: e.target.value === "" ? "" : Number(e.target.value) })} />
                </label>
                <label className="fld">
                  <span className="text-xxs text-dim">Status Timeout (ms)</span>
                  <input className="inp" type="number" min="1" step="100" value={newConn.metadata.handoffStatusTimeoutMs} onChange={(e) => updateMarketplaceMetadata({ handoffStatusTimeoutMs: e.target.value === "" ? "" : Number(e.target.value) })} />
                </label>
              </>
            )}
          </div>
          <div className="flex gap-8 mt-8">
            <button className="btn btn-primary btn-sm" onClick={saveConnection} disabled={saving}>
              {saving ? <Spinner size={12} /> : <IconCheck size={12} />} Save Connection
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowAdd(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}


function FeeModelsSection() {
  const toast = useToast();
  const { useServer } = useData();
  const [rates, setRates] = useState({ ...PLATFORM_FEES });
  const [customRates, setCustomRates] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!useServer) return;
    let cancelled = false;
    feeModelsAPI
      .list()
      .then((rows) => {
        if (cancelled) return;
        const next = {};
        for (const row of rows || []) next[row.platform] = Number(row.feeRate) || 0;
        setCustomRates(next);
        setRates({ ...PLATFORM_FEES, ...next });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [useServer]);

  const save = async () => {
    if (!useServer) return;
    setSaving(true);
    try {
      const saved = {};
      for (const [platform, rate] of Object.entries(rates)) {
        const feeRate = Math.max(0, Math.min(1, Number(rate) || 0));
        const row = await feeModelsAPI.upsert(platform, { feeRate });
        saved[row.platform] = row.feeRate;
      }
      setCustomRates(saved);
      clearFeeModelCache();
      toast.success("Fee models saved");
    } catch (error) {
      toast.error(`Fee model save failed: ${error.message}`);
    } finally {
      setSaving(false);
    }
  };

  const reset = async (platform) => {
    try {
      await feeModelsAPI.delete(platform);
      setCustomRates((current) => {
        const next = { ...current };
        delete next[platform];
        return next;
      });
      setRates((current) => ({ ...current, [platform]: PLATFORM_FEES[platform] || 0 }));
      clearFeeModelCache();
    } catch (error) {
      toast.error(`Fee model reset failed: ${error.message}`);
    }
  };

  return (
    <div className="card mb-12">
      <div className="lbl">Platform Fee Models</div>
      {PLATFORMS.map(({ v, l }) => {
        const pct = ((rates[v] ?? PLATFORM_FEES[v] ?? 0) * 100);
        const isCustom = v in customRates;
        return (
          <div key={v} className="flex items-center gap-8 flex-wrap mt-8">
            <span className="text-xs fw-700" style={{ minWidth: 94 }}>{l}</span>
            <input
              className="inp"
              type="number"
              step="0.01"
              min="0"
              max="100"
              style={{ maxWidth: 96 }}
              value={Number.isFinite(pct) ? pct.toFixed(2) : "0.00"}
              onChange={(e) => setRates((current) => ({ ...current, [v]: (Number(e.target.value) || 0) / 100 }))}
            />
            <span className="text-xs text-dim">%</span>
            {isCustom ? (
              <>
                <span className="badge badge-acc">Custom</span>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => reset(v)}>Reset</button>
              </>
            ) : (
              <span className="badge badge-dim">Default</span>
            )}
          </div>
        );
      })}
      {useServer ? (
        <button className="btn btn-primary btn-sm mt-12" type="button" onClick={save} disabled={saving}>
          {saving ? <Spinner size={12} /> : <IconCheck size={12} />}
          Save Fee Models
        </button>
      ) : (
        <div className="text-xs text-dim mt-8">Server mode required</div>
      )}
    </div>
  );
}

const EMPTY_TPL = { name: "", platform: "ebay", titleFormat: "{name} {set} #{number} [{condition_short}]", descriptionTemplate: "", shippingDefault: "4.99", formatDefault: "fixed" };

function ListingTemplatesSection() {
  const toast = useToast();
  const { useServer } = useData();
  const [templates, setTemplates] = useState([]);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!useServer) return;
    listingTemplatesAPI.list().then(setTemplates).catch(() => {});
  }, [useServer]);

  const save = async () => {
    if (!editing.name?.trim()) return;
    setSaving(true);
    try {
      if (editing.id) {
        const updated = await listingTemplatesAPI.update(editing.id, editing);
        setTemplates((p) => p.map((t) => (t.id === editing.id ? updated : t)));
      } else {
        const created = await listingTemplatesAPI.create(editing);
        setTemplates((p) => [...p, created]);
      }
      setEditing(null);
      toast.success("Template saved");
    } catch (err) {
      toast.error(`Save failed: ${err.message}`);
    }
    setSaving(false);
  };

  const remove = async (id) => {
    if (!window.confirm("Delete this template?")) return;
    await listingTemplatesAPI.delete(id).catch(() => {});
    setTemplates((p) => p.filter((t) => t.id !== id));
  };

  return (
    <div className="card mb-12">
      <div className="flex justify-between items-center mb-4">
        <div className="lbl" style={{ margin: 0 }}>Listing Templates</div>
        {useServer && !editing && (
          <button className="btn btn-ghost btn-sm" onClick={() => setEditing({ ...EMPTY_TPL })}>+ New</button>
        )}
      </div>
      <div className="text-xxs text-dim mb-10">
        Saved templates auto-fill title, description, and shipping when creating listings. Tokens: {"{name} {set} {year} {number} {condition} {condition_short} {parallel}"}
      </div>

      {!useServer && <div className="text-xxs text-dim">Server mode required.</div>}

      {templates.length === 0 && useServer && !editing && (
        <div className="text-xs text-dim">No templates yet. Click + New to create one.</div>
      )}

      {templates.map((t) => (
        <div key={t.id} className="flex items-center gap-8 mt-8 pb-8" style={{ borderBottom: "1px solid var(--brd)" }}>
          <div className="flex-1">
            <div className="text-xs fw-700">{t.name}</div>
            <div className="text-xxs text-dim">{t.platform} · {t.titleFormat}</div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => setEditing({ ...t })}>Edit</button>
          <button className="btn btn-ghost btn-sm" style={{ color: "var(--red)" }} onClick={() => remove(t.id)}>Delete</button>
        </div>
      ))}

      {editing && (
        <div className="fade mt-10" style={{ padding: 14, background: "var(--acc-bg)", borderRadius: "var(--radius)", border: "1px solid var(--acc-brd)" }}>
          <div className="form-grid mb-8">
            <label className="fld">
              <span className="text-xxs text-dim">Template name</span>
              <input className="inp" value={editing.name} onChange={(e) => setEditing((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. eBay Sports Standard" />
            </label>
            <label className="fld">
              <span className="text-xxs text-dim">Platform</span>
              <select className="inp" value={editing.platform} onChange={(e) => setEditing((p) => ({ ...p, platform: e.target.value }))}>
                {PLATFORMS.map(({ v, l }) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>
          <label className="fld mb-8">
            <span className="text-xxs text-dim">Title format</span>
            <input className="inp" value={editing.titleFormat} onChange={(e) => setEditing((p) => ({ ...p, titleFormat: e.target.value }))} placeholder="{name} {set} #{number} [{condition_short}]" />
          </label>
          <label className="fld mb-8">
            <span className="text-xxs text-dim">Description template</span>
            <textarea className="inp" style={{ minHeight: 60 }} value={editing.descriptionTemplate} onChange={(e) => setEditing((p) => ({ ...p, descriptionTemplate: e.target.value }))} placeholder="Ships tracked from Canada..." />
          </label>
          <div className="form-grid mb-8">
            <label className="fld">
              <span className="text-xxs text-dim">Default shipping $</span>
              <input className="inp" type="number" step="0.01" value={editing.shippingDefault} onChange={(e) => setEditing((p) => ({ ...p, shippingDefault: e.target.value }))} />
            </label>
            <label className="fld">
              <span className="text-xxs text-dim">Format</span>
              <select className="inp" value={editing.formatDefault} onChange={(e) => setEditing((p) => ({ ...p, formatDefault: e.target.value }))}>
                <option value="fixed">Fixed price</option>
                <option value="auction">Auction</option>
              </select>
            </label>
          </div>
          <div className="flex gap-8">
            <button className="btn btn-primary btn-sm" onClick={save} disabled={saving || !editing.name?.trim()}>
              {saving ? "..." : "Save Template"}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Settings() {
  const {
    catalog, setCatalog, sales, setSales, orders, setOrders, listings, setListings, purchases, setPurchases, trades, setTrades,
    watchlist, setWatchlist, gradings, setGradings,
    userName, setUserName, shipFrom, setShipFrom, useServer, flushSync, hydrateCollections,
  } = useData();
  const toast = useToast();
  const restoreRef = useRef(null);
  const [transferring, setTransferring] = useState(false);

  const statement = useMemo(() => saleSummary(sales, orders), [sales, orders]);
  const totalVal = useMemo(() => summarizeCatalog(catalog).value, [catalog]);
  const totalCost = useMemo(() => catalog.reduce((s, c) => s + (parseFloat(c.costBasis) || 0), 0), [catalog]);
  const tradeBalance = useMemo(() => trades.reduce((s, t) => s + (parseFloat(t.receivedValue) || 0) - (parseFloat(t.gaveValue) || 0), 0), [trades]);
  const [refreshingPricing, setRefreshingPricing] = useState(false);
  const [lastPricingRefresh, setLastPricingRefresh] = useState(null);

  const refreshAllPricing = async () => {
    if (refreshingPricing) return;
    setRefreshingPricing(true);
    try {
      if (!useServer || (await flushSync()).pendingCount) throw new Error("Finish syncing your cards before refreshing.");
      const summary = await automationAPI.refreshAllPricing();
      if (summary.refreshed > 0) hydrateCollections({ catalog: await itemsAPI.list() });
      setLastPricingRefresh(summary);
      if (summary.failed > 0) {
        toast.error(`Refreshed ${summary.refreshed}/${summary.total} - ${summary.failed} failed`);
      } else if (summary.total === 0) {
        toast.info("No owned cards to refresh");
      } else {
        toast.info(`${summary.refreshed} new results · ${summary.cached} cached · ${summary.unavailable} unavailable`);
      }
    } catch (error) {
      toast.error(`Pricing refresh failed: ${error.message || "unknown error"}`);
    } finally {
      setRefreshingPricing(false);
    }
  };

  const clearAll = async () => {
    if (sales.length || orders.length) {
      toast.error("Keep this vault for its order and sale history.");
      return;
    }
    const scope = useServer ? "on this server and device" : "on this device only";
    if (!window.confirm("Clear your collection and profile " + scope + "? This also removes unsent batches and checklists from this browser. This cannot be undone.")) return;
    setTransferring(true);
    let cleared = false;
    try {
      const status = await flushSync();
      if (status.pendingCount || status.storageError) throw new Error("Resolve pending changes first.");
      if (useServer) {
        const records = { catalog: catalog.map(card => JSON.stringify([card.id, card.updatedAt])) };
        for (const [key, rows] of Object.entries({ listings, purchases, trades, watchlist, gradings })) {
          records[key] = rows.map(row => row.id);
        }
        await migrateAPI.reset(records);
        cleared = true;
      }
      hydrateCollections({ catalog: [], sales: [], orders: [], listings: [], purchases: [], trades: [], watchlist: [], gradings: [] });
      await flushSync();
      await clearAllImages();
      clearAppData();
      window.location.reload();
    } catch (error) {
      toast.error((cleared ? "Server cleared. Device cleanup failed. " : "Reset stopped. ") + error.message);
    } finally { setTransferring(false); }
  };

  const backupData = async () => {
    setTransferring(true);
    try {
      const images = await collectBackupImages(catalog, await exportAllImages(), useServer ? imagesAPI : null);
      const data = createBackupPayload({
        catalog, sales, orders, listings, purchases, trades, watchlist, gradings, userName, shipFrom, images,
      });
      const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cardvault-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("Backup downloaded");
    } catch (error) {
      toast.error(`Backup failed. ${error.message}`);
    } finally { setTransferring(false); }
  };

  const restoreData = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setTransferring(true);
    try {
      const data = JSON.parse(await file.text());
      validateRestore(data);
      const normalized = normalizeBackupState(data);
      const { userName: name, shipFrom: address, images: _images, ...records } = normalized;
      const status = await flushSync();
      if (status.pendingCount || status.storageError) throw new Error("Resolve pending changes before restoring a backup.");
      const current = { catalog, sales, orders, listings, purchases, trades, watchlist, gradings };
      const empty = Object.values(current).every((list) => !list.length);
      const additions = missingBackupRecords(records, current);
      if (!useServer && additions.sales.some((sale) => sale.orderId)) {
        throw new Error("Connect to the server to restore linked sales and orders together.");
      }
      const prompt = empty ? `Restore ${records.catalog.length} cards and their records?`
        : `Restore ${additions.catalog.length} missing cards and other missing records? Existing records and profile settings will stay unchanged.`;
      if (!window.confirm(prompt)) return;
      await restorePhotos(normalized, useServer ? imagesAPI : null, importAllImages, loadImage);
      if (useServer) {
        // Each row must be inserted exactly once in the same transaction.
        // A conflicting ID created during the upload rolls back the restore.
        const options = empty ? { userName: name, shipFrom: address, restoreEmpty: true } : { restoreMissing: true };
        await migrateAPI.send({ ...additions, ...options });
        if (additions.orders.length) additions.orders = await ordersAPI.list();
        hydrateCollections(additions, { merge: true });
      } else {
        const setters = { purchases: setPurchases, catalog: setCatalog, listings: setListings, sales: setSales,
          orders: setOrders, trades: setTrades, watchlist: setWatchlist, gradings: setGradings };
        for (const [key, setRows] of Object.entries(setters)) {
          if (additions[key].length) setRows((prior) => [...prior, ...additions[key]]);
        }
      }
      if (empty) { setUserName(name); setShipFrom(address); }
      const result = await flushSync();
      if (result.storageError || (useServer && result.pendingCount)) throw new Error("Some records could not be saved. Check sync before continuing.");
      toast.success(useServer ? (empty ? "Backup restored" : "Missing records restored. Existing records kept.") : "Restored on this device. Reconnect to sync.");
    } catch (error) {
      toast.error(`Restore incomplete. ${error.message}`);
    } finally { setTransferring(false); }
  };

  const exportSalesCSV = () => {
    if (sales.length === 0) { toast.error("No sales to export"); return; }
    const csv = genSalesCSV(statement.lines);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `cardvault-sales-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
    toast.success("Sales CSV downloaded");
  };

  return (
    <div className="fade">
      <h1 className="page-title">Settings</h1>

      <ApiKeySection />
      <ReferenceChecklists />
      <EbayConnectionSection />

      <MarketplaceConnectionsSection />
      <ShippingProviderConnectionsSection />
      <MacAppSection />
      <FeeModelsSection />

      <ListingTemplatesSection />

      <div className="card mb-12">
        <div className="lbl">User Profile</div>
        <input className="inp mt-6" placeholder="Your name" value={userName} onChange={(e) => setUserName(e.target.value)} />
        <div className="text-xxs text-dim mt-4">Used for insurance reports and exports</div>
      </div>

      <div className="card mb-12">
        <div className="lbl">Return Address (for shipping)</div>
        <textarea className="inp mt-6" style={{ minHeight: 60, resize: "vertical", fontSize: 13 }}
          placeholder={"Your name\nStreet address\nCity, Province  Postal Code\nCanada"} value={shipFrom} onChange={(e) => setShipFrom(e.target.value)} />
      </div>

      <div className="card-hero mb-12">
        <div className="flex items-center gap-8 mb-10">
          <IconBarChart size={18} style={{ color: "var(--acc)" }} />
          <div className="lbl" style={{ margin: 0 }}>Collection Stats</div>
        </div>
        <div className="stat-grid">
          <div className="stat-item">
            <div className="text-xxs text-dim">Cards</div>
            <div className="fw-800" style={{ fontSize: 18 }}>{catalog.length}</div>
          </div>
          <div className="stat-item">
            <div className="text-xxs text-dim">Portfolio</div>
            <div className="gold fw-800" style={{ fontSize: 18 }}>{fmtShort(totalVal)}</div>
          </div>
          <div className="stat-item">
            <div className="text-xxs text-dim">Revenue</div>
            <div className="text-grn fw-800" style={{ fontSize: 18 }}>{fmtShort(statement.revenue)}</div>
          </div>
          <div className="stat-item">
            <div className="text-xxs text-dim">Net Profit</div>
            <div className="fw-800" style={{ fontSize: 18, color: statement.profit >= 0 ? "var(--grn)" : "var(--red)" }}>
              {statement.profit == null ? "Pending" : fmtShort(statement.profit)}
              {!!statement.waiting && <div className="text-xxs text-dim">{statement.waiting} pending</div>}
            </div>
          </div>
        </div>
        <div className="divider" />
        <div className="text-xs text-dim" style={{ lineHeight: 1.8 }}>
          Sold: {catalog.filter((c) => c.status === "sold").length} &middot; Listed: {catalog.filter((c) => c.status === "listed").length} &middot; Cost Basis: {fmtShort(totalCost)}<br />
          Trades: {trades.length} ({fmtShort(tradeBalance)} balance) &middot; Grading: {gradings.filter((g) => g.status !== "returned").length} out
        </div>
      </div>

      <div className="card mb-12">
        <div className="lbl">Sales History</div>
        {sales.length === 0 ? (
          <div className="text-xs text-dim mt-6">No sales recorded</div>
        ) : (
          <>
            <div style={{ maxHeight: 200, overflowY: "auto" }} className="mt-6">
              {statement.lines.map((s, i) => (
                <div key={i} className="flex items-center text-xxs" style={{ padding: "6px 0", borderBottom: "1px solid var(--brd)" }}>
                  <span className="flex-1 truncate">{s.cardName}</span>
                  <span className="text-grn fw-700" style={{ width: 70, textAlign: "right" }}>{fmtShort(s.salePrice)}</span>
                  <span style={{ width: 70, textAlign: "right", color: s.netProfit >= 0 ? "var(--grn)" : "var(--red)" }}>{s.netProfit == null ? "Pending" : (s.netProfit >= 0 ? "+" : "") + fmtShort(s.netProfit)}</span>
                  <span className="text-dim" style={{ width: 60, textAlign: "right" }}>{s.platform}</span>
                </div>
              ))}
            </div>
            <button className="btn btn-primary btn-sm mt-8" onClick={exportSalesCSV}><IconDownload size={12} /> Export CSV</button>
          </>
        )}
      </div>

      <div className="card mb-12">
        <div className="lbl">Pricing Data</div>
        <div className="text-xxs text-dim mt-6">
          Checks up to 500 owned cards, oldest first. Recent results are cached.
          eBay Browse returns active asking prices only. They never set portfolio values or sale recommendations.
        </div>
        <button
          className="btn btn-primary btn-sm mt-8"
          onClick={refreshAllPricing}
          disabled={!useServer || refreshingPricing}
        >
          {refreshingPricing ? <Spinner size={12} /> : <IconZap size={12} />} Refresh price references
        </button>
        {lastPricingRefresh && (
          <div className="text-xxs text-dim mt-6">
            Last run · {lastPricingRefresh.refreshed}/{lastPricingRefresh.total} new results · {lastPricingRefresh.cached} cached · {lastPricingRefresh.unavailable} unavailable
            {lastPricingRefresh.failed > 0 ? ` (${lastPricingRefresh.failed} failed)` : ""}
            {" - "}
            {(lastPricingRefresh.durationMs / 1000).toFixed(1)}s
          </div>
        )}
      </div>

      <div className="card mb-12">
        <div className="lbl">Backup & Restore</div>
        {useServer && <ServerBackups />}
        <h4>Portable collection</h4>
        <div className="flex gap-8 mt-8">
          <button className="btn btn-primary btn-sm" disabled={transferring} onClick={backupData}><IconDownload size={12} /> Backup</button>
          <button className="btn btn-outline btn-sm" disabled={transferring} onClick={() => restoreRef.current?.click()}><IconUpload size={12} /> Restore</button>
          <input ref={restoreRef} type="file" accept=".json" style={{ display: "none" }} onChange={restoreData} />
        </div>
        <div className="text-xxs text-dim mt-6">{transferring ? "Checking records and photos…" : "JSON restores saved cards, photos and included records. Inventory-only files recover cards without sale or return history. Use a full server backup for complete settlement history, marketplace links, labels and connections."}</div>
      </div>

      <div className="card" style={{ borderColor: "var(--red-brd)" }}>
        <div className="lbl" style={{ color: "var(--red)" }}>Danger Zone</div>
        <p className="text-xs text-dim mt-8">Clears this collection, profile and local work. Server photos, connections, shared checklists and backups are kept. Sales, orders or shared batches block a server reset.</p>
        <button className="btn btn-danger btn-sm mt-6" disabled={transferring} onClick={clearAll}><IconTrash size={12} /> Clear collection</button>
      </div>
    </div>
  );
}

