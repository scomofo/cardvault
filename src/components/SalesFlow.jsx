import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useToast } from "./Toast";
import { useData } from "../lib/DataContext";
import { PLATFORMS, PLATFORM_FEES } from "../lib/constants";
import { useFeeModels } from "../hooks/useFeeModels";
import { uid, fmtShort } from "../lib/utils";
import { actionQueueAPI, marketplacesAPI, ordersAPI, listingsAPI, salesAPI, automationAPI, purchasesAPI, itemsAPI } from "../lib/api";
import { importEbayPurchasesLocal, parseEbayPurchaseImport } from "../lib/ebayPurchaseImport";
import { saleSummary, buildManualSaleFulfillment, hydrateManualSale, loadServerSalesState, summarizeMarketplaceCrosspostResults, summarizeMarketplaceSyncResults } from "../lib/salesViewState";
import { applyChannelToListing, isStubChannel, summarizePublishOutcome, listingLifecycle } from "../lib/scanPublish";
import { requestNotificationPermission, canNotify, sendNotification, scheduleAuctionNotification, cancelNotificationTimer } from "../lib/notifications";
import { IconPlus, IconBell, IconUpload, IconRefresh, Spinner } from "./Icons";
import EbayExport from "./EbayExport";
import ActiveListingCard from "./ActiveListingCard";
import { EbayOrderFeed, OrderSettlement } from "./SellerOrderTools";
import { sellerAPI } from "../lib/api";
import OrderShippingActions from "./OrderShippingActions";
import PickingList from "./PickingList";
import { summarizeShippingOutcome } from "../lib/shippingOutcome";
import { orderContents, proposedListingPrice } from "../lib/sellerWorkflow";
import { buildDraftContent } from "../lib/listingContent";

const TABS = ["active", "completed", "orders", "purchases"];

export { PLATFORM_FEES };

export default function SalesFlow({ onNavigate, focus, onFocusConsumed }) {
  const toast = useToast();
  const { catalog, setCatalog, sales, orders, listings, setListings, purchases, setPurchases, useServer, hydrateCollections, flushSync, queueManualSale } = useData();
  const { getFeeRate } = useFeeModels(useServer);
  const [tab, setTab] = useState("active");
  const [highlightId, setHighlightId] = useState(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showBuy, setShowBuy] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [notifEnabled, setNotifEnabled] = useState(canNotify());
  const [actionQueue, setActionQueue] = useState([]);
  const [busyListingId, setBusyListingId] = useState(null);
  const saleSubmissionRef = useRef(new Set());
  const saleAttempts = useRef(new Map());

  const [showEbayExport, setShowEbayExport] = useState(false);

  // Inline sale confirmation (replaces window.prompt)
  const [sellingId, setSellingId] = useState(null);
  const [sellPrice, setSellPrice] = useState("");
  const [sellTracking, setSellTracking] = useState("");

  // Reprice state
  const [repricingId, setRepricingId] = useState(null);
  const [repriceVal, setRepriceVal] = useState("");

  const [newListing, setNewListing] = useState({
    cardId: "", platform: "ebay", format: "fixed", startPrice: "", buyNowPrice: "",
    auctionEndDate: "", shipping: "4.99", notes: "",
  });
  const [shippingBusy, setShippingBusy] = useState(null);
  const [environment, setEnvironment] = useState(null);

  const [addToCollection, setAddToCollection] = useState(true);
  const [importToCollection, setImportToCollection] = useState(true);
  const [importBusy, setImportBusy] = useState(false);
  const [selectedImportFile, setSelectedImportFile] = useState(null);
  const [importPreview, setImportPreview] = useState(null);
  const [newPurchase, setNewPurchase] = useState({
    name: "", set: "", platform: "ebay", price: "", shipping: "", seller: "", date: "", notes: "",
  });

  const salesByOrder = useMemo(() => {
    const groups = new Map();
    for (const sale of sales) {
      if (!groups.has(sale.orderId)) groups.set(sale.orderId, []);
      groups.get(sale.orderId).push(sale);
    }
    return groups;
  }, [sales]);
  const contents = useMemo(() => orderContents(sales, catalog), [sales, catalog]);
  const activeListings = useMemo(() => listings.filter((l) => ["active", "draft", "ready"].includes(l.status)), [listings]);
  const completedListings = useMemo(() => listings.filter((l) => l.status === "sold" || l.status === "ended"), [listings]);
  const urgentCount = useMemo(() => {
    const soon = Date.now() + 60 * 60 * 1000;
    return activeListings.filter((l) => l.format === "auction" && l.auctionEndDate && new Date(l.auctionEndDate).getTime() <= soon).length;
  }, [activeListings]);
  const unlistedCards = useMemo(() => catalog.filter((c) => c.status === "inventory" && c.listingStatus !== "group_draft" && c.name && !listings.some((l) => l.cardId === c.id && !["sold", "ended"].includes(l.status))), [catalog, listings]);

  // Record-level deep links (Next Best Action, action queue, global search):
  // switch to the tab holding the record, then highlight and scroll to it.
  // inventory_item focuses carry an intent — "list" opens the create form
  // preselected; "reprice" opens the reprice panel on the item's listing.
  const focusId = focus?.id;
  const focusType = focus?.type;
  const focusIntent = focus?.intent;
  const focusPrice = focus?.price;

  useEffect(() => {
    if (!focusId) return;
    if (focusType === "inventory_item") {
      if (focusIntent === "list") {
        const existing = listings.find((listing) => listing.cardId === focusId && !["sold", "ended"].includes(listing.status));
        if (existing) {
          setTab("active");
          setHighlightId(existing.id);
          setShowCreate(false);
        } else {
          setTab("active");
          setShowCreate(true);
          setNewListing((previous) => ({ ...previous, cardId: focusId, startPrice: proposedListingPrice(catalog.find((card) => card.id === focusId)) }));
        }
      } else {
        const listing = listings.find((l) => l.cardId === focusId && l.status === "active");
        if (listing) {
          setTab("active");
          setHighlightId(listing.id);
          if (focusIntent === "reprice") {
            setRepricingId(listing.id);
            setRepriceVal(String(focusPrice ?? listing.startPrice ?? ""));
            setSellingId(null);
          }
        }
      }
      onFocusConsumed?.();
      return;
    }
    const targetTab =
      focusType === "order" ? "orders"
        : focusType === "purchase" ? "purchases"
        : focusType === "listing" || focusType === "sale"
          ? (listings.find((l) => l.id === focusId && ["active", "draft", "ready"].includes(l.status)) ? "active" : "completed")
          : null;
    if (targetTab) {
      setTab(targetTab);
      setHighlightId(focusId);
    }
    onFocusConsumed?.();
  }, [focusId, focusType, focusIntent, focusPrice, catalog, listings, onFocusConsumed]);

  useEffect(() => {
    if (!highlightId) return;
    document.getElementById(`sf-rec-${highlightId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = setTimeout(() => setHighlightId(null), 4000);
    return () => clearTimeout(timer);
  }, [highlightId, tab]);

  const enableNotifications = async () => {
    const ok = await requestNotificationPermission();
    setNotifEnabled(ok);
    if (ok) toast.success("Notifications enabled"); else toast.error("Notification permission denied");
  };

  const goToManualCardEntry = () => {
    onNavigate?.({ view: "tools", toolsTab: "batch" });
  };

  const createListing = async () => {
    const card = catalog.find((c) => c.id === newListing.cardId);
    if (!card) {
      toast.error(unlistedCards.length === 0 ? "Add a card before creating a listing" : "Select a card");
      return;
    }
    if (!Number.isFinite(Number(newListing.startPrice)) || Number(newListing.startPrice) <= 0) { toast.error("Enter a positive price"); return; }
    const listing = {
      id: uid(), cardId: card.id, cardName: card.name, set: card.set, number: card.number,
      cardSet: card.set, cardNumber: card.number,
      platform: newListing.platform, format: newListing.format,
      startPrice: parseFloat(newListing.startPrice),
      buyNowPrice: newListing.format === "auction" ? parseFloat(newListing.buyNowPrice) || null : null,
      auctionEndDate: newListing.format === "auction" ? newListing.auctionEndDate : null,
      shipping: parseFloat(newListing.shipping) || 0,
      currentBid: newListing.format === "auction" ? parseFloat(newListing.startPrice) : null,
      status: "draft", publishStatus: "draft", notes: newListing.notes, createdAt: new Date().toISOString(),
      ...buildDraftContent(card),
    };
    setListings((p) => [listing, ...p]);
    // This is a local draft. Publishing is the separate marketplace action.
    if (listing.format === "auction" && listing.auctionEndDate) scheduleAuctionNotification(listing);
    setShowCreate(false);
    setNewListing({ cardId: "", platform: "ebay", format: "fixed", startPrice: "", buyNowPrice: "", auctionEndDate: "", shipping: "4.99", notes: "" });
    if (useServer) {
      // Persist now so Publish can't race the 500ms-debounced sync — item
      // first (listings POST 404s on a missing card_id). Creates are
      // idempotent upserts; on failure the sync engine retries anyway.
      await itemsAPI
        .create(card)
        .then(() => listingsAPI.create(listing))
        .catch((error) => toast.error(`Draft saved locally; server save needs retry: ${error.message}`));
    }
    toast.info(`Draft saved: ${card.name}. Not published yet.`);
  };

  const completeSale = async (listingId, salePrice, trackingNumber) => {
    if (saleSubmissionRef.current.has(listingId)) return;
    const listing = listings.find((l) => l.id === listingId);
    if (!listing) return;
    if (salePrice === "" || !Number.isFinite(Number(salePrice)) || Number(salePrice) < 0) {
      toast.error("Enter a valid sale price");
      return;
    }
    saleSubmissionRef.current.add(listingId);
    setBusyListingId(listingId);
    try {
      const feeRate = getFeeRate(listing.platform);
      const card = catalog.find((c) => c.id === listing.cardId);
      const attempt = buildManualSaleFulfillment({
        previousAttempt: saleAttempts.current.get(listingId),
        idFactory: uid,
        listing,
        card,
        feeRate,
        salePrice,
        trackingNumber,
      });

      let { sale } = attempt;
      saleAttempts.current.set(listingId, attempt);
      try {
        if (useServer) {
          await flushSync();
          const saved = await salesAPI.recordManual(attempt);
          hydrateManualSale(hydrateCollections, saved);
          sale = saved.sale;
          await refreshServerSalesState();
        } else {
          await queueManualSale(attempt);
        }
      } catch (error) {
        toast.error(`Sale could not be confirmed. ${error.message}`);
        return;
      }
      saleAttempts.current.delete(listingId);
      cancelNotificationTimer(listingId);
      setSellingId(null);
      setSellPrice("");
      setSellTracking("");
      setTab("orders");
      sendNotification("Card sold!", `${listing.cardName} sold for ${fmtShort(sale.salePrice)} on ${listing.platform}. ${sale.netProfit == null ? "Profit pending" : "Net " + fmtShort(sale.netProfit)}`);
      if (useServer) toast.success(`Sold: ${listing.cardName}. Order queued for shipping.`);
      else toast.info("Sale and order saved on this device. Reconnect to sync before shipping.");
    } finally {
      saleSubmissionRef.current.delete(listingId);
      setBusyListingId(null);
    }
  };

  const isLiveMarketplaceListing = (listing) => {
    if (!listing || listingLifecycle(listing) !== "live") return false;
    const externalId = listing.externalListingId || listing.external_listing_id;
    const publishStatus = String(listing.publishStatus || listing.publish_status || "").toLowerCase();
    if (!externalId && !["active", "revised"].includes(publishStatus)) return false;
    return !isStubChannel(listing, { marketplace: listing.platform, listingId: listing.id });
  };

  const repriceListing = async (listingId) => {
    const newPrice = Number(repriceVal);
    if (!Number.isFinite(newPrice) || newPrice <= 0) { toast.error("Enter a positive price"); return; }
    const listing = listings.find((l) => l.id === listingId);
    if (!listing || busyListingId) return;
    if (isLiveMarketplaceListing(listing)) {
      if (!useServer) { toast.error("Reconnect before changing a live listing."); return; }
      try {
        setBusyListingId(listingId);
        const channel = await marketplacesAPI.revise({
          listingId, marketplace: listing.platform, overrides: { startPrice: newPrice },
        });
        if (channel?.status !== "revised") throw new Error("The marketplace did not confirm the new price.");
        hydrateCollections({ listings: [{ ...applyChannelToListing(listing, channel), startPrice: newPrice }] }, { merge: true });
        await refreshServerSalesState();
      } catch (error) {
        toast.error(`Marketplace reprice failed: ${error.message}`);
        return;
      } finally { setBusyListingId(null); }
    } else {
      setListings((p) => p.map((l) => l.id !== listingId ? l : {
        ...l, startPrice: newPrice, currentBid: l.format === "auction" ? l.currentBid : null,
        priceChanges: [...(l.priceChanges || []), { from: l.startPrice, to: newPrice, date: new Date().toISOString() }],
      }));
    }
    setRepricingId(null);
    setRepriceVal("");
    toast.success(`Repriced to ${fmtShort(newPrice)}`);
  };

  const endListing = async (listingId) => {
    const listing = listings.find((l) => l.id === listingId);
    if (!listing || busyListingId || !window.confirm("End this listing?")) return;
    if (["publishing", "needs_review"].includes(listingLifecycle(listing))) {
      toast.error("Check the marketplace and resolve the publication status first.");
      return;
    }
    if (isLiveMarketplaceListing(listing)) {
      if (!useServer) { toast.error("Reconnect before ending a live listing."); return; }
      try {
        setBusyListingId(listingId);
        const channel = await marketplacesAPI.end({ listingId, marketplace: listing.platform });
        if (channel?.status !== "ended") throw new Error("The marketplace did not confirm this listing ended.");
        hydrateCollections({ listings: [applyChannelToListing(listing, channel)] }, { merge: true });
        await refreshServerSalesState();
      } catch (error) {
        toast.error(`Marketplace end failed: ${error.message}`);
        return;
      } finally { setBusyListingId(null); }
    } else {
      setListings((p) => p.map((l) => l.id === listingId ? { ...l, status: "ended", endedDate: new Date().toISOString() } : l));
    }
    cancelNotificationTimer(listingId);
    toast.info("Listing ended");
  };

  const logPurchase = () => {
    if (!newPurchase.name) { toast.error("Enter card name"); return; }
    if (!newPurchase.price) { toast.error("Enter price"); return; }
    const purchase = {
      id: uid(), ...newPurchase, price: parseFloat(newPurchase.price),
      shipping: parseFloat(newPurchase.shipping) || 0,
      totalCost: parseFloat(newPurchase.price) + (parseFloat(newPurchase.shipping) || 0),
      date: newPurchase.date || new Date().toISOString().slice(0, 10), createdAt: new Date().toISOString(),
    };
    setPurchases((p) => [purchase, ...p]);
    if (addToCollection) {
      const cardEntry = {
        id: uid(), name: newPurchase.name, set: newPurchase.set, number: "",
        year: "", rarity: "", condition: "NM", binder: "", type: "sports",
        status: "inventory", costBasis: purchase.totalCost,
        acquisitionDate: purchase.date, acquisitionSource: newPurchase.platform,
        priceEstimate: { low: "", mid: "", high: "" }, priceHistory: [],
        listedOn: [], createdAt: new Date().toISOString(),
      };
      setCatalog((p) => [cardEntry, ...p]);
    }
    setShowBuy(false);
    setNewPurchase({ name: "", set: "", platform: "ebay", price: "", shipping: "", seller: "", date: "", notes: "" });
    setAddToCollection(true);
    toast.success(`Purchase logged: ${purchase.name}`);
  };

  const importEbayPurchases = async () => {
    if (!selectedImportFile) return;
    setImportBusy(true);
    try {
      const csv = await selectedImportFile.text();
      let summary;
      if (useServer) {
        summary = await purchasesAPI.importEbayCsv({
          csv,
          addToInventory: importToCollection,
        });
        const [nextPurchases, nextCatalog] = await Promise.all([
          purchasesAPI.list(),
          itemsAPI.list(),
        ]);
        if (!Array.isArray(nextPurchases) || !Array.isArray(nextCatalog)) {
          throw new Error("Purchase import finished, but refresh failed. Reload before importing again.");
        }
        hydrateCollections({ purchases: nextPurchases, catalog: nextCatalog });
      } else {
        summary = importEbayPurchasesLocal(csv, purchases, {
          addToInventory: importToCollection,
        });
        setPurchases((prev) => [...summary.purchases, ...prev]);
        if (importToCollection && summary.items.length > 0) {
          setCatalog((prev) => [...summary.items, ...prev]);
        }
      }
      setShowImport(false);
      setSelectedImportFile(null);
      setImportPreview(null);
      toast.success(
        `Imported ${summary.importedPurchases} purchase${summary.importedPurchases === 1 ? "" : "s"}`
        + (summary.importedItems ? ` and ${summary.importedItems} item${summary.importedItems === 1 ? "" : "s"}` : "")
        + (summary.skippedDuplicates ? `, skipped ${summary.skippedDuplicates} duplicate${summary.skippedDuplicates === 1 ? "" : "s"}` : ""),
      );
    } catch (error) {
      toast.error(error.message || "Failed to import eBay purchases");
    } finally {
      setImportBusy(false);
    }
  };

  const previewImportFile = async (file) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseEbayPurchaseImport(text);
      setSelectedImportFile(file);
      setImportPreview(parsed);
      if (parsed.normalizedRows.length === 0) {
        toast.error("No importable purchase rows found in that file");
      }
    } catch (error) {
      toast.error(error.message || "Failed to read import file");
    }
  };

  const timeLeft = (dateStr) => {
    if (!dateStr) return null;
    const ms = new Date(dateStr).getTime() - Date.now();
    if (ms <= 0) return "Ended";
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    if (h > 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  };

  const live = useMemo(() => activeListings.filter((l) => listingLifecycle(l) === "live"), [activeListings]);
  const totalActive = useMemo(() => live.reduce((s, l) => s + (l.startPrice || 0), 0), [live]);
  const booked = useMemo(() => saleSummary(sales, orders), [sales, orders]);
  const totalPurchases = useMemo(() => purchases.reduce((s, p) => s + p.totalCost, 0), [purchases]);
  const newListingFeeRate = getFeeRate(newListing.platform);

  const [failedReads, setFailedReads] = useState([]);
  const refreshId = useRef(0);
  const refreshServerSalesState = useCallback(async () => {
    if (!useServer) return;
    const id = ++refreshId.current;
    const { actionQueue: queue, failed, ...collections } = await loadServerSalesState({
      actionQueueAPI, ordersAPI, listingsAPI, salesAPI, itemsAPI,
    });
    if (id !== refreshId.current) return;
    if (queue) setActionQueue(queue);
    setFailedReads(failed);
    // A server snapshot must never be interpreted as an edit or deletion.
    hydrateCollections(collections);
  }, [hydrateCollections, useServer]);

  useEffect(() => {
    const activeRefresh = refreshId;
    refreshServerSalesState();
    return () => { activeRefresh.current++; };
  }, [refreshServerSalesState]);

  const publishListing = async (listingId, marketplace = "ebay", options = {}) => {
    if (busyListingId) return;
    try {
      setBusyListingId(listingId);
      const listing = listings.find((entry) => entry.id === listingId);
      if (marketplace === "ebay" && listing?.format !== "auction" && options.confirmNotPublished === true) {
        const recovered = await listingsAPI.recoverEbay(listingId);
        hydrateCollections({ listings: [recovered] }, { merge: true });
        toast.info("Returned to draft. Open Review & publish for a fresh eBay check.");
        return;
      }
      const card = catalog.find((entry) => entry.id === listing?.cardId);
      if (card) await itemsAPI.create(card);
      if (listing) await listingsAPI.create(listing);
      const channel = await marketplacesAPI.publish({ listingId, marketplace, ...options });
      if (listing) hydrateCollections({ listings: [applyChannelToListing(listing, channel)] }, { merge: true });
      await refreshServerSalesState();
      const label = PLATFORMS.find((p) => p.v === marketplace)?.l || marketplace;
      const summary = summarizePublishOutcome(channel, { marketplace, label, listingId });
      (toast[summary.type] || toast.info)(summary.message);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusyListingId(null);
    }
  };

  const syncListing = async (listingId, marketplace = "ebay") => {
    try {
      setBusyListingId(listingId);
      const syncResults = await marketplacesAPI.sync({ marketplace, listingId });
      await refreshServerSalesState();
      const summary = summarizeMarketplaceSyncResults(syncResults, marketplace);
      (toast[summary.type] || toast.info)(summary.message);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusyListingId(null);
    }
  };

  const crosspost = async (listingId) => {
    try {
      setBusyListingId(listingId);
      const result = await marketplacesAPI.crosspost({ listingId, marketplaces: ["ebay", "comc", "shopify"] });
      await refreshServerSalesState();
      const summary = summarizeMarketplaceCrosspostResults(result);
      (toast[summary.type] || toast.info)(summary.message);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusyListingId(null);
    }
  };

  async function retryHandoff(entry) {
    if (!entry?.marketplace || !entry?.subjectId) {
      toast.error("Handoff retry is missing marketplace context");
      return;
    }
    try {
      setBusyListingId(entry.subjectId);
      const result = await marketplacesAPI.submitHandoff({
        marketplace: entry.marketplace,
        listingIds: [entry.subjectId]
      });
      await refreshServerSalesState();
      const retried = result.handoff?.listingIds?.length || 0;
      toast.success(retried ? `Retried ${entry.marketplace} handoff` : "Handoff retry request sent");
    } catch (error) {
      toast.error("Handoff retry failed: " + error.message);
    } finally {
      setBusyListingId(null);
    }
  }

  async function syncHandoffStatus(entry) {
    if (!entry?.marketplace || !entry?.subjectId) {
      toast.error("Handoff sync is missing marketplace context");
      return;
    }
    try {
      setBusyListingId(entry.subjectId);
      const syncResults = await marketplacesAPI.sync({
        marketplace: entry.marketplace,
        listingId: entry.subjectId
      });
      await refreshServerSalesState();
      const summary = summarizeMarketplaceSyncResults(syncResults, entry.marketplace);
      (toast[summary.type] || toast.info)(summary.message);
    } catch (error) {
      toast.error("Handoff sync failed: " + error.message);
    } finally {
      setBusyListingId(null);
    }
  }

  const automateShipping = async (orderId, reviewRetry = false, parcel) => {
    const message = reviewRetry
      ? "Have you checked the provider and confirmed there is NO existing label or charge for this order? Retrying can buy postage."
      : "This may purchase postage from your configured shipping provider. Continue?";
    if (!window.confirm(message)) return;
    try {
      setShippingBusy(orderId);
      const result = await automationAPI.automateShipment(orderId, reviewRetry ? { ...parcel, retry: true, confirmNoExistingLabel: true } : parcel);
      await refreshServerSalesState();
      const summary = summarizeShippingOutcome(result);
      (toast[summary.type] || toast.info)(summary.message);
      return result.label_status === "purchased";
    } catch (error) { toast.error(error.message); }
    finally { setShippingBusy(null); }
  };

  const confirmDispatch = async (orderId, details) => {
    if (!window.confirm("Confirm that this order has been handed to the carrier. A purchased label alone does not mean it is shipped.")) return;
    try {
      setShippingBusy(orderId);
      if (details.orderIds) await sellerAPI.combined({ ...details, confirmed: true });
      else await ordersAPI.dispatch(orderId, { ...details, confirmed: true });
      await refreshServerSalesState();
      toast.success("Dispatch recorded locally.");
      return true;
    } catch (error) { toast.error(error.message); }
    finally { setShippingBusy(null); }
  };

  return (
    <div className="fade">
      <div className="flex items-center justify-between mb-12">
        <h1 className="page-title" style={{ marginBottom: 0 }}>Sales</h1>
        {!notifEnabled && (
          <button className="btn btn-outline btn-sm" onClick={enableNotifications}><IconBell size={12} /> Notify</button>
        )}
      </div>

      {useServer && <EbayOrderFeed onRefresh={refreshServerSalesState} onEnvironment={setEnvironment} />}
      {failedReads.length > 0 && (
        <div role="alert" className="card mb-12 text-xs">
          Couldn’t refresh {failedReads.map((k) => k === "actionQueue" ? "action queue" : k).join(", ")}. Showing saved data.
          <button className="btn btn-outline btn-sm" onClick={refreshServerSalesState}>Retry refresh</button>
        </div>
      )}
      <div className="card-hero mb-12">
        <div className="stat-grid">
          <div className="stat-item">
            <div className="lbl" style={{ margin: 0 }}>Live</div>
            <div className="stat-value gold">{live.length}</div>
            <div className="stat-sub">{fmtShort(totalActive)}</div>
          </div>
          <div className="stat-item">
            <div className="lbl" style={{ margin: 0 }}>Sold</div>
            <div className="stat-value text-grn">{sales.length}</div>
            <div className="stat-sub">{booked.profit == null ? "Net pending" : fmtShort(booked.profit) + " net"}{booked.profit != null && !!booked.waiting && ` · ${booked.waiting} pending` }</div>
          </div>
          <div className="stat-item">
            <div className="lbl" style={{ margin: 0 }}>Bought</div>
            <div className="stat-value text-acc">{purchases.length}</div>
            <div className="stat-sub">{fmtShort(totalPurchases)} spent</div>
          </div>
          {urgentCount > 0 && (
            <div className="stat-item">
              <div className="lbl" style={{ margin: 0, color: "var(--red)" }}>Ending</div>
              <div className="stat-value text-red">{urgentCount}</div>
              <div className="stat-sub" style={{ color: "var(--red)" }}>&lt; 1 hour</div>
            </div>
          )}
        </div>
      </div>

      {actionQueue.length > 0 && (
        <div className="card mb-12">
          <div className="lbl">Action Queue</div>
          {actionQueue.slice(0, 4).map((entry) => {
            const isHandoffException = entry.queue === "marketplace_handoff_exception";
            const isBusy = busyListingId === entry.subjectId;
            const handoffMeta = [entry.marketplace, entry.submissionReference && `Ref ${entry.submissionReference}`]
              .filter(Boolean)
              .join(" - ");
            return (
              <div key={`${entry.subjectType}-${entry.subjectId}`} className="flex justify-between items-center mt-8">
                <div>
                  <div className="text-xs fw-700">{entry.queue.replace(/_/g, " ")}</div>
                  <div className="text-xxs text-dim">{entry.reason}</div>
                  {isHandoffException && (
                    <>
                      {handoffMeta && <div className="text-xxs text-dim mt-4">{handoffMeta}</div>}
                      {entry.handoffNote && <div className="text-xxs mt-4" style={{ color: "var(--red)" }}>{entry.handoffNote}</div>}
                      <div className="flex gap-8 mt-8">
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => retryHandoff(entry)}
                          disabled={isBusy || !entry.marketplace}
                        >
                          {isBusy ? <Spinner size={12} /> : <IconRefresh size={12} />} Retry Handoff
                        </button>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => syncHandoffStatus(entry)}
                          disabled={isBusy || !entry.marketplace}
                        >
                          Sync Status
                        </button>
                      </div>
                    </>
                  )}
                </div>
                <span className="badge badge-acc">{entry.priorityScore}</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex gap-8 mb-12">
        <button className="btn btn-primary flex-1" onClick={() => setShowCreate(!showCreate)}><IconPlus size={14} /> New Listing</button>
        <button className="btn btn-outline flex-1" onClick={() => setShowBuy(!showBuy)}><IconPlus size={14} /> Log Purchase</button>
      </div>
      <div className="mb-12">
        <button className="btn btn-ghost btn-full" onClick={() => setShowImport(!showImport)}>
          {showImport ? "Hide" : "Import eBay Purchases CSV"}
        </button>
      </div>
      <div className="mb-12">
        <button className="btn btn-ghost btn-full" onClick={() => setShowEbayExport(!showEbayExport)}>
          {showEbayExport ? "Hide" : "Export to eBay CSV"}
        </button>
      </div>
      {showEbayExport && <EbayExport />}

      {showImport && (
        <div className="card-elevated fade mb-12">
          <div className="lbl">Import eBay Purchases</div>
          <div className="text-xs text-dim mt-6">
            Upload a CSV exported from your eBay purchase history. CardVault will import purchases and can also create inventory items from each row.
          </div>
          {!useServer && <div className="text-xs mt-8" style={{ color: "var(--acc)" }}>Local mode import is supported too.</div>}
          <label className="flex items-center gap-8 mt-8" style={{ cursor: "pointer" }}>
            <input type="checkbox" checked={importToCollection} onChange={(e) => setImportToCollection(e.target.checked)} />
            <span className="text-xs">Also create inventory items from imported purchases</span>
          </label>
          <input
            className="inp mt-8"
            type="file"
            accept=".csv,.tsv,.txt,.html,text/csv,text/plain,text/html"
            disabled={importBusy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                previewImportFile(file);
              }
              e.target.value = "";
            }}
          />
          <div className="text-xxs text-dim mt-6">
            Best results if the file includes columns like item title, order number, seller, item subtotal, shipping, total, quantity, and paid date.
          </div>
          {selectedImportFile && (
            <div className="text-xs mt-8">
              Selected file: <strong>{selectedImportFile.name}</strong>
            </div>
          )}
          {importPreview && (
            <div className="mt-8" style={{ background: "var(--s2)", borderRadius: "var(--radius)", padding: 12 }}>
              <div className="text-xs fw-700 mb-6">Import Preview</div>
              <div className="text-xxs text-dim">
                Parsed rows: {importPreview.parsedRows.length}
                {" - "}
                Importable rows: {importPreview.normalizedRows.length}
                {" - "}
                Skipped invalid: {importPreview.skippedInvalid}
              </div>
              {importPreview.normalizedRows.length > 0 && (
                <div className="mt-8" style={{ display: "grid", gap: 8 }}>
                  {importPreview.normalizedRows.slice(0, 5).map((row, index) => (
                    <div key={`${row.externalOrderId || row.title}-${index}`} style={{ padding: 8, background: "var(--s1)", borderRadius: 8 }}>
                      <div className="text-xs fw-700">{row.title}</div>
                      <div className="text-xxs text-dim">
                        {[row.cardSet, row.seller && `from ${row.seller}`, row.externalOrderId, row.date].filter(Boolean).join(" - ")}
                      </div>
                      <div className="text-xxs mt-4">
                        Qty {row.quantity} - Total {fmtShort(row.totalCost)}
                      </div>
                    </div>
                  ))}
                  {importPreview.normalizedRows.length > 5 && (
                    <div className="text-xxs text-dim">Showing 5 of {importPreview.normalizedRows.length} importable rows</div>
                  )}
                </div>
              )}
              <div className="flex gap-8 mt-8">
                <button
                  className="btn btn-primary btn-sm"
                  disabled={importBusy || importPreview.normalizedRows.length === 0}
                  onClick={importEbayPurchases}
                >
                  {importBusy ? <Spinner size={12} /> : <IconUpload size={12} />} Confirm Import
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={importBusy}
                  onClick={() => {
                    setSelectedImportFile(null);
                    setImportPreview(null);
                  }}
                >
                  Clear
                </button>
              </div>
            </div>
          )}
          {importBusy && <div className="text-xs mt-8">Importing...</div>}
        </div>
      )}

      {showCreate && (
        <div className="card-elevated fade mb-12">
          <div className="lbl">Create Listing</div>
          <select className="inp mt-6" value={newListing.cardId} onChange={(e) => setNewListing((p) => ({ ...p, cardId: e.target.value, startPrice: proposedListingPrice(catalog.find((card) => card.id === e.target.value)) }))}>
            <option value="">Select card...</option>
            {unlistedCards.map((c) => <option key={c.id} value={c.id}>{c.name} {c.set && `- ${c.set}`} {c.number && `#${c.number}`}</option>)}
          </select>
          {unlistedCards.length === 0 && (
            <div className="card mt-8" style={{ padding: 12 }}>
              <div className="text-xs fw-700">No unlisted cards ready</div>
              <div className="text-xxs text-dim mt-4">Add a manual card, then come straight back to create the listing.</div>
              <div className="flex gap-8 mt-8">
                <button className="btn btn-primary btn-sm flex-1" onClick={goToManualCardEntry}>Add Manual Card</button>
                <button className="btn btn-outline btn-sm flex-1" onClick={() => onNavigate?.("scan")}>Scan Card</button>
              </div>
            </div>
          )}
          <div className="form-grid mt-8">
            <select className="inp" value={newListing.platform} onChange={(e) => setNewListing((p) => ({ ...p, platform: e.target.value }))}>
              {PLATFORMS.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
            </select>
            <select className="inp" value={newListing.format} onChange={(e) => setNewListing((p) => ({ ...p, format: e.target.value }))}>
              <option value="fixed">Buy It Now</option>
              <option value="auction">Auction</option>
            </select>
            <input className="inp" type="number" step="0.01" placeholder={newListing.format === "auction" ? "Start bid $" : "Price $"} value={newListing.startPrice} onChange={(e) => setNewListing((p) => ({ ...p, startPrice: e.target.value }))} />
            <input className="inp" type="number" step="0.01" placeholder="Shipping $" value={newListing.shipping} onChange={(e) => setNewListing((p) => ({ ...p, shipping: e.target.value }))} />
            {newListing.format === "auction" && (
              <>
                <input className="inp" type="number" step="0.01" placeholder="Buy Now $ (optional)" value={newListing.buyNowPrice} onChange={(e) => setNewListing((p) => ({ ...p, buyNowPrice: e.target.value }))} />
                <input className="inp" type="datetime-local" value={newListing.auctionEndDate} onChange={(e) => setNewListing((p) => ({ ...p, auctionEndDate: e.target.value }))} />
              </>
            )}
          </div>
          {newListing.cardId && <p className="text-xs text-dim mt-8">Asking price starts from the saved estimate when available. It is unverified — review the card, price and shipping before saving this draft.</p>}
          {newListing.startPrice && (
            <div className="text-xs text-dim mt-8">
              Est. fees: {fmtShort(parseFloat(newListing.startPrice) * newListingFeeRate)} ({(newListingFeeRate * 100).toFixed(1)}%)
              {" "}&middot; Net: {fmtShort(parseFloat(newListing.startPrice) - parseFloat(newListing.startPrice) * newListingFeeRate - (parseFloat(newListing.shipping) || 0))}
            </div>
          )}
          <button className="btn btn-primary btn-full mt-8" onClick={createListing}>Create Listing</button>
        </div>
      )}

      {showBuy && (
        <div className="card-elevated fade mb-12">
          <div className="lbl">Log Purchase</div>
          <div className="form-grid mt-6">
            <input className="inp" placeholder="Card name *" value={newPurchase.name} onChange={(e) => setNewPurchase((p) => ({ ...p, name: e.target.value }))} />
            <input className="inp" placeholder="Set" value={newPurchase.set} onChange={(e) => setNewPurchase((p) => ({ ...p, set: e.target.value }))} />
            <select className="inp" value={newPurchase.platform} onChange={(e) => setNewPurchase((p) => ({ ...p, platform: e.target.value }))}>
              {PLATFORMS.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
            </select>
            <input className="inp" placeholder="Seller" value={newPurchase.seller} onChange={(e) => setNewPurchase((p) => ({ ...p, seller: e.target.value }))} />
            <input className="inp" type="number" step="0.01" placeholder="Price $ *" value={newPurchase.price} onChange={(e) => setNewPurchase((p) => ({ ...p, price: e.target.value }))} />
            <input className="inp" type="number" step="0.01" placeholder="Shipping $" value={newPurchase.shipping} onChange={(e) => setNewPurchase((p) => ({ ...p, shipping: e.target.value }))} />
            <input className="inp" type="date" value={newPurchase.date} onChange={(e) => setNewPurchase((p) => ({ ...p, date: e.target.value }))} />
          </div>
          <label className="flex items-center gap-8 mt-8" style={{ cursor: "pointer" }}>
            <input type="checkbox" checked={addToCollection} onChange={(e) => setAddToCollection(e.target.checked)} />
            <span className="text-xs">Also add to collection (with cost basis)</span>
          </label>
          <button className="btn btn-primary btn-full mt-8" onClick={logPurchase}>Log Purchase</button>
        </div>
      )}

      <div className="chip-row mb-10">
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`chip flex-1 text-center ${tab === t ? "active" : ""}`} style={{ textTransform: "capitalize" }}>
            {t}{t === "active" && activeListings.length > 0 ? ` (${activeListings.length})` : ""}
          </button>
        ))}
      </div>

      {tab === "active" && (
        <>
          {activeListings.length === 0 && (
              <div className="card empty-state" style={{ padding: 32 }}>
              <div className="empty-desc">No active listings &mdash; create one above</div>
              {unlistedCards.length === 0 && (
                <button className="btn btn-primary btn-sm mt-10" onClick={goToManualCardEntry}>
                  <IconPlus size={12} /> Add Manual Card
                </button>
              )}
            </div>
          )}
          {activeListings.map((l) => (
            <ActiveListingCard
              key={l.id}
              listing={l}
              catalog={catalog}
              busyListingId={busyListingId}
              sellingId={sellingId}
              sellPrice={sellPrice}
              setSellPrice={setSellPrice}
              sellTracking={sellTracking}
              setSellTracking={setSellTracking}
              repricingId={repricingId}
              repriceVal={repriceVal}
              setRepriceVal={setRepriceVal}
              onPublish={publishListing}
              onSync={syncListing}
              onCrosspost={crosspost}
              onSell={completeSale}
              onStartSell={(id) => { setSellingId(id); setSellPrice(String(l.currentBid || l.startPrice)); setRepricingId(null); }}
              onReprice={repriceListing}
              onStartReprice={(id) => { setRepricingId(id); setRepriceVal(String(l.startPrice)); setSellingId(null); }}
              onEndListing={endListing}
              onCancelSell={() => { setSellingId(null); setSellPrice(""); setSellTracking(""); }}
              onCancelReprice={() => { setRepricingId(null); setRepriceVal(""); }}
              getFeeRate={getFeeRate}
              timeLeft={timeLeft}
              highlighted={highlightId === l.id}
            />
          ))}
        </>
      )}

      {tab === "completed" && (
        <>
          {completedListings.length === 0 && (
            <div className="card empty-state" style={{ padding: 32 }}>
              <div className="empty-desc">No completed listings yet</div>
            </div>
          )}
          {completedListings.map((l) => (
            <div key={l.id} id={`sf-rec-${l.id}`} className="card mb-8" style={{ borderColor: highlightId === l.id ? "var(--acc-solid)" : l.status === "sold" ? "var(--grn-brd)" : undefined }}>
              <div className="flex justify-between">
                <div>
                  <strong className="text-sm">{l.cardName}</strong>
                  <div className="text-xxs text-dim">{PLATFORMS.find((p) => p.v === l.platform)?.l}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  {l.status === "sold"
                    ? <span className="fw-800 text-grn" style={{ fontSize: 16 }}>{fmtShort(l.soldPrice)}</span>
                    : <span className="badge badge-dim">Unsold</span>
                  }
                </div>
              </div>
            </div>
          ))}
        </>
      )}

      {tab === "orders" && (
        <>
          <PickingList orders={orders} sales={sales} catalog={catalog}
            stale={!useServer || failedReads.some((key) => ["orders", "sales", "catalog"].includes(key))} />
          {orders.length === 0 ? (
            <div className="card empty-state" style={{ padding: 32 }}>
              <div className="empty-desc">No orders yet &mdash; mark a listing sold or sync a marketplace sale to create shipping work</div>
            </div>
          ) : (
            orders.map((o) => (
              <div key={o.id} id={`sf-rec-${o.id}`} className="card mb-8" style={{ borderColor: highlightId === o.id ? "var(--acc-solid)" : undefined }}>
                <div className="flex justify-between" style={{ alignItems: "start" }}>
                  <div>
                    <strong className="text-sm">{contents.get(o.id)?.length > 1 ? `${contents.get(o.id).length} cards · One parcel` : o.cardName || o.card_name || "Order"}</strong>
                    <div className="text-xxs text-dim">{o.platform} &middot; {(o.soldAt || o.createdAt || o.date || o.created_at)?.slice(0, 10)}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div className="gold fw-800" style={{ fontSize: 16 }}>{fmtShort(o.salePrice || o.sale_price)}</div>
                    <span className={`badge ${o.fulfillmentStatus === "shipped" || o.fulfillment_status === "shipped" ? "badge-grn" : "badge-acc"}`}>
                      {o.fulfillmentStatus || o.fulfillment_status || "pending"}
                    </span>
                  </div>
                </div>
                {o.externalOrderId && <div className="text-xs mt-6">Order {o.externalOrderId}</div>}
                {contents.get(o.id)?.length > 1 && <ul className="text-xs">
                  {contents.get(o.id).map((item) => <li key={item.id}>{item.name}{item.location && ` · ${item.location}`}</li>)}
                </ul>}
                <div className="flex items-center justify-between mt-6">
                  <span className="text-xs fw-700">Payment · {(o.paymentStatus || "unconfirmed").replaceAll("_", " ")}</span>
                  {o.platform === "ebay" && o.listingId && o.externalOrderId && (
                    <button className="btn btn-outline btn-sm" disabled={!useServer || !!busyListingId || !!shippingBusy}
                      onClick={() => syncListing(o.listingId, "ebay")}>
                      <IconRefresh size={12} /> Refresh eBay order
                    </button>
                  )}
                </div>
                {(o.trackingNumber || o.tracking_number) && <div className="text-xxs text-dim mt-6">Tracking: {o.trackingNumber || o.tracking_number}</div>}
                <OrderSettlement order={o} lines={salesByOrder.get(o.id) || []} disabled={!useServer || !!shippingBusy || failedReads.includes("orders") || failedReads.includes("sales")} onRefresh={refreshServerSalesState} />
                <OrderShippingActions order={o} orders={orders} onRefresh={refreshServerSalesState} environment={environment} grouped={contents.get(o.id)?.length > 1} busy={!useServer || !!shippingBusy || !!busyListingId || failedReads.includes("orders")} onPrepare={automateShipping} onDispatch={confirmDispatch} />
              </div>
            ))
          )}
        </>
      )}

      {tab === "purchases" && (
        <>
          {purchases.length === 0 && (
            <div className="card empty-state" style={{ padding: 32 }}>
              <div className="empty-desc">No purchases logged &mdash; log one above</div>
            </div>
          )}
          {purchases.map((p) => (
            <div key={p.id} id={`sf-rec-${p.id}`} className="card mb-8" style={{ borderColor: highlightId === p.id ? "var(--acc-solid)" : undefined }}>
              <div className="flex justify-between">
                <div>
                  <strong className="text-sm">{p.name}</strong>
                  <div className="text-xxs text-dim">{p.cardSet || p.set} &middot; {PLATFORMS.find((x) => x.v === p.platform)?.l} {p.seller && `from ${p.seller}`}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="fw-800 text-acc" style={{ fontSize: 16 }}>{fmtShort(p.totalCost)}</div>
                  <div className="text-xxs text-dim">{p.date}</div>
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
