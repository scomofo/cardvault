import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { startTestServer } from "./helpers/testServer.js";
import { restoreSnapshot } from "../src/server/services/backups.js";

test("full server backup verifies a consistent SQLite copy and photos, then recovers without overwriting", async t => {
  const { baseUrl, dbPath } = await startTestServer(t, { dirPrefix: "cv-recovery-" });
  const root = dirname(dbPath);
  const db = new Database(dbPath);
  t.after(() => db.close());
  const post = (path = "", body = {}) => fetch(baseUrl + "/api/backups" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  db.prepare("INSERT INTO user_items (id,name,front_img_id) VALUES (?,?,?)").run("test", "Original name", "front");
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)").run("auto_backup", "true");
  assert.equal((await post()).status, 409, "do not publish an incomplete backup");
  await mkdir(join(root, "images"), { recursive: true });
  await writeFile(join(root, "images", "front.jpg"), "test photo");
  const result = await post("", { automatic: true });
  const summary = await result.json();
  assert.equal(result.status, 200, summary.error);
  const [snapshot] = summary.snapshots;
  assert.equal(snapshot.cards, 1);
  assert.equal(snapshot.photos, 1);
  assert.equal((await (await post("", { automatic: true })).json()).snapshots.length, 1, "once per day");
  assert.equal((await (await post()).json()).snapshots.length, 2, "manual backups are separate");
  const folder = join(summary.folder, snapshot.id);
  assert.equal((await post("/" + snapshot.id + "/verify")).status, 200);
  assert.equal((await post("/unknown/verify")).status, 409);
  db.exec("UPDATE user_items SET name='New name'");
  const target = join(root, "restored");
  const copy = new Database(await restoreSnapshot(folder, target), { readonly: true });
  assert.equal(copy.prepare("SELECT name FROM user_items").get().name, "Original name");
  copy.close();
  assert.equal(await readFile(join(target, "images", "front.jpg"), "utf8"), "test photo");
  await assert.rejects(restoreSnapshot(folder, root), { code: "EEXIST" });
  await writeFile(join(folder, "images", "front.jpg"), "corrupt");
  assert.equal((await post("/" + snapshot.id + "/verify")).status, 409);
  await assert.rejects(restoreSnapshot(folder, join(root, "corrupt")), /checksum/);
  assert.equal(db.prepare("SELECT name FROM user_items").get().name, "New name");
});
