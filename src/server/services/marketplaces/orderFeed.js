import { all, get, run, runInImmediateTransaction } from "../../database.js";
import { checkedAccount } from "../../integrations/ebay/ebayListingCheckClient.js";
import { getEbayStatus } from "../../integrations/ebay/ebayAuth.js";
import { getOrders } from "../../integrations/ebay/ebayClient.js";
import { getMarketplaceAdapter } from "../../integrations/marketplaces/marketplaceRegistry.js";
import { syncEbayOrder } from "./ebayOrderSync.js";

let active;
const day = 86400000;
const feed = (key) => get("SELECT * FROM ebay_order_feed WHERE account_key=?", [key]);

export function orderFeedStatus() {
  if (!getEbayStatus().connected || !getEbayStatus().configured) return { connected: false };
  const account = checkedAccount();
  const row = feed(account.key);
  return {
    unmatched: all("SELECT external_id FROM ebay_unmatched_orders WHERE account_key=? ORDER BY seen_at DESC, external_id",
      [account.key]).map((row) => row.external_id),
    connected: true, environment: account.environment, running: !!active,
    latest: row?.last_success, error: row?.last_error, summary: JSON.parse(row?.summary || "null"),
  };
}

function applyOrder(order, syncedAt) {
  if (!Array.isArray(order.lineItems) || !order.lineItems.length || !order.orderId) throw new Error("Incomplete eBay order page. Refresh again.");
  for (const line of order.lineItems) {
    if (!line.legacyItemId && !line.sku) continue;
    const channel = get(`SELECT c.* FROM listing_channels c
      WHERE c.marketplace='ebay' AND c.status IN ('active','revised','sold','ended')
      AND c.external_listing_id IS NOT NULL AND c.external_listing_id != 'ebay-' || substr(c.listing_id,1,12)
      AND ${line.legacyItemId ? "c.external_listing_id=?" : "'CV-' || c.listing_id=?"}`,
    [line.legacyItemId || line.sku]);
    if (!channel) continue;
    const listing = get("SELECT * FROM listings WHERE id=?", [channel.listing_id]);
    const payload = getMarketplaceAdapter("ebay").buildSoldPayload(order, line);
    const result = syncEbayOrder(listing, channel, { marketplace: "ebay", syncedAt, payload }, {
      externalOrderId: payload.externalOrderId, buyerHandle: payload.buyerHandle,
      destinationCountry: payload.shippingAddress?.countryCode ?? null,
      destinationPostalCode: payload.shippingAddress?.postalCode ?? null,
    });
    return result.order;
  }
  return null;
}

async function pull(account, backfill) {
  const now = Date.now();
  const cursor = backfill ? NaN : Date.parse(feed(account.key)?.cursor);
  // Overlap each window to catch delayed updates. Never advance the cursor on
  // an incomplete response or a storage failure. One order owns all its lines.
  const start = Math.max(now - 89 * day, Number.isFinite(cursor) ? cursor - 5 * 60000 : 0);
  const end = new Date(now).toISOString();
  const filter = `lastmodifieddate:[${new Date(start).toISOString()}..${end}]`;
  const summary = { matched: 0, held: 0, unmatched: 0, pages: 0 };
  const seen = new Set();
  try {
    for (let offset = 0;;) {
      if (summary.pages >= 100) throw new Error("eBay order window exceeded 100 pages. Review the account in Seller Hub.");
      const data = await getOrders({ limit: 200, offset, filter });
      if (checkedAccount().key !== account.key) throw new Error("eBay account changed. Start a new sync.");
      if (!Array.isArray(data.orders) && data.total !== 0) throw new Error("Invalid eBay order page.");
      const orders = data.orders || [];
      summary.pages++;
      runInImmediateTransaction(() => {
        for (const order of orders) {
          if (seen.has(order.orderId)) continue;
          seen.add(order.orderId);
          const saved = applyOrder(order, end);
          if (!saved) {
            run(`INSERT INTO ebay_unmatched_orders(account_key, external_id, seen_at) VALUES(?,?,?)
              ON CONFLICT(account_key,external_id) DO UPDATE SET seen_at=excluded.seen_at`, [account.key,order.orderId,end]);
            summary.unmatched++;
          } else {
            run("DELETE FROM ebay_unmatched_orders WHERE account_key=? AND external_id=?", [account.key,order.orderId]);
            summary.matched++;
            if (saved.payment_status !== "paid") summary.held++;
          }
        }
      });
      offset += orders.length;
      if (!data.next && (data.total != null ? offset >= data.total : orders.length < 200)) break;
      if (!orders.length) throw new Error("Incomplete eBay order page.");
    }
    run(`INSERT INTO ebay_order_feed(account_key,cursor,last_success,summary) VALUES(?,?,?,?)
         ON CONFLICT(account_key) DO UPDATE SET cursor=excluded.cursor,last_success=excluded.last_success,
           summary=excluded.summary,last_error=NULL`, [account.key, end, end, JSON.stringify(summary)]);
    return summary;
  } catch (error) {
    run(`INSERT INTO ebay_order_feed(account_key,last_error) VALUES(?,?)
         ON CONFLICT(account_key) DO UPDATE SET last_error=excluded.last_error`, [account.key, error.message]);
    throw error;
  }
}

export function syncOrderFeed({ backfill = false, automatic = false } = {}) {
  const account = checkedAccount();
  if (active) {
    if (active.key === account.key) return active.promise;
    throw new Error("Previous account sync is finishing. Refresh shortly.");
  }
  if (automatic && Date.now() - Date.parse(feed(account.key)?.last_success) < 4 * 60000) return Promise.resolve(null);
  const promise = pull(account, backfill).finally(() => { active = null; });
  active = { key: account.key, promise };
  return promise;
}
