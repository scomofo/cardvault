import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { startTestServer } from "./helpers/testServer.js";
import { readCatalogPages } from "../src/lib/catalogPages.js";
import { createCollectionCache } from "../src/lib/collectionCache.js";

test("inventory pagination rejects stale revisions and returns every physical copy exactly once", async t => {
  const { baseUrl, dbPath } = await startTestServer(t, { dirPrefix: "cv-pages-" });
  const db = new Database(dbPath);
  t.after(() => db.close());
  const insert = db.prepare("INSERT INTO user_items (id,name) VALUES (?,?)");
  db.transaction(() => { for (let i = 0; i < 2001; i++) insert.run("row-" + i, "Duplicate"); })();
  const fetchPage = (offset = 0, revision = "") =>
    fetch(baseUrl + "/api/items?offset=" + offset + "&revision=" + revision, { headers: { "X-CardVault-Page": "1" } });
  const first = await (await fetchPage()).json();
  assert.equal(first.items.length, 2000);
  db.exec("UPDATE user_items SET name='Edited' WHERE id='row-3'");
  assert.equal((await fetchPage(2000, first.revision)).status, 409);
  const rows = await readCatalogPages(async (...args) => (await fetchPage(...args)).json());
  assert.equal(rows.length, 2001);
  assert.equal(rows.find(row => row.id === "row-3").name, "Edited");
});

test("incomplete, duplicated and mixed snapshots cannot replace the offline inventory", async () => {
  const first = { revision: 0, offset: 0, total: 2, items: [{ id: "a" }] };
  const last = { ...first, offset: 1, items: [{ id: "b" }] };
  for (const patch of [{ items: [] }, { offset: 0 }, { total: 1 }, { revision: 1 }, { items: first.items }]) {
    await assert.rejects(readCatalogPages(async offset => offset ? { ...last, ...patch } : first));
  }
  assert.deepEqual(await readCatalogPages(async () => first.items), first.items);
});

test("cache writes coalesce, report a failed snapshot separately and recover on the next write", async () => {
  const written = [], reports = [];
  const cache = createCollectionCache((key, saved) => reports.push(saved), async (key, rows) => {
    written.push(rows);
    if (rows[0].id === "b") throw new Error("quota");
  });
  for (const id of ["a", "b"]) cache.enqueue("catalog", [{ id }]);
  await cache.flush();
  cache.enqueue("catalog", [{ id: "c" }]);
  await cache.flush();
  assert.deepEqual(written, [[{ id: "b" }], [{ id: "c" }]]);
  assert.deepEqual(reports, [false, true]);
});
