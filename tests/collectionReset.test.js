import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { startTestServer } from "./helpers/testServer.js";

test("reset rejects stale, incomplete and reserved snapshots, rolling back any mid-reset failure", async t => {
  const { dbPath, baseUrl } = await startTestServer(t, { dirPrefix: "cv-reset-" });
  const db = new Database(dbPath);
  t.after(() => db.close());
  db.exec(`INSERT INTO user_items (id,name) VALUES ('one','A'),('two','B');
    INSERT INTO watchlist (id,name) VALUES ('saved','Watch');
    INSERT OR REPLACE INTO settings(key,value) VALUES ('user_name','Collector')`);
  const snapshot = () => db.prepare("SELECT id,updated_at FROM user_items").all().map(r => JSON.stringify([r.id, r.updated_at]));
  const records = { catalog: snapshot(), listings: [], purchases: [], trades: [], watchlist: ["saved"], gradings: [] };
  const reset = (confirmed = true) => fetch(baseUrl + "/api/migrate/reset", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmed, records }),
  });
  assert.equal((await reset(false)).status, 409);
  db.exec("UPDATE user_items SET updated_at='2026-07-01' WHERE id='one'");
  assert.equal((await reset()).status, 409);
  records.catalog = snapshot();
  db.exec("UPDATE user_items SET listing_status='group_draft' WHERE id='one'");
  assert.equal((await reset()).status, 409);
  db.exec(`UPDATE user_items SET listing_status='not_listed';
    CREATE TRIGGER block_clear BEFORE DELETE ON user_items BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  assert.equal((await reset()).status, 409);
  assert.equal(db.prepare("SELECT count(*) FROM watchlist").pluck().get(), 1);
  assert.equal(snapshot().length, 2);
  db.exec("DROP TRIGGER block_clear");
  assert.equal((await reset()).status, 200);
  assert.equal(snapshot().length, 0);
  assert.equal(db.prepare("SELECT count(*) FROM watchlist").pluck().get(), 0);
  assert.equal(db.prepare("SELECT count(*) FROM settings WHERE key='user_name'").pluck().get(), 0);
});
