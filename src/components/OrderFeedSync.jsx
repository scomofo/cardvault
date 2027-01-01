import { useEffect } from "react";
import { useData } from "../lib/DataContext";
import { sellerAPI, actionQueueAPI, ordersAPI, listingsAPI, salesAPI, itemsAPI } from "../lib/api";
import { loadServerSalesState } from "../lib/salesViewState";

export default function OrderFeedSync() {
  const { useServer, loading, hydrateCollections } = useData();
  useEffect(() => {
    if (!useServer || loading) return;
    let stopped = false;
    let running = false;
    const refresh = async () => {
      if (running || stopped || document.hidden || !navigator.onLine) return;
      running = true;
      try {
        if (!(await sellerAPI.feed()).connected || stopped) return;
        const summary = await sellerAPI.sync({ automatic: true });
        if (stopped || !summary?.matched) return;
        const state = await loadServerSalesState({ actionQueueAPI, ordersAPI, listingsAPI, salesAPI, itemsAPI });
        const collections = {};
        for (const key of ["orders", "listings", "sales", "catalog"]) if (state[key]) collections[key] = state[key];
        if (!stopped) hydrateCollections(collections);
      } catch { /* A failed eBay refresh remains visible in Sales. Preserve the previous snapshot. */ }
      finally {
        running = false;
        if (!stopped) window.dispatchEvent(new Event("cardvault-order-feed"));
      }
    };
    refresh();
    const timer = setInterval(refresh, 300000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [useServer, loading, hydrateCollections]);
  return null;
}
