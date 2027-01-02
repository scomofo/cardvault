import { useState, useEffect, useMemo, lazy, Suspense } from "react";
import { ToastProvider } from "./components/Toast";
import ErrorBoundary from "./components/ErrorBoundary";
import { DataProvider, useData } from "./lib/DataContext";
import { IconCamera, IconCards, IconDollar, IconTools, IconSettings, IconBarChart, Spinner } from "./components/Icons";
import { catalogStatus } from "./lib/valuation";
import GlobalSearch from "./components/GlobalSearch";
import OrderFeedSync from "./components/OrderFeedSync";
import SyncStatus from "./components/SyncStatus";
import LandingView from "./components/LandingView.jsx";
import { fetchMe, logout, clearToken } from "./lib/authApi.js";
import DashboardView from "./components/DashboardView";
import { AutoIdentifyProvider } from "./components/AutoIdentify";
import CatalogView from "./components/CatalogView";
import SalesFlow from "./components/SalesFlow";

const ScanView = lazy(() => import("./components/ScanView"));
const BatchView = lazy(() => import("./components/BatchView"));
const BatchSellView = lazy(() => import("./components/BatchSellView"));
const SetsView = lazy(() => import("./components/SetsView"));
const GradeTracker = lazy(() => import("./components/GradeTracker"));
const Watchlist = lazy(() => import("./components/Watchlist"));
const TradeTracker = lazy(() => import("./components/TradeTracker"));
const DealerModeView = lazy(() => import("./components/DealerModeView"));
const Settings = lazy(() => import("./components/Settings"));
import "./styles/app.css";
import "./styles/catalog.css";

const NAV = [
  { v: "dashboard", l: "Home", Icon: IconBarChart },
  { v: "scan", l: "Scan", Icon: IconCamera },
  { v: "cards", l: "Cards", Icon: IconCards },
  { v: "sales", l: "Sales", Icon: IconDollar },
  { v: "sell", l: "Batch", Icon: IconTools },
  { v: "more", l: "More", Icon: IconSettings },
];

// Views reachable from the More menu keep the "more" nav slot highlighted.
const MORE_VIEWS = new Set(["more", "tools", "settings", "dealer"]);

const TOOL_TABS = [
  { v: "batch", l: "Batch" },
  { v: "sets", l: "Sets" },
  { v: "grade", l: "Grading" },
  { v: "watch", l: "Watch" },
  { v: "trade", l: "Trades" },
];

const MORE_ITEMS = [
  { label: "Manage a batch", desc: "Resume photos, collection work and listing drafts", target: { view: "sell" } },
  { label: "Dealer tools", desc: "Exports and handoff tools", target: { view: "dealer" } },
  { label: "Sets", desc: "Set completion tracking", target: { view: "tools", toolsTab: "sets" } },
  { label: "Grading", desc: "PSA/BGS/SGC submission tracker", target: { view: "tools", toolsTab: "grade" } },
  { label: "Watchlist", desc: "Price target alerts", target: { view: "tools", toolsTab: "watch" } },
  { label: "Trades", desc: "Trade log and partner balances", target: { view: "tools", toolsTab: "trade" } },
  { label: "Settings", desc: "Connections, fees, backup, and data", target: { view: "settings" } },
];

function MoreView({ onNavigate }) {
  return (
    <div className="fade">
      <h1 className="page-title">More</h1>
      {MORE_ITEMS.map((item) => (
        <button
          key={item.label}
          className="card card-interactive mb-8"
          style={{ width: "100%", textAlign: "left", cursor: "pointer" }}
          onClick={() => onNavigate(item.target)}
        >
          <div className="text-xs fw-700">{item.label}</div>
          <div className="text-xxs text-dim mt-4">{item.desc}</div>
        </button>
      ))}
    </div>
  );
}

function ToolsView({ tab, setTab, focus, onFocusConsumed, onNavigate }) {
  return (
    <div className="fade">
      <h1 className="page-title">Tools</h1>
      <div className="chip-scroll mb-12">
        {TOOL_TABS.map((t) => (
          <button key={t.v} onClick={() => setTab(t.v)}
            className={`chip ${tab === t.v ? "active" : ""}`}>
            {t.l}
          </button>
        ))}
      </div>
      {tab === "batch" && <BatchView onNavigate={onNavigate} />}
      {tab === "sets" && <SetsView />}
      {tab === "grade" && <GradeTracker focus={focus} onFocusConsumed={onFocusConsumed} />}
      {tab === "watch" && <Watchlist />}
      {tab === "trade" && <TradeTracker />}
    </div>
  );
}

function Session() {
  const [attempt, setAttempt] = useState(0);
  const [auth, setAuth] = useState(null);
  const retry = () => { setAuth(null); setAttempt((value) => value + 1); };

  useEffect(() => {
    let cancelled = false;
    fetchMe().then((result) => {
      if (!result.ok || typeof result.data?.authenticated !== "boolean") throw new Error("Session unavailable");
      if (!cancelled) setAuth(result.data);
    }).catch(() => { if (!cancelled) setAuth({ error: true }); });
    return () => { cancelled = true; };
  }, [attempt]);

  if (!auth) return <div className="flex justify-center mt-40"><Spinner size={32} /></div>;
  if (auth.error) return (
    <main className="card mt-40" role="alert">
      <p>Couldn’t reach the CardVault server. Check the connection and try again.</p>
      <button className="btn btn-primary" onClick={retry}>Retry connection</button>
    </main>
  );
  if (!auth.authenticated) return <LandingView setupRequired={auth.setupRequired} onLogin={retry} />;
  return (
    <DataProvider>
      <AppContent authState={auth} onSignedOut={() => setAuth({ authenticated: false })} />
    </DataProvider>
  );
}

function AppContent({ authState, onSignedOut }) {
  const [view, setView] = useState("dashboard");
  const [toolsTab, setToolsTab] = useState("batch");
  const [online, setOnline] = useState(navigator.onLine);
  // Record-level navigation target ({ type, id }); consumed by the view it
  // lands on (same pattern as pendingScanImage).
  const [pendingFocus, setPendingFocus] = useState(null);
  const { catalog, userName, loading, inventoryProgress } = useData();

  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = (NAV.find(item => item.v === view)?.l || view.charAt(0).toUpperCase() + view.slice(1)) + " · CardVault";
  }, [view]);

  const handleNavigate = (target) => {
    if (target?.view === "tools" && target?.toolsTab === "batch") target = { ...target, view: "sell" };
    if (typeof target === "string") {
      setPendingFocus(null);
      setView(target);
      return;
    }

    if (target?.toolsTab) {
      setToolsTab(target.toolsTab);
    }
    setPendingFocus(target?.focus || null);
    if (target?.view) {
      setView(target.view);
    }
  };

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  useEffect(() => {
    const off = window.cardvault?.onOpenSettings?.(() => setView("settings"));
    return off;
  }, []);

  useEffect(() => {
    const off = window.cardvault?.onDeepLink?.((url) => {
      try {
        const parsed = new URL(url);
        const host = parsed.host || parsed.hostname;
        if (host === "settings") {
          handleNavigate("settings");
        } else if (host === "card") {
          // cardvault://card/<id> (Spotlight) — open that card's detail.
          const cardId = decodeURIComponent(parsed.pathname.split("/").filter(Boolean)[0] || "");
          handleNavigate(cardId ? { view: "cards", focus: { type: "card", id: cardId } } : "cards");
        } else if (host === "scan") {
          handleNavigate("scan");
        } else if (host === "dashboard") {
          handleNavigate("dashboard");
        }
      } catch {
        // ignore malformed deep links
      }
    });
    return off;
  }, []);

  const activeCount = useMemo(() => catalog.filter((c) => catalogStatus(c) !== "sold").length, [catalog]);

  useEffect(() => {
    window.cardvault?.setBadgeCount?.(activeCount);
  }, [activeCount]);

  const [pendingScanImage, setPendingScanImage] = useState(null);

  useEffect(() => {
    const off = window.cardvault?.onScanImage?.((dataUrl) => {
      setPendingScanImage(dataUrl);
      setView("scan");
    });
    return off;
  }, []);

  if (loading) return <main className="inventory-loader" role="status">
    <Spinner size={28} />
    <strong>Opening your collection</strong>
    {inventoryProgress && <>
      <progress aria-label="Cards loaded" value={inventoryProgress.count} max={inventoryProgress.total} />
      <span>{inventoryProgress.count.toLocaleString()} of {inventoryProgress.total.toLocaleString()} cards</span>
    </>}
  </main>;

  return (
    <div className={"app-shell view-" + view}>
      {!online && (
        <div className="offline-banner fade">
          Offline &mdash; local features work, AI needs internet
        </div>
      )}

      <header className="app-header">
        <h1 className="app-logo">
          <span className="gold">Card</span><span style={{ color: "var(--tx)" }}>Vault</span>
        </h1>
        <div className="flex items-center gap-8">
          <GlobalSearch onNavigate={handleNavigate} />
          {userName && <span className="text-xs text-dim" style={{ letterSpacing: ".5px" }}>{userName}</span>}
          {authState?.mode !== "open" && (
            <button className="btn btn-ghost btn-sm" onClick={async () => {
              try { await logout(); } finally { clearToken(); onSignedOut(); }
            }}>
              Sign Out
            </button>
          )}
          <button className="btn btn-outline btn-sm" onClick={() => handleNavigate("cards")}>
            {activeCount.toLocaleString()} {activeCount === 1 ? "card" : "cards"}
          </button>
        </div>
      </header>

      <main id="workspace" role="tabpanel" aria-label={view}>
        <SyncStatus />
        <OrderFeedSync />
        {/* Keyed by view so a crash is contained to the tab it happened on —
            switching tabs remounts a fresh boundary instead of carrying the
            error state into an unrelated view, and the header/nav above stay
            usable so the user can navigate away from the broken one. */}
        <ErrorBoundary key={view} fullScreen={false}>
          <AutoIdentifyProvider active={view === "sell" || view === "scan" || (view === "tools" && toolsTab === "batch")}>
          <Suspense fallback={<div className="flex justify-center mt-20"><Spinner size={28} /></div>}>
            {view === "dashboard" && <DashboardView onNavigate={handleNavigate} />}
            {view === "sell" && <BatchSellView onNavigate={handleNavigate} startCapture={pendingFocus?.type === "batch_capture"} />}
            {view === "scan" && (
              <ScanView
                onNavigate={handleNavigate}
                focus={pendingFocus}
                onFocusConsumed={() => setPendingFocus(null)}
                pendingImage={pendingScanImage}
                onPendingImageConsumed={() => setPendingScanImage(null)}
              />
            )}
            {view === "cards" && (
              <CatalogView onNavigate={handleNavigate} focus={pendingFocus} onFocusConsumed={() => setPendingFocus(null)} />
            )}
            {view === "sales" && (
              <SalesFlow
                onNavigate={handleNavigate}
                focus={pendingFocus}
                onFocusConsumed={() => setPendingFocus(null)}
              />
            )}
            {view === "dealer" && <DealerModeView />}
            {view === "tools" && (
              <ToolsView
                onNavigate={handleNavigate}
                tab={toolsTab}
                setTab={setToolsTab}
                focus={pendingFocus}
                onFocusConsumed={() => setPendingFocus(null)}
              />
            )}
            {view === "more" && <MoreView onNavigate={handleNavigate} />}
            {view === "settings" && <Settings />}
          </Suspense>
          </AutoIdentifyProvider>
        </ErrorBoundary>
      </main>

      <nav className="nav-bar" role="tablist" aria-label="Workspace" onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = [...event.currentTarget.querySelectorAll('[role="tab"]')];
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (tabs.indexOf(event.target) + delta + tabs.length) % tabs.length;
        tabs[index].focus();
        tabs[index].click();
      }}>
        {NAV.map((t) => {
          const isActive = view === t.v || (t.v === "more" && MORE_VIEWS.has(view));
          return (
            <button key={t.v} onClick={() => handleNavigate(t.v)}
              className={`nav-btn ${isActive ? "active" : ""}`}
              role="tab" aria-selected={isActive} aria-controls="workspace" tabIndex={isActive ? 0 : -1}>
              <t.Icon size={22} className="nav-icon" />
              <span className="nav-label">{t.l}</span>
              {isActive && <div className="nav-indicator" />}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <Session />
      </ToastProvider>
    </ErrorBoundary>
  );
}
