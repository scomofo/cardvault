import { all, get, run, runInImmediateTransaction } from "../database.js";

// Only collection data belonging to the reviewed snapshot can be reset.
// Orders and partner commitments must never be abandoned by a bulk operation.
const tables = {
  listings: "listings", gradings: "gradings", trades: "trades", watchlist: "watchlist",
  catalog: "user_items", purchases: "purchases",
};

export function resetCollection({ confirmed, records } = {}) {
  if (confirmed !== true || !records || Object.keys(tables).some(key => !Array.isArray(records[key]))) {
    throw new Error("Confirm the current collection before clearing it.");
  }
  runInImmediateTransaction(() => {
    if (get(`SELECT 1 WHERE EXISTS (SELECT 1 FROM orders) OR EXISTS (SELECT 1 FROM sales)
      OR EXISTS (SELECT 1 FROM listing_channels) OR EXISTS (SELECT 1 FROM grouped_draft_items)
      OR EXISTS (SELECT 1 FROM shared_batches) OR EXISTS (SELECT 1 FROM publish_batch_rows)
      OR EXISTS (SELECT 1 FROM user_items WHERE status!='inventory' OR sale_status='sold'
        OR listing_status IN ('active','listed','group_draft') OR sold_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM listings WHERE status!='draft' OR external_listing_id IS NOT NULL
        OR COALESCE(publish_status,'draft')!='draft')`)) {
      throw new Error("Reset blocked to protect sales, marketplace activity or shared batches. Keep this vault for its history.");
    }
    for (const [key, table] of Object.entries(tables)) {
      const rows = all("SELECT id" + (key === "catalog" ? ",updated_at" : "") + " FROM " + table);
      const expected = new Set(records[key]);
      if (rows.length !== expected.size || expected.size !== records[key].length || rows.some(row =>
        !expected.has(key === "catalog" ? JSON.stringify([row.id, row.updated_at]) : row.id))) {
        throw new Error("Collection changed on another device. Refresh before clearing it.");
      }
    }
    for (const table of Object.values(tables)) run("DELETE FROM " + table);
    run("DELETE FROM portfolio_observations");
    run("DELETE FROM settings WHERE key IN ('user_name','ship_from')");
  });
}
