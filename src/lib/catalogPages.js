// A partial response must never replace an entire offline collection.
// Older servers return a single array. Newer servers bind pages to a revision.
export async function readCatalogPages(fetchPage, onProgress) {
  const rows = [];
  let revision, count;
  do {
    const page = await fetchPage(rows.length, revision);
    if (Array.isArray(page) && revision === undefined) return page;
    if (!Number.isSafeInteger(page?.revision) || !Number.isSafeInteger(page.total) ||
        !Array.isArray(page.items) || page.offset !== rows.length ||
        (revision !== undefined && (revision !== page.revision || count !== page.total)) ||
        (page.items.length === 0 && rows.length < page.total)) {
      throw new Error("Inventory changed during refresh. Check the connection and retry.");
    }
    revision = page.revision;
    count = page.total;
    rows.push(...page.items);
    if (onProgress && count) onProgress({ count: rows.length, total: count });
  } while (rows.length < count);
  if (rows.length !== count || new Set(rows.map((row) => row.id)).size !== count) {
    throw new Error("Incomplete inventory response");
  }
  return rows;
}
