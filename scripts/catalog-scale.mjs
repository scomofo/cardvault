// Run against the production build. Uses a disposable database, no external services.
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
import { startTestServer } from "../tests/helpers/testServer.js";

test("50,000 cards survive paged sync, search and an unavailable inventory API on reload", { timeout: 180000 }, async t => {
  const { baseUrl, dbPath } = await startTestServer(t, { dirPrefix: "cardvault-scale-", env: { OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" } });
  const db = new Database(dbPath);
  try {
    const insert = db.prepare(`INSERT INTO user_items (id,name,year,card_set,card_number,condition,binder,storage_location,
      cost_basis,price_estimate) VALUES (?,?,'2024','Sample Series',?,'near_mint',?,?,3,'{"mid":12}')`);
    db.transaction(() => {
      for (let i = 0; i < 50000; i++) {
        insert.run("card-" + i, "Player " + i, String(i), "Box " + Math.floor(i / 200), "Divider-" + i);
      }
    })();
  } finally { db.close(); }

  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let requests = 0, outage = false;
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== baseUrl) return route.abort();
    if (url.pathname === "/api/items") {
      if (outage) return route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
      requests++;
    }
    return route.continue();
  });

  for (outage of [false, true]) {
    const start = Date.now();
    await page.goto(baseUrl);
    await page.locator(".seller-stages").waitFor();
    const home = Date.now();
    assert.equal(await page.locator(".seller-prepare-row").count(), 40);
    await page.getByText("50,000 of 50,000 owned cards priced", { exact: false }).first().waitFor();
    if (outage) await page.getByText(/Working from this device/).waitFor();
    else {
      assert.equal(requests, 25);
      await page.waitForFunction(() => !!localStorage.getItem("cv8_snapshot_catalog"));
      assert.equal(await page.evaluate(() => localStorage.getItem("cv8_catalog")), null);
    }
    const cards = Date.now();
    await page.getByRole("tab", { name: "Cards", exact: true }).click();
    const rows = page.locator(".catalog-entry");
    await rows.first().waitFor();
    assert.ok((await rows.count()) <= 48);
    const search = Date.now();
    await page.getByRole("searchbox", { name: "Search collection" }).fill("Divider-12345");
    await page.waitForFunction(() => document.querySelectorAll(".catalog-entry").length === 1);
    assert.match(await rows.first().innerText(), /Player 12345/);
    t.diagnostic(JSON.stringify({ outage, homeMs: home - start, cardsMs: search - cards, searchMs: Date.now() - search }));
  }
  assert.deepEqual(errors, []);
});
