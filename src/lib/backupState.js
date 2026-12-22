export function createBackupPayload({
  catalog,
  sales,
  orders,
  listings,
  purchases,
  trades,
  watchlist,
  gradings,
  userName,
  shipFrom,
  images,
  now = new Date(),
}) {
  return {
    _cardvaultBackup: true,
    _date: now.toISOString(),
    catalog,
    sales,
    orders,
    listings,
    purchases,
    trades,
    watchlist,
    gradings,
    userName,
    shipFrom,
    images,
  };
}

// A backup can predate a sale or marketplace update. Never use a restore to
// delete newer records or roll a live listing back into an unpublished draft.
export function missingBackupRecords(records, current) {
  const additions = {};
  const ids = {};
  for (const [key, rows] of Object.entries(current)) {
    ids[key] = new Set(rows.map((row) => row.id));
    additions[key] = records[key].filter((row) => !ids[key].has(row.id));
  }
  // Refuse partial recovery of a sale graph. Matching IDs alone do not
  // establish that its existing half is still in the same state.
  const crosses = (rows, key, field) => rows.some((row) => row[field] && ids[key].has(row[field]));
  if (crosses(additions.listings, "catalog", "cardId") ||
      crosses(additions.sales, "catalog", "cardId") || crosses(additions.sales, "orders", "orderId") ||
      crosses(additions.sales, "listings", "listingId") || crosses(additions.orders, "catalog", "itemId") ||
      crosses(additions.orders, "sales", "saleId") || crosses(additions.orders, "listings", "listingId")) {
    throw new Error("Some sale or listing links overlap existing records. Restore to an empty database to keep the links together.");
  }
  return additions;
}

export function normalizeBackupState(data) {
  return {
    catalog: Array.isArray(data?.catalog) ? data.catalog : [],
    sales: Array.isArray(data?.sales) ? data.sales : [],
    orders: Array.isArray(data?.orders) ? data.orders : [],
    listings: Array.isArray(data?.listings) ? data.listings : [],
    purchases: Array.isArray(data?.purchases) ? data.purchases : [],
    trades: Array.isArray(data?.trades) ? data.trades : [],
    watchlist: Array.isArray(data?.watchlist) ? data.watchlist : [],
    gradings: Array.isArray(data?.gradings) ? data.gradings : [],
    userName: data?.userName ?? "",
    shipFrom: data?.shipFrom ?? "",
    images:
      data?.images && typeof data.images === "object" && !Array.isArray(data.images)
        ? data.images
        : {},
  };
}
