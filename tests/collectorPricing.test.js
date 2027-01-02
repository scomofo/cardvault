import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initDB, get, run } from "../src/server/database.js";
import { refreshPricingForItem } from "../src/server/services/pricing/pricingService.js";
import { EventEmitter } from "node:events";
import { startPortfolioObservations } from "../src/server/routes/dashboard.routes.js";
import { portfolioTotals } from "../src/server/services/dashboard/kpiService.js";

test("exact sold evidence updates the daily median without displacing seller valuations", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "cardvault-exact-"));
  const save = { ...process.env };
  process.env.CARDVAULT_DB_PATH = join(temp, "vault.db");
  process.env.SPORTSCARDSPRO_API_BASE = "https://example.invalid";
  process.env.SPORTSCARDSPRO_API_KEY = "stub";
  const db = initDB();
  t.after(async () => {
    db.close();
    for (const key of ["CARDVAULT_DB_PATH", "SPORTSCARDSPRO_API_BASE", "SPORTSCARDSPRO_API_KEY"]) {
      if (save[key] == null) delete process.env[key];
      else process.env[key] = save[key];
    }
    await rm(temp, { recursive: true, force: true });
  });
  run("INSERT INTO user_items (id,name,year,card_set,card_number,condition,condition_known) VALUES ('a','Card','2023','Topps','001','good',1)");
  const card = get("SELECT * FROM user_items WHERE id='a'");
  const comps = [1000, 1100, 2000].map((price, index) => ({ ...card, status: "sold", currency: "CAD",
    compDate: "2024-01-0" + (index + 1), compPriceCents: price, url: "https://example.invalid/" + index }));
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ comps }) }));
  const refresh = () => refreshPricingForItem("a", { source: "sportscardspro", forceRefresh: true });
  const result = await refresh();
  assert.equal(result.comps.length, 3);
  assert.equal(result.recommendations.length, 3);
  assert.equal(portfolioTotals().value, 11);
  await refresh();
  assert.equal(JSON.parse(get("SELECT price_history FROM user_items").price_history).length, 1);
  run("UPDATE user_items SET price_estimate=?", [JSON.stringify({ mid: 80, evidence: "seller_estimate" })]);
  await refresh();
  assert.equal(portfolioTotals().value, 80);
  run("CREATE TABLE inventory_revision (id INTEGER PRIMARY KEY, value INTEGER)");
  run("INSERT INTO inventory_revision VALUES (1,1)");
  const lifecycle = new EventEmitter();
  startPortfolioObservations(lifecycle);
  lifecycle.emit("close");
  assert.deepEqual(get("SELECT owned, priced, value_cents FROM portfolio_observations"), {
    owned: 1, priced: 1, value_cents: 8000,
  });
});
