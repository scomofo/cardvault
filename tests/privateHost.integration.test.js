import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateServer } from "../scripts/privateHost.js";

test("private devices share a saved card and both photos across a restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "cardvault-private-"));
  const dist = join(root, "dist");
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "Private CardVault UI");
  const identity = { hostname: "studio.example.ts.net", owner: "owner@example.org" };
  Object.assign(process.env, {
    CARDVAULT_DB_PATH: join(root, "data", "cardvault.db"),
    CARDVAULT_DIST_DIR: dist,
    CARDVAULT_ENV_FILE: join(root, ".env"),
    DEV_HOSTNAME: identity.hostname,
    PROXY_TOKEN: "",
  });
  const { app } = await import("../server.js");
  const { initDB, getDB } = await import("../src/server/database.js");
  let server;
  async function start() {
    server = privateServer(app, identity);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
  }
  async function stop() {
    if (server?.listening) {
      server.close();
      await once(server, "close");
    }
    if (getDB().open) getDB().close();
  }
  t.after(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });
  const phone = await start();
  const headers = { "Tailscale-User-Login": identity.owner };
  for (const path of ["/", "/api/auth/me", "/api/items", "/api/images/front", "/api/health"]) {
    assert.equal((await fetch(phone + path)).status, 403);
    assert.equal((await fetch(phone + path, { headers: { "Tailscale-User-Login": "other@example.org" } })).status, 403);
  }
  assert.equal(await (await fetch(phone + "/", { headers })).text(), "Private CardVault UI");
  function post(path, body, origin = "https://" + identity.hostname) {
    return fetch(phone + path, {
      method: "POST",
      headers: { ...headers, origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  assert.equal((await post("/api/items", { name: "Foreign" }, "https://other.example.org")).status, 403);
  for (const id of ["front", "back"]) {
    const dataUrl = "data:image/png;base64," + Buffer.from(id).toString("base64");
    assert.equal((await post("/api/images/" + id, { dataUrl })).status, 201);
  }
  const saved = await post("/api/items", { id: "sample", name: "Sample", frontImgId: "front", backImgId: "back" });
  assert.equal(saved.status, 201, await saved.text());
  await stop();
  initDB();
  const desktop = await start();
  const items = await (await fetch(desktop + "/api/items", { headers })).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "Sample");
  assert.deepEqual([items[0].frontImgId, items[0].backImgId], ["front", "back"]);
  for (const id of ["front", "back"]) {
    const response = await fetch(desktop + "/api/images/" + id, { headers });
    assert.equal(await response.text(), id);
  }
});
