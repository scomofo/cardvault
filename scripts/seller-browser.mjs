// Run npm run build, then npm run test:browser with Chrome or CHROME_PATH.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { startTestServer } from "../tests/helpers/testServer.js";

const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNGcAAAAASUVORK5CYII=";
const card = { name: "Traded Rookie", id: "one", frontImgId: "img_one_front", backImgId: "img_one_back" };
const server = async (t) => (await startTestServer(t, { dirPrefix: "cardvault-browser-", env: { OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" } })).baseUrl;
async function api(url, path, data) {
  const response = await fetch(url + "/api/" + path, data && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  assert.ok(response.ok, path + " returned " + response.status);
  return response.json();
}

async function open(t) {
  const url = await server(t);
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
  const errors = [];
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1"
    ? route.continue() : route.abort());
  const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  async function home(target = url) {
    await page.goto(target);
    await page.locator(".seller-stages").waitFor();
  }
  async function settings() {
    await tab("More").click();
    await button(/^Settings/).click();
    await button("Backup").waitFor();
  }
  async function seed() {
    for (const id of [card.frontImgId, card.backImgId]) await api(url, "images/" + id, { dataUrl: photo });
    await api(url, "items", card);
  }
  return { page, url, home, settings, seed, button, tab };
}

test("a failed order refresh, empty response and recovery never write back to the database", async (t) => {
  const { page, url, home, tab, button } = await open(t);
  for (const id of ["first", "second"]) await api(url, "orders", { id, platform: "ebay", salePrice: 30 });
  await home();
  const writes = [];
  page.on("request", (req) => {
    if (req.method() !== "GET" && req.url().includes("/api/")) writes.push(req.method() + " " + req.url());
  });
  const cached = () => page.evaluate(() => JSON.parse(localStorage.getItem("cv8_orders")).data.length);
  for (const response of [{ status: 503, json: {} }, { json: [{}] }, { json: [] }, null]) {
    if (response) await page.route("**/api/orders", (r) => r.fulfill(response), { times: 1 });
    const read = page.waitForResponse("**/api/orders");
    if (await tab("Sales").getAttribute("aria-selected") !== "true") await tab("Sales").click();
    else if (await button("Retry refresh").isVisible()) await button("Retry refresh").click();
    else { await tab("Home").click(); await tab("Sales").click(); }
    await read;
    // Observe any writes that the 500 ms debounce could schedule.
    await page.waitForTimeout(800);
    assert.equal(await cached(), response?.json?.length === 0 ? 0 : 2);
    assert.equal((await api(url, "orders")).length, 2);
    assert.deepEqual(writes, []);
  }
});

test("lost confirmation followed by failed inventory refresh preserves one linked sale and both cards", async (t) => {
  const { page, url, home, tab, button, seed } = await open(t);
  await seed();
  await api(url, "items", { id: "other", name: "Still available" });
  await api(url, "listings", { id: "draft", cardId: card.id, cardName: card.name, platform: "ebay", format: "fixed", startPrice: 50, status: "draft" });
  await home();
  await tab("Sales").click();
  await button("Sold").click();
  await page.getByPlaceholder("CP123456789CA").fill("TRACK-ONE");
  const methods = [];
  page.on("request", (req) => { if (req.method() !== "GET") methods.push(req.method() + " " + new URL(req.url()).pathname); });
  await page.route("**/api/sales/manual", async (route) => {
    const committed = await route.fetch();
    assert.equal(committed.status(), 201);
    await route.abort();
  }, { times: 1 });
  await button("Confirm Sale").click();
  await page.getByText(/Sale could not be confirmed/).waitFor();
  await page.route("**/api/items", (r) => r.fulfill({ status: 503, json: {} }), { times: 1 });
  await button("Confirm Sale").click();
  await button("Retry refresh").waitFor();
  await page.waitForTimeout(800);
  assert.deepEqual(methods, ["POST /api/sales/manual", "POST /api/sales/manual"]);
  const sales = await api(url, "sales"), orders = await api(url, "orders");
  assert.equal(sales.length, 1);
  assert.equal(orders.length, 1);
  assert.equal(sales[0].orderId, orders[0].id);
  assert.equal(orders[0].saleId, sales[0].id);
  assert.equal(orders[0].itemId, card.id);
  assert.equal(orders[0].trackingNumber, "TRACK-ONE");
  assert.deepEqual((await api(url, "items")).map((row) => row.id).sort(), ["one", "other"]);
});

test("backup on a fresh browser restores both photos, including when the target already has cards", async (t) => {
  const { page, seed, home, settings, button } = await open(t);
  await seed();
  await home();
  await settings();
  const downloaded = page.waitForEvent("download");
  await button("Backup").click();
  const buffer = await readFile(await (await downloaded).path());
  assert.deepEqual(JSON.parse(buffer).images, { img_one_front: photo, img_one_back: photo });
  for (const existing of [false, true]) {
    const target = await server(t);
    if (existing) await api(target, "items", { id: "newer", name: "Newer" });
    await home(target);
    await settings();
    page.once("dialog", (d) => d.accept());
    await page.locator('input[accept=".json"]').setInputFiles({ name: "backup.json", mimeType: "application/json", buffer });
    await page.getByText(/Backup restored|Missing records restored/).waitFor();
    assert.equal((await api(target, "items")).length, existing ? 2 : 1);
    for (const id of [card.frontImgId, card.backImgId]) {
      const response = await fetch(target + "/api/images/" + id);
      assert.ok(response.ok);
      assert.equal(Buffer.from(await response.arrayBuffer()).toString("base64"), photo.split(",")[1]);
    }
  }
});

test("sign-in and reload show the same inventory and authenticated thumbnails", async (t) => {
  const { page, url, seed, button, tab } = await open(t);
  await seed();
  await api(url, "auth/setup", { password: "local-test-password" });
  const denied = [];
  page.on("response", (r) => { if (r.status() === 401) denied.push(r.url()); });
  await page.goto(url);
  await page.getByPlaceholder("Enter your password").fill("local-test-password");
  await button("Sign In").click();
  for (let round = 0; round < 2; round++) {
    if (round) await page.reload();
    await page.locator(".seller-stages").waitFor();
    await tab("Cards").click();
    await page.locator(".catalog-photo img").waitFor();
    assert.equal(await page.locator(".catalog-card-name").innerText(), card.name);
  }
  assert.deepEqual(denied, []);
});

test("a phone-sized screen opens batch capture in one tap and saves a pair as one card", async (t) => {
  const { page, home, button, tab } = await open(t);
  await home();
  await button("Scan a batch").click();
  await page.getByText("Batch capture", { exact: true }).waitFor();
  const input = page.locator("input[capture]");
  const file = { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(photo.split(",")[1], "base64") };
  await input.setInputFiles(file);
  await button("Save front only").waitFor();
  await input.setInputFiles(file);
  await button("Review 1 card").click();
  await button(/Needs review 1/).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await home();
  await tab("Batch").click();
  await button(/Needs review 1/).waitFor();
});

test("an offline sale stays atomic when preparing a second card before reconnecting", async (t) => {
  const { page, url, home, tab, button } = await open(t);
  await api(url, "items", { id: card.id, name: card.name });
  await api(url, "listings", { id: "draft", cardId: card.id, cardName: card.name, platform: "ebay", format: "fixed", startPrice: 50, status: "draft" });
  await home();
  await page.route("**/api/items", (r) => r.fulfill({ status: 503, json: {} }), { times: 2 });
  await home();
  await button("Reconnect").waitFor();
  await tab("Cards").click();
  await page.locator('input[accept*=".csv"]').setInputFiles({
    name: "collection.csv", mimeType: "text/csv", buffer: Buffer.from("Name,Notes\r\nAnother,offline\r\n"),
  });
  await button("Import 1 row").click();
  await page.locator(".catalog-card-name", { hasText: "Another" }).waitFor();
  await tab("Sales").click();
  await button("Sold").click();
  await button("Confirm Sale").click();
  await page.getByText(/Sale and order saved/).waitFor();
  await tab("Home").click();
  await button(/Prepare cards/).click();
  await page.getByLabel("Asking price for Another").fill("30");
  await page.getByLabel("Condition for Another").selectOption("near_mint");
  await page.locator(".seller-card-select input").first().check();
  await page.locator(".seller-save-bar input").check();
  await button("Save 1 draft").click();
  await page.getByText(/1 draft saved/).waitFor();
  await home();
  assert.equal((await api(url, "sales")).length, 1);
  assert.equal((await api(url, "orders")).length, 1);
  assert.equal((await api(url, "items")).length, 2);
  assert.equal((await api(url, "listings")).length, 2);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("cv8_pendingWrites")).data), []);
});

async function installCamera(page, name, platform) {
  // Exercise a real video element, canvas and MediaStream. Only the device
  // list and camera driver are simulated. Never request physical devices.
  await page.addInitScript(({ name, platform }) => {
    Object.defineProperty(navigator, "platform", { value: platform });
    const camera = { kind: "videoinput", deviceId: "phone", label: name };
    const devices = new EventTarget();
    devices.enumerateDevices = async () => [
      { kind: "videoinput", deviceId: "webcam", label: "Laptop camera" }, camera,
    ];
    const requests = [];
    window.phoneTest = { requests };
    devices.getUserMedia = async (options) => {
      requests.push(options);
      if (options.video?.deviceId?.exact !== "phone" || options.audio !== false) throw Error("Unexpected source");
      const bitmap = document.createElement("canvas");
      bitmap.width = 800;
      bitmap.height = 600;
      const ctx = bitmap.getContext("2d");
      function paint() {
        ctx.fillStyle = "#216055";
        ctx.fillRect(0, 0, 800, 600);
        ctx.fillStyle = window.phoneTest.paper || "white";
        ctx.fillRect(250, 90, 300, 420);
      }
      paint();
      const stream = bitmap.captureStream(20);
      const track = stream.getVideoTracks()[0];
      const timer = setInterval(() => track.readyState === "live" ? paint() : clearInterval(timer), 50);
      Object.defineProperty(track, "label", { value: name });
      const settings = { deviceId: "phone", width: 800, height: 600, focusMode: "continuous", focusDistance: 1 };
      track.getCapabilities = () => ({ focusMode: ["continuous", "manual"], focusDistance: { min: 0, max: 2, step: 0.1 } });
      track.getSettings = () => ({ ...settings });
      track.applyConstraints = async ({ advanced }) => Object.assign(settings, ...advanced);
      Object.assign(window.phoneTest, { settings, track });
      return stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { value: devices });
    Object.defineProperty(window, "ImageCapture", { value: undefined });
  }, { name, platform });
}

for (const [platform, name] of [["MacIntel", "Studio iPhone Camera"], ["Win32", "Camo"]]) {
  test(platform + " simulated iPhone source supports framing, focus, two keyboard shots and disconnect", async (t) => {
    const { page, home, button } = await open(t);
    await page.setViewportSize({ width: 1280, height: 900 });
    await installCamera(page, name, platform);
    await home();
    await button("Scan a batch").click();
    await button("Connect iPhone").click();
    await button(/Capture front/).waitFor();
    await page.getByText("Camera settings", { exact: true }).click();
    await page.getByLabel("Focus", { exact: true }).selectOption("manual");
    await page.getByLabel(/Focus distance/).waitFor();
    assert.equal(await page.evaluate(() => window.phoneTest.settings.focusMode), "manual");
    await button("Rotate 90°").click();
    await page.getByLabel("Centre crop").press("ArrowRight");
    const preview = await page.locator(".camera-preview").boundingBox();
    assert.ok(Math.abs(preview.width / preview.height - 545 / 727) < 0.002);
    await page.locator("video").click();
    await page.keyboard.press("Space");
    const front = page.getByAltText("Unsaved card front");
    await front.waitFor();
    assert.deepEqual(await front.evaluate(async (img) => {
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }), [545, 727]);
    await button(/Capture back/).waitFor();
    // Hold the first save acknowledgement, just as a busy device can. An
    // optimistic batch count must not signal readiness for the next shot.
    await page.evaluate(() => {
      const proto = IDBTransaction.prototype;
      const original = Object.getOwnPropertyDescriptor(proto, "oncomplete");
      Object.defineProperty(proto, "oncomplete", {
        ...original, set(handler) {
          if (this.mode !== "readwrite" || !this.objectStoreNames.contains("batch_sessions")) {
            return original.set.call(this, handler);
          }
          Object.defineProperty(proto, "oncomplete", original);
          original.set.call(this, (event) => { window.phoneTest.finishSave = () => handler.call(this, event); });
        },
      });
    });
    await page.keyboard.press("Space");
    const progress = page.locator(".capture-progress");
    await page.waitForFunction(() => !!window.phoneTest.finishSave);
    await progress.getByText(/Saving pair/).waitFor();
    assert.equal(await progress.locator("strong").innerText(), "0 in batch");
    await page.evaluate(() => window.phoneTest.finishSave());
    await progress.getByText("1 in batch").waitFor();
    await page.keyboard.press("Space");
    await progress.getByText(/Flip for the back/).waitFor();
    await page.keyboard.press("Space");
    await progress.getByText("2 in batch").waitFor();
    const progressBox = await progress.boundingBox();
    assert.ok(progressBox.y > 0 && progressBox.y + progressBox.height < 840);
    assert.equal(await page.evaluate(() => window.phoneTest.requests.length), 1);
    await button("Stop camera").click();
    assert.equal(await page.evaluate(() => window.phoneTest.track.readyState), "ended");
    await button("Connect iPhone").click();
    await button(/Capture front/).waitFor();
    await page.evaluate(() => window.phoneTest.track.dispatchEvent(new Event("ended")));
    await page.getByText(/Camera disconnected/).waitFor();
    assert.equal(await page.locator("video").isVisible(), false);
    await button("Review 2 cards").click();
    await button(/Needs review 2/).waitFor();
  });
}

const rookie = {
  name: "Olivia Lake", year: "2024", set: "Premier", number: "215", type: "sports",
  confidence: "high", evidence: "Back #215 Base", variantStatus: "base", uncertainties: [],
};

test("Settings stores a masked OpenAI key on the server and provider changes withdraw automatic consent", async (t) => {
  const { page, home, settings, tab, button, url } = await open(t);
  const fake = "sk-proj-browser-test-not-a-real-key";
  await home();
  await settings();
  const field = page.getByLabel("OpenAI API key", { exact: true });
  assert.equal(await field.getAttribute("type"), "password");
  await field.fill(fake);
  await button("Save OpenAI key").click();
  await page.getByText("OpenAI API key saved", { exact: true }).waitFor();
  assert.equal(await field.inputValue(), "");
  const state = await api(url, "ai/status");
  assert.equal(state.openai.configured, true);
  assert.ok(!JSON.stringify(state).includes(fake));
  assert.ok(!JSON.stringify(await api(url, "settings")).includes(fake));
  assert.ok(!await page.evaluate((key) => JSON.stringify(localStorage).includes(key), fake));
  await tab("Batch").click();
  const method = page.getByLabel("Identification method");
  await method.waitFor();
  assert.equal(await method.inputValue(), "openai");
  const toggle = page.getByRole("checkbox", { name: "Auto-identify new pairs" });
  await toggle.check();
  await method.selectOption("local");
  assert.equal(await toggle.isChecked(), false);
  await tab("Scan").click();
  await method.waitFor();
  assert.equal(await method.inputValue(), "local");
  assert.equal(await toggle.isChecked(), false);
});

test("batch photography continues during identification, matches the right pair and gates uncertain finishes", async (t) => {
  const { page, home, button, tab } = await open(t);
  await page.setViewportSize({ width: 1280, height: 900 });
  await installCamera(page, "Camo", "Win32");
  const calls = [], posts = [];
  let finishFirst;
  const hold = new Promise((resolve) => { finishFirst = resolve; });
  await page.route("**/api/ai/status", (route) => route.fulfill({ json: { configured: true, openai: { configured: true }, anthropic: { configured: false } } }));
  await page.route("**/api/ai/identify", async (route) => {
    const data = route.request().postDataJSON();
    calls.push(data);
    const first = calls.length === 1;
    if (first) await hold;
    const headers = { "X-CardVault-Input-Tokens": "1400", "X-CardVault-Output-Tokens": "150" };
    await route.fulfill({ headers, json: first ? rookie : { ...rookie, name: "Second card", confidence: "medium", variantStatus: "unclear", uncertainties: ["Check the foil."] } });
  });
  await home();
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  await page.evaluate(() => localStorage.setItem("cv8_openaiCostSettings", JSON.stringify({ warning: 0.0003 })));
  await button("Scan a batch").click();
  await page.getByText(/Unmatched pairs go to OpenAI/).waitFor();
  await page.getByRole("checkbox", { name: "Auto-identify new pairs" }).check();
  await button("Connect iPhone").click();
  await button(/Capture front/).waitFor();
  const progress = page.locator(".capture-progress");
  const pair = async (count) => {
    await page.locator("video").click();
    await page.keyboard.press("Space");
    await button("Save front only").waitFor();
    await page.keyboard.press("Space");
    await progress.getByText(count + " in batch").waitFor();
  };
  try {
    await pair(1);
    await progress.getByText(/1 identifying/).waitFor();
    await page.evaluate(() => { window.phoneTest.paper = "yellow"; });
    await page.locator("video").evaluate((video) => new Promise((resolve) => video.requestVideoFrameCallback(() =>
      video.requestVideoFrameCallback(() => resolve()))));
    await pair(2);
    await progress.getByText(/Second card/).waitFor();
    await page.getByText(/Estimated OpenAI spending since reset has reached/).waitFor();
    await button("Review 2 cards").click();
    await page.getByText(/Check the foil/).waitFor();
  } finally { finishFirst(); }
  const first = page.locator(".batch-row").first();
  await first.getByText("Olivia Lake", { exact: true }).waitFor();
  assert.equal(calls.length, 2);
  assert.ok(calls.every((body) => body.provider === "openai" && body.front && body.back && Object.keys(body).length === 3));
  await first.getByRole("button", { name: "Confirm identity" }).click();
  await first.locator("summary").first().click();
  assert.equal(await first.getByLabel("Selling price (CAD)").inputValue(), "");
  assert.equal(await first.getByLabel("I inspected this condition").isChecked(), false);
  await button(/Check matches 1/).click();
  assert.equal(await page.locator(".batch-row").count(), 1);
  assert.equal(await button("Confirm identity").count(), 0);
  await home();
  await tab("Batch").click();
  await first.getByText("Olivia Lake", { exact: true }).waitFor();
  await page.getByText(/Check the foil/).waitFor();
  assert.deepEqual(posts, ["/api/ai/identify", "/api/ai/identify"]);
});

for (const source of ["your collection", "hockey.csv"]) {
test("real local OCR reads a synthetic back via " + source + " without a paid call, even with OpenAI enabled", async (t) => {
  const { page, home, tab, url, settings, button } = await open(t);
  if (source === "your collection") {
    await api(url, "items", { id: "ref", name: rookie.name, year: rookie.year, cardSet: rookie.set, cardNumber: rookie.number, parallel: "Gold" });
  } else {
    await home();
    await settings();
    await page.getByText("Import a checklist", { exact: true }).click();
    await page.getByLabel("Checklist file").setInputFiles({
      name: source, mimeType: "text/csv", buffer: Buffer.from("Player,Card Number,Parallel,Artist,Design Year\nOlivia Lake,215,Gold,Example Artist,1984/87\nTest Rookie,007,Blue,Second Artist,1992\n"),
    });
    await page.getByLabel("Default set").fill("Premier");
    await page.getByLabel("Default year or season").fill("2024");
    await button("Preview checklist").click();
    await page.getByText(/Test Rookie.+#007/).waitFor();
    await page.getByText(/Example Artist.*1984.87.*Gold/).waitFor();
    await button("Save checklist").click();
    await page.getByText(/hockey.csv · 2 reference cards/).waitFor();
    assert.equal((await api(url, "items")).length, 0);
  }
  await page.route("**/api/ai/status", (route) => route.fulfill({ json: { configured: true, openai: { configured: true }, anthropic: { configured: false } } }));
  await home();
  const paid = [], external = [];
  page.on("request", (request) => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith(url + "/")) external.push(request.url());
    if (request.method() === "POST" && request.url().includes("/api/ai")) paid.push(request.url());
  });
  await page.route("**/api/ai/identify", (route) => route.fulfill({ status: 422, json: {} }));
  await tab("Batch").click();
  await page.getByText(/Unmatched pairs go to OpenAI/).waitFor();
  await page.getByRole("checkbox", { name: "Auto-identify new pairs" }).check();
  await page.getByLabel("Front/back pairs in selection order").check();
  const back = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 920; canvas.height = 1000;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, 920, 1000);
    ctx.fillStyle = "black"; ctx.font = "bold 76px sans-serif";
    ["OLIVIA LAKE", "PREMIER", "2024", "No. 215"].forEach((text, i) => ctx.fillText(text, 100, 150 + i * 190));
    return canvas.toDataURL();
  });
  const files = (backData) => [photo, backData].map((url, i) => ({
    name: i + ".png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1], "base64"),
  }));
  const upload = page.locator(".batch-intake input[type=file]");
  await upload.setInputFiles(files(back));
  await page.getByText("Local match from " + source + " · No API call").waitFor({ timeout: 35000 });
  const row = page.locator(".batch-row").first();
  await row.locator("summary").first().click();
  assert.equal(await row.getByLabel("Card number").inputValue(), "215");
  assert.equal(await row.getByLabel("Parallel / variant").inputValue(), "");
  assert.equal(await row.getByLabel("Exact identity and variant reviewed").isChecked(), false);
  const dashboard = page.getByRole("region", { name: "Batch performance" });
  await dashboard.getByText("1 of 1 reads").waitFor();
  await dashboard.getByText("1 OpenAI call avoided").waitFor();
  await dashboard.getByText("1 timed read").waitFor();
  await dashboard.getByText("Confirm a match to start").waitFor();
  if (source === "hockey.csv") {
    await row.getByRole("group", { name: "Checklist reference" }).getByText(/Example Artist.*1984.87.*Gold/).waitFor();
  }
  await row.getByLabel("Exact identity and variant reviewed").check();
  await dashboard.getByText("1 of 1 unchanged").waitFor();
  await row.getByLabel("Card number").fill("0215");
  await dashboard.getByText("Confirm a match to start").waitFor();
  await row.getByLabel("Exact identity and variant reviewed").check();
  await dashboard.getByText("0 of 1 unchanged").waitFor();
  await page.getByLabel("Identification method").selectOption("local");
  await page.getByRole("checkbox", { name: "Auto-identify new pairs" }).check();
  await upload.setInputFiles(files(photo));
  await page.getByText(/No unique local match/).waitFor();
  await dashboard.getByText("1 of 2 reads").waitFor();
  await dashboard.getByText("1 matched without a new API call · 1 failed").waitFor();
  assert.ok(await dashboard.evaluate((panel) => panel.scrollWidth <= panel.clientWidth));
  await home();
  await tab("Batch").click();
  await dashboard.getByText("0 of 1 unchanged").waitFor();
  await dashboard.getByText("1 OpenAI call avoided").waitFor();
  assert.deepEqual(paid, []);
  assert.deepEqual(external, []);
  if (source === "hockey.csv") {
    await settings();
    page.once("dialog", (dialog) => dialog.accept());
    await button("Remove hockey.csv").click();
    await button("Remove hockey.csv").waitFor({ state: "detached" });
    assert.equal((await api(url, "items")).length, 0);
    assert.equal((await api(url, "listings")).length, 0);
  }
});
}

async function openSingleScan(t) {
  const { page, home, button, tab, url } = await open(t);
  const calls = [], posts = [];
  await page.route("**/api/ai/status", (route) => route.fulfill({ json: {
    configured: false, openai: { configured: true }, anthropic: { configured: false },
  } }));
  await page.route("**/api/ai", (route) => route.abort());
  await page.route("**/api/ai/identify", (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: {
      name: "Test Rookie", set: "Premier", year: "2024", number: "007", type: "sports",
      manufacturer: "Example", sport: "Hockey", team: "Blue", confidence: "medium",
      evidence: "The back shows #007.", variantStatus: "unclear", uncertainties: ["Check the finish."],
    } });
  });
  await home();
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  await tab("Scan").click();
  await page.getByText(/Unmatched pairs go to OpenAI/).waitFor();
  async function upload(side, color) {
    const dataUrl = await page.evaluate((fill) => {
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = 640;
      const context = canvas.getContext("2d");
      context.fillStyle = fill;
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL();
    }, color);
    const input = page.locator("input[capture]:enabled");
    await input.waitFor({ state: "attached" });
    await input.setInputFiles({
      name: side + ".png", mimeType: "image/png", buffer: Buffer.from(dataUrl.split(",")[1], "base64"),
    });
    await button("Retake " + side).waitFor();
    return dataUrl;
  }
  return { page, button, upload, calls, posts, url };
}

for (const action of ["Save Card", "Save Only"]) {
  test(action + " retains both photos on upload failure and reuses one card ID after a lost response", async t => {
    const { page, url, button, upload } = await openSingleScan(t);
    await upload("front", "blue");
    await upload("back", "green");
    await button("Skip").click();
    await button("Continue").click();
    const name = page.getByLabel("Name *", { exact: true });
    await name.fill("Corrected player");
    if (action === "Save Only") await button("Create Listing").click();
    const uploadIds = [];
    await page.route("**/api/images/*", route => {
      if (route.request().method() !== "POST") return route.continue();
      uploadIds.push(route.request().url());
      if (uploadIds.length === 2) return route.fulfill({ status: 503, json: { error: "Test photo unavailable" } });
      return route.continue();
    });
    await button(action).click();
    await page.getByText(/Test photo unavailable/).waitFor();
    assert.equal((await api(url, "items")).length, 0);
    if (action === "Save Card") assert.equal(await name.inputValue(), "Corrected player");
    let lost = false;
    await page.route("**/api/items", async route => {
      if (lost || route.request().method() !== "POST") return route.continue();
      lost = true;
      const response = await route.fetch();
      assert.equal(response.ok(), true);
      return route.fulfill({ status: 502, json: { error: "Lost response" } });
    });
    await button(action).click();
    await page.getByText(/Lost response/).waitFor();
    const [saved] = await api(url, "items");
    assert.equal(saved.name, "Corrected player");
    // Force failure of the catalog cache only, after confirmed persistence.
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (["cv8_catalog", "cv8_snapshot_catalog"].includes(key)) throw new DOMException("Full", "QuotaExceededError");
        return write.call(this, key, value);
      };
    });
    await button(action).click();
    await page.getByText(/Saved: Corrected player/).waitFor();
    await page.getByText(/Offline copy unavailable/).waitFor();
    assert.equal(new Set(uploadIds).size, 2);
    assert.deepEqual((await api(url, "items")).map(item => item.id), [saved.id]);
    assert.equal((await api(url, "listings")).length, 0);
    const bytes = await Promise.all([saved.frontImgId, saved.backImgId].map(async id => {
      const response = await fetch(url + "/api/images/" + id);
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer());
    }));
    assert.notDeepEqual(bytes[0], bytes[1]);
    await page.reload();
    await page.getByRole("tab", { name: "Cards", exact: true }).click();
    await page.locator(".catalog-entry").filter({ hasText: saved.name }).waitFor();
  });
}

test("Scan sends only an opted-in pair, reuses it on retake and preserves corrections without pricing", async (t) => {
  const { page, button, upload, calls, posts } = await openSingleScan(t);
  const consent = page.getByRole("checkbox", { name: "Auto-identify new pairs" });
  assert.equal(await consent.isChecked(), false);
  await upload("front", "white");
  await consent.check();
  const back = await upload("back", "green");
  await button("Retake front").click();
  const front = await upload("front", "blue");
  const suggestion = page.getByRole("region", { name: "Suggested card" });
  await suggestion.getByText("Test Rookie").waitFor();
  await suggestion.getByText("Check the finish.").waitFor();
  assert.deepEqual(calls, [{ provider: "openai", front, back }]);
  assert.equal(await button("ID Only").isDisabled(), true);
  assert.equal(await button("Visual Search").isDisabled(), true);
  await button("Skip").click();
  await page.getByText("Identify & Price", { exact: true }).waitFor();
  await suggestion.getByText("Test Rookie").waitFor();
  await button("Step 1: Capture").click();
  await suggestion.getByText("Test Rookie").waitFor();
  await button("Skip").click();
  await button("Use suggestion").click();
  assert.equal(calls.length, 1);
  await page.getByText("Card Details", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Card #").inputValue(), "007");
  assert.equal(await page.getByLabel("Manufacturer").inputValue(), "Example");
  const name = page.getByLabel("Name *", { exact: true });
  await name.fill("My correction");
  await button("Step 1: Capture").click();
  await button("Retake back").click();
  await upload("back", "green");
  await button("Use suggestion").click();
  assert.equal(await name.inputValue(), "My correction");
  await button("Step 2: Identify").click();
  assert.equal(await button("Search prices with Anthropic").isDisabled(), true);
  await page.getByPlaceholder("Card name or search...").press("Enter");
  await page.getByText(/Optional AI pricing requires Anthropic/).waitFor();
  await page.reload();
  await page.locator(".seller-stages").waitFor();
  await page.getByRole("tab", { name: "Scan", exact: true }).click();
  await page.getByText(/Unmatched pairs go to OpenAI/).waitFor();
  await upload("front", "blue");
  await upload("back", "green");
  await page.getByText(/Reused identical photos/).waitFor();
  assert.equal(calls.length, 1);
  assert.deepEqual(posts, ["/api/ai/identify"]);
});

test("Scan keeps front-only ID explicit with automatic identification off", async (t) => {
  const { page, button, upload, calls, posts } = await openSingleScan(t);
  const front = await upload("front", "orange");
  assert.equal(calls.length, 0);
  await button("ID Only").click();
  await page.getByText("Identify & Price", { exact: true }).waitFor();
  assert.deepEqual(calls, [{ provider: "openai", front, back: null }]);
  assert.equal(await button("ID Only").isDisabled(), true);
  assert.deepEqual(posts, ["/api/ai/identify"]);
});

test("a set lock reuses the number box and matches an unlabelled code locally", async (t) => {
  const { page, url, home, tab, button } = await open(t);
  await api(url, "items", { id: "example", name: "Test Rookie", year: "2024", cardSet: "Premier", cardNumber: "007", parallel: "Gold" });
  await page.route("**/api/ai/status", (r) => r.fulfill({ json: { configured: true, openai: { configured: true }, anthropic: { configured: false } } }));
  const paid = [];
  await page.route("**/api/ai/identify", (route) => { paid.push(route.request().url()); return route.fulfill({ status: 422, json: {} }); });
  await home();
  await tab("Batch").click();
  await page.getByText(/Unmatched pairs go to OpenAI/).waitFor();
  await page.getByRole("checkbox", { name: "Auto-identify new pairs" }).check();
  await page.getByLabel("Front/back pairs in selection order").check();
  const back = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000; canvas.height = 650;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, 1000, 650);
    ctx.fillStyle = "black"; ctx.font = "bold 56px Arial";
    ctx.fillText("TEST ROOKIE", 40, 112);
    ctx.fillText("007", 40, 304);
    return canvas.toDataURL();
  });
  const files = [photo, back].map((data, i) => ({
    name: i + ".png", mimeType: "image/png", buffer: Buffer.from(data.split(",")[1], "base64"),
  }));
  const lock = page.locator(".set-lock");
  await lock.locator("summary").click();
  await lock.getByLabel("Set name").fill("Premier");
  await lock.getByLabel("Issue year").fill("2024");
  await lock.getByLabel("Upload sample back").setInputFiles(files[1]);
  const area = lock.getByRole("group", { name: "Draw number area" });
  await area.getByRole("img").waitFor();
  await area.scrollIntoViewIfNeeded();
  const box = await area.boundingBox();
  await page.mouse.move(box.x + box.width * 0.02, box.y + box.height * 0.36);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.155, box.y + box.height * 0.51);
  await page.mouse.up();
  await lock.getByText("Number area selected").waitFor();
  await button("Lock set").click();
  await lock.getByText(/2024 · Premier · Number area saved/).waitFor();
  await page.locator(".batch-intake input[type=file]").setInputFiles(files);
  const row = page.locator(".batch-row").first();
  await row.getByText(/#007 in the saved number area/).waitFor({ timeout: 35000 });
  await row.locator("summary").first().click();
  assert.equal(await row.getByLabel("Card number").inputValue(), "007");
  assert.equal(await row.getByLabel("Parallel / variant").inputValue(), "");
  assert.equal(await row.getByLabel("Exact identity and variant reviewed").isChecked(), false);
  assert.deepEqual(paid, []);
  await lock.locator("summary").click();
  await button("Unlock set").click();
  await lock.getByText("Set lock · Off").click();
  await lock.getByLabel("Set name").fill("Premier");
  await lock.getByLabel("Issue year").fill("2024");
  await lock.getByText("Number area selected").waitFor();
  await button("Clear number area").click();
  await button("Lock set").click();
  await lock.getByText("Set lock · 2024 · Premier", { exact: true }).waitFor();
});

test("hands-free batch waits for an empty mat, flip, durable save and removal before rearming", async (t) => {
  const { page, button, home } = await open(t);
  await installCamera(page, "Camo", "Win32");
  await home();
  const calls = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/ai")) calls.push(request.url());
  });
  await button("Scan a batch").click();
  await button("Connect iPhone").click();
  const paint = (color) => page.evaluate((value) => { window.phoneTest.paper = value; }, color);
  const clear = () => paint("#216055");
  const cue = page.locator(".camera-auto-cue");
  const waitForCue = (text) => cue.filter({ hasText: text }).waitFor();
  const progress = page.locator(".capture-progress");
  await button("Start hands-free").click();
  await waitForCue("Clear the mat");
  await clear();
  await waitForCue("Place the front");
  await paint("white");
  await waitForCue("Front captured");
  await page.waitForTimeout(1200);
  assert.equal(await progress.locator("strong").innerText(), "0 in batch");
  await button("Pause hands-free").click();
  await paint("yellow");
  await page.waitForTimeout(1200);
  assert.ok(await button("Save front only").isVisible());
  await page.evaluate(() => {
    const proto = IDBTransaction.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "oncomplete");
    Object.defineProperty(proto, "oncomplete", {
      ...original, set(handler) {
        if (this.mode !== "readwrite" || !this.objectStoreNames.contains("batch_sessions")) {
          return original.set.call(this, handler);
        }
        Object.defineProperty(proto, "oncomplete", original);
        original.set.call(this, (event) => { window.phoneTest.finishSave = () => handler.call(this, event); });
      },
    });
  });
  await button("Resume hands-free").click();
  await page.waitForFunction(() => !!window.phoneTest.finishSave);
  await progress.getByText(/Saving pair/).waitFor();
  assert.equal(await progress.locator("strong").innerText(), "0 in batch");
  await page.evaluate(() => window.phoneTest.finishSave());
  await waitForCue("Pair saved");
  assert.equal(await progress.locator("strong").innerText(), "1 in batch");
  await paint("white");
  await page.waitForTimeout(1400);
  assert.equal(await page.getByAltText("Unsaved card front").count(), 0);
  await clear();
  await waitForCue("Place the front");
  await paint("white");
  await waitForCue("Front captured");
  await paint("yellow");
  await progress.getByText("2 in batch").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await button("Stop hands-free").click();
  await button("Start hands-free").click();
  await page.evaluate(() => window.phoneTest.track.dispatchEvent(new Event("ended")));
  await page.getByText(/Camera disconnected/).waitFor();
  await button("Connect iPhone").click();
  await button("Start hands-free").waitFor();
  assert.deepEqual(calls, []);
});

test("picking list sorts paid cards by location, keeps parcel references and prints without shipping changes", async (t) => {
  const { page, home, button, tab } = await open(t);
  const data = {
    items: [
      { id: "late", name: "Last slot", storageLocation: "Box 10", number: "012" },
      { id: "early", name: "First slot", storageLocation: "Box 2" },
      { id: "missing", name: "Check location" },
    ],
    orders: [
      { id: "parcel", paymentStatus: "paid", itemId: "late", storageLocation: "Box 10", externalOrderId: "A-123", buyerHandle: "PRIVATE-BUYER" },
      { id: "single", paymentStatus: "paid", itemId: "early", fulfillmentStatus: "label_purchased" },
      { id: "unpaid", paymentStatus: "pending", itemId: "early" },
      { id: "sent", paymentStatus: "paid", fulfillmentStatus: "shipped", itemId: "early" },
    ],
    sales: [
      { id: "a", cardId: "late", orderId: "parcel" },
      { id: "b", cardId: "missing", orderId: "parcel" },
    ],
  };
  for (const [key, json] of Object.entries(data)) await page.route("**/api/" + key, (route) => route.fulfill({ json }));
  await home();
  const writes = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/")) writes.push(request.url());
  });
  await page.locator(".pick-list summary").click();
  const list = page.locator(".pick-list");
  await list.getByText("Location missing").waitFor();
  assert.deepEqual(await list.locator(".pick-line > strong").allTextContents(), ["Box 2", "Box 10", "Location missing"]);
  assert.equal(await list.getByText(/Order A-123/).count(), 2);
  await list.getByRole("checkbox").first().check();
  await list.getByText("1 of 3 picked").waitFor();
  await page.evaluate(() => { window.print = () => { window.didPrint = true; }; });
  await button("Print picking list").click();
  assert.equal(await page.evaluate(() => window.didPrint), true);
  await page.emulateMedia({ media: "print" });
  await page.locator(".pick-print").waitFor();
  assert.equal(await page.locator(".seller-stages").isVisible(), false);
  assert.equal(await page.locator(".pick-print .pick-line").count(), 3);
  assert.doesNotMatch(await page.locator(".pick-print").innerText(), /PRIVATE-BUYER|unpaid|sent/i);
  await page.emulateMedia({ media: "screen" });
  await button("Clear checks").click();
  await list.getByText("0 of 3 picked").waitFor();
  await tab("Sales").click();
  await button(/^orders$/i).click();
  await list.locator("summary").click();
  await list.getByText("0 of 3 picked").waitFor();
  assert.deepEqual(writes, []);
});

test("paired imports reserve sequential locations, skip inventory and keep edited and removed slots across reload", async (t) => {
  const { page, url, home, tab, button } = await open(t);
  await api(url, "items", { id: "in-box", name: "Existing card", storageLocation: "B-002" });
  await home();
  await tab("Batch").click();
  await page.locator(".storage-sequence summary").click();
  await page.getByLabel("Location prefix").fill("B-");
  await page.getByLabel("Starting number").fill("1");
  await button("Enable numbering").click();
  await page.locator(".storage-sequence summary").getByText(/B-001/).waitFor();
  await page.getByLabel("Front/back pairs in selection order").check();
  const upload = page.locator(".batch-intake input[type=file]");
  const files = Array.from({ length: 4 }, (_, i) => ({
    name: i + ".png", mimeType: "image/png", buffer: Buffer.from(photo.split(",")[1], "base64"),
  }));
  await upload.setInputFiles(files);
  const rows = page.locator(".batch-row");
  await rows.nth(1).waitFor();
  for (const [index, expected] of ["B-001", "B-003"].entries()) {
    await rows.nth(index).locator("summary").first().click();
    assert.equal(await rows.nth(index).getByLabel("Storage location", { exact: true }).inputValue(), expected);
  }
  await rows.first().getByLabel("Storage location", { exact: true }).fill("Special tray");
  await page.getByText("Selling defaults and saved presets", { exact: true }).click();
  await page.getByLabel("Storage location for new cards").fill("Fallback");
  await button("Apply defaults to selected").click();
  assert.equal(await rows.first().getByLabel("Storage location", { exact: true }).inputValue(), "Special tray");
  assert.equal(await rows.nth(1).getByLabel("Storage location", { exact: true }).inputValue(), "B-003");
  page.once("dialog", (dialog) => dialog.accept());
  await rows.nth(1).getByText("Remove from batch").click();
  await rows.nth(1).waitFor({ state: "detached" });
  await page.getByText("Batch saved on this browser and device", { exact: true }).waitFor();
  await home();
  await tab("Batch").click();
  await page.locator(".storage-sequence summary").getByText(/B-004/).waitFor();
  await page.getByLabel("Front/back pairs in selection order").check();
  await upload.setInputFiles(files.slice(0, 2));
  await rows.nth(1).locator("summary").first().click();
  assert.equal(await rows.nth(1).getByLabel("Storage location", { exact: true }).inputValue(), "B-004");
});

test("batch review keeps pricing optional, deduplicates research, and preserves physical copies on hold", async (t) => {
  const { page, home, tab, button } = await open(t);
  const searches = [];
  const headers = { "X-CardVault-Input-Tokens": "1450", "X-CardVault-Output-Tokens": "150" };
  await page.route("**/api/ai/status", (r) => r.fulfill({ json: { openai: { configured: true }, anthropic: { configured: false } } }));
  await page.route("**/api/ai/identify", (r) => r.fulfill({ headers, json: rookie }));
  await page.route("**/api/ai/research", (r) => {
    searches.push(r.request().postDataJSON());
    return r.fulfill({ headers, json: { summary: "C$15 sale [1]", sources: [{ title: "Sample sale", url: "https://www.ebay.ca/itm/100" }] } });
  });
  await home();
  await tab("Batch").click();
  await page.getByRole("checkbox", { name: "Auto-identify new pairs" }).check();
  await page.getByLabel("Front/back pairs in selection order").check();
  const upload = page.locator(".batch-intake input[type=file]");
  const files = ["front", "back"].map((side) => ({
    name: side + ".png", mimeType: "image/png", buffer: Buffer.from(photo.split(",")[1], "base64"),
  }));
  await upload.setInputFiles(files);
  await page.getByText(/Check base cards together/).click();
  await page.locator(".stack-base-list input").check();
  await button("Confirm 1 checked as base").click();
  const rows = page.locator(".batch-row");
  await rows.first().locator("summary").first().click();
  assert.equal(await rows.first().getByLabel("Exact identity and variant reviewed").isChecked(), true);
  assert.equal(await rows.first().getByLabel("I inspected this condition").isChecked(), false);
  await upload.setInputFiles(files);
  await rows.nth(1).getByText(/Reused identical photos/).waitFor();
  assert.equal(await page.locator(".stack-base-list input").count(), 0);
  await rows.nth(1).getByRole("button", { name: "Confirm identity" }).click();
  await rows.nth(1).locator("summary").first().click();
  await page.getByLabel("Inspected photo-card condition").selectOption("near_mint");
  await button("Apply inspected condition (2)").click();
  for (let i = 0; i < 2; i++) {
    const row = rows.nth(i);
    await row.getByLabel("Storage location", { exact: true }).fill("A-00" + (i + 1));
    await row.getByLabel("Estimated postage (CAD)").fill("2");
    await row.getByLabel("Include in paid search preview").check();
  }
  await page.locator(".token-usage summary").click();
  await button("Use selected count (2)").click();
  assert.equal(await page.getByLabel("Cards in batch", { exact: true }).inputValue(), "2");
  await page.getByLabel("Warn at (CAD)").fill("0.01");
  await page.locator(".token-usage summary").click();
  await page.getByText(/Price research · 1 eligible/).click();
  await button("Preview paid searches (1)").click();
  await page.getByText(/US\$0.01 in search fees plus tokens · Estimated total US\$0.010525/).waitFor();
  await page.locator(".stack-approval .cost-warning").waitFor();
  await button("Cancel").click();
  assert.deepEqual(searches, []);
  await button("Preview paid searches (1)").click();
  await button("Run 1 paid search").click();
  await rows.nth(1).getByRole("link", { name: /Sample sale/ }).waitFor();
  assert.equal(searches.length, 1);
  assert.equal(searches[0].card.name, rookie.name);
  assert.equal(searches[0].card.storageLocation, undefined);
  assert.equal(await rows.first().getByLabel("Selling price (CAD)").inputValue(), "");
  await page.locator(".token-usage summary").click();
  await page.getByText(/Photo IDs · 1,600 tokens/).waitFor();
  await page.getByText(/Research · 1,600 tokens/).waitFor();
  await page.getByText(/Estimated OpenAI spending since reset has reached/).waitFor();
  for (let i = 0; i < 2; i++) {
    const row = rows.nth(i);
    await row.getByLabel("Selling price (CAD)").fill("15");
    await row.getByLabel(/I verified this separate copy/).check();
  }
  await page.getByText(/Lots and quantity listings/).click();
  await button("Hold 2 for quantity listing").click();
  await button("Export packing list").waitFor();
  await button("Save quantity draft").waitFor();
  assert.equal(await button("Save selected (0)").isDisabled(), true);
  await page.getByText(/Batch saved on this browser/).waitFor();
  await home();
  await tab("Batch").click();
  await page.getByText(/Lots and quantity listings.*1 held/).waitFor();
  await button("Release group").click();
  await button("Save selected (2)").waitFor();
  assert.equal(await rows.count(), 2);
  assert.equal(searches.length, 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("batch costs stay local, scale with the plan and keep settings separate from recorded usage", async (t) => {
  const { page, home, tab, button } = await open(t);
  const paid = [];
  await page.route("**/api/ai/{identify,research}", (route) => {
    paid.push(route.request().url());
    return route.abort();
  });
  await home();
  await page.evaluate(() => localStorage.setItem("cv8_openaiTokenUsage", JSON.stringify({
    identify: { input: 1500, output: 100, requests: 1 },
    research: { input: 1000, output: 200, requests: 1 },
  })));
  await tab("Batch").click();
  const summary = page.locator(".token-usage summary");
  const calc = page.getByRole("region", { name: "Batch cost calculator" });
  const recorded = page.getByRole("region", { name: "Recorded usage" });
  const field = (name) => calc.getByLabel(name, { exact: true });
  const amount = calc.locator(".cost-total strong");
  await summary.click();
  assert.match(await recorded.innerText(), /US\$0.0104 · C\$0.01456/);
  assert.match(await recorded.innerText(), /0 reported \+ 1 assumed/);
  assert.deepEqual(await calc.locator("tbody tr td:last-child").allTextContents(), ["0.000378", "0.0378", "0.378", "3.78"]);
  await field("Cards in batch").fill("250");
  await field("Local matches (%)").fill("100");
  assert.equal(await amount.innerText(), "C$0.00");
  await field("Paid searches per 100").fill("4");
  assert.equal(await amount.innerText(), "C$0.1474");
  await field("Warn at (CAD)").fill("0.16");
  await calc.getByRole("status").filter({ hasText: /total since reset/ }).waitFor();
  await field("Local matches (%)").fill("101");
  await calc.getByRole("alert").waitFor();
  assert.equal(await amount.count(), 0);
  await calc.getByLabel(/Local matches/).fill("80");
  await button("Edit token estimates & rates").click();
  await field("CAD per USD").fill("1.5");
  await field("Searches / 1,000").fill("20");
  assert.equal(await amount.innerText(), "C$0.3281");
  await calc.getByRole("checkbox", { name: /Use recorded averages/ }).check();
  assert.equal(await field("Image tokens per pair").isDisabled(), true);
  assert.equal(await amount.innerText(), "C$0.318");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await field("Warn at (CAD)").fill("0.03");
  await summary.click();
  await page.getByText(/Estimated OpenAI spending since reset has reached/).waitFor();
  await home();
  await tab("Scan").click();
  await summary.click();
  assert.equal(await amount.innerText(), "C$0.318");
  await button("Reset token counts").click();
  assert.match(await summary.innerText(), /0 tokens recorded/);
  assert.equal(await field("Cards in batch").inputValue(), "250");
  assert.equal(await amount.innerText(), "C$0.3281");
  await button("Edit token estimates & rates").click();
  await button("Restore calculator defaults").click();
  assert.equal(await amount.innerText(), "C$0.378");
  assert.deepEqual(paid, []);
});

test("intake timing follows focused exceptions, pauses across views and keeps confirmed saves", async t => {
  const { page, home, tab, button } = await open(t);
  await home();
  await tab("Batch").click();
  await button("Start timer").click();
  await button("Add manual card").click();
  await button("Add manual card").click();
  await button(/Missing photo · 2 left/).click();
  const rows = page.locator(".batch-row");
  await rows.first().getByRole("button", { name: "Keep in collection" }).click();
  await button(/Missing photo · 1 left/).waitFor();
  assert.equal(await rows.count(), 1);
  await button("Show all cards").click();
  await button(/Verify match · 2 left/).click();
  await rows.first().locator("summary").first().click();
  await rows.first().getByLabel("Card / player name").fill("Practice card");
  // Confirming identity immediately removes the row from this filter.
  await rows.first().getByLabel("Exact identity and variant reviewed").click();
  await button(/Verify match · 1 left/).waitFor();
  await button("Save selected (1)").click();
  await page.getByText(/1 saved while timing/).waitFor();
  await button("Clear finished from queue").click();
  await tab("Home").click();
  await tab("Batch").click();
  await button("Resume timer").click();
  await button("Pause timer").click();
  await button("Finish timing").click();
  const timer = page.getByRole("region", { name: "Intake timer" });
  await timer.getByText(/1 saved while timing/).waitFor();
  await timer.getByText(/Longest review/).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await button("Start new timer").click();
  await timer.getByText(/0 saved while timing/).waitFor();
});

test("a mixed stack transfers paired photos between devices and retries one lost save", async t => {
  const size = process.env.CARDVAULT_STACK_SIZE === "100" ? 100 : 10;
  const keep = size * 7 / 10;
  const { page, url, home, tab, button } = await open(t);
  page.setDefaultTimeout(size === 100 ? 90000 : 20000);
  await home();
  await tab("Batch").click();
  await page.locator(".storage-sequence summary").click();
  await page.getByLabel("Location prefix").fill("R-");
  await page.getByLabel("Starting number").fill("1");
  await button("Enable numbering").click();
  await page.getByLabel("Front/back pairs in selection order").check();
  const images = await page.evaluate(count => Array.from({ length: count }, (_, i) => {
    const c = document.createElement("canvas");
    c.width = 200; c.height = 300;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "hsl(" + i * 18 + ",90%,55%)";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = "black";
    ctx.fillText("Photo " + i, 20, 100);
    return c.toDataURL();
  }), 2 * size);
  await page.locator(".batch-intake input[type=file]").setInputFiles(images.map((photo, i) => ({
    name: i + ".png", mimeType: "image/png", buffer: Buffer.from(photo.split(",")[1], "base64"),
  })));
  const rows = page.locator(".batch-row");
  await rows.nth(size - 1).waitFor();
  for (let i = 0; i < size; i++) {
    const row = rows.nth(i);
    if (i < keep) await row.getByRole("button", { name: "Keep in collection", exact: true }).click();
    await row.locator("summary").first().click();
    await row.getByLabel("Card / player name").fill("Rookie " + Math.max(1, i));
    if (i < 2) await row.getByLabel("Parallel / variant").fill(i ? "Gold" : "Silver");
    if (i >= keep) {
      await row.getByLabel("Inspected condition").selectOption("near_mint");
      await row.getByLabel("I inspected this condition").check();
      await row.getByLabel("Selling price (CAD)").fill("30");
      await row.getByLabel("Estimated postage (CAD)").fill("3");
    }
    await row.getByLabel("Exact identity and variant reviewed").check();
    await row.locator("summary").first().click();
  }
  const submit = "Save selected (" + size + ")";
  await button(submit).waitFor();
  await page.getByText(/Share or resume a batch/).click();
  await button("Share batch").click();
  await button("Update shared batch").waitFor();
  assert.deepEqual(await api(url, "items"), []);
  const other = await page.context().browser().newPage({ viewport: { width: 1280, height: 820 } });
  other.setDefaultTimeout(size === 100 ? 90000 : 18000);
  await other.route("**/*", r => r.request().url().startsWith(url + "/") ? r.continue() : r.abort());
  await other.goto(url);
  await other.locator(".seller-stages").waitFor();
  await other.getByRole("tab", { name: "Batch", exact: true }).click();
  await other.getByText(/Share or resume a batch/).click();
  await other.getByRole("button", { name: "Resume", exact: true }).click();
  const first = other.locator(".batch-row").first();
  await first.locator("summary").first().click();
  await first.getByLabel("Parallel / variant").fill("Ice");
  await first.getByLabel("Exact identity and variant reviewed").check();
  let lost = false;
  await other.route("**/api/batch/cards", async route => {
    if (lost) return route.continue();
    lost = true;
    assert.ok((await route.fetch()).ok());
    return route.fulfill({ status: 503, json: { error: "Retry after interruption" } });
  });
  await other.getByRole("button", { name: submit }).click();
  await other.getByText("Retry after interruption", { exact: true }).waitFor();
  await other.getByRole("button", { name: "Save selected (1)" }).click();
  await other.getByRole("button", { name: "Save selected (0)" }).waitFor();
  await other.getByText(/1 added to collection, 0 drafts saved/).waitFor();
  const catalog = await api(url, "items");
  const listings = await api(url, "listings");
  assert.equal(catalog.length, size);
  assert.deepEqual(catalog.filter(c => c.name === "Rookie 1").map(c => c.parallel).sort(), ["Gold", "Ice"]);
  assert.equal(listings.length, size - keep);
  assert.ok(listings.every(row => row.status === "draft" && !row.externalListingId));
  const ids = catalog.flatMap(card => [card.frontImgId, card.backImgId]);
  assert.equal(new Set(ids).size, 2 * size);
  const photoBytes = await Promise.all(ids.map(async id => {
    const res = await fetch(url + "/api/images/" + id);
    assert.ok(res.ok);
    return Buffer.from(await res.arrayBuffer()).toString("base64");
  }));
  assert.equal(new Set(photoBytes).size, 2 * size);
  t.diagnostic(size + " cards, " + keep + " collection only, " + listings.length + " drafts, " + ids.length + " photos");
  await home();
  await tab("Cards").click();
  await page.getByRole("searchbox", { name: "Search collection" }).fill("R-001");
  await page.waitForFunction(() => document.querySelectorAll(".catalog-entry").length === 1);
  assert.match(await page.locator(".catalog-entry").innerText(), /Rookie 1/);
});

test("an edited copy keeps location and cost through Home draft preparation and a verified backup", async t => {
  const { page, url, home, tab, button, settings } = await open(t);
  await api(url, "items", { id: "rookie", name: "Synthetic Rookie", type: "sports", set: "Futures", year: "2024",
    number: "007", costBasisKnown: false, priceEstimate: { mid: 12 } });
  await home();
  await tab("Cards").click();
  await page.locator(".catalog-entry").click();
  await button("Edit card").click();
  await page.getByLabel("Parallel / variant", { exact: true }).fill("Gold");
  await page.getByLabel("Storage location", { exact: true }).fill("Box 27 · Divider B");
  await page.getByLabel("Cost (CAD)", { exact: true }).fill("3.50");
  await button("Save changes").click();
  await button("Edit card").waitFor();
  await tab("Home").click();
  await page.getByLabel("Asking price for Synthetic Rookie").fill("30");
  await page.getByLabel("Condition for Synthetic Rookie").selectOption("near_mint");
  await page.locator(".seller-card-select input").first().check();
  await page.locator(".seller-save-bar input").check();
  await button("Save 1 draft").click();
  await page.getByText(/1 draft saved/).waitFor();
  const [saved] = await api(url, "items");
  assert.equal(saved.storageLocation, "Box 27 · Divider B");
  assert.equal(saved.costBasis, 3.5);
  assert.equal(saved.parallel, "Gold");
  assert.equal(saved.priceEstimate?.mid, undefined);
  const [draft] = await api(url, "listings");
  assert.equal(draft.status, "draft");
  assert.equal(draft.cardId, saved.id);
  assert.match(draft.listingTitle, /Gold/);
  await settings();
  await button("Back up now").click();
  await page.getByText("Backup created and verified.").waitFor();
  await button("Verify selected backup").click();
  await page.getByText(/Verified the database/).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
