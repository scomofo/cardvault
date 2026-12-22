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
    await route.fulfill({ json: first ? rookie : { ...rookie, name: "Second card", confidence: "medium", variantStatus: "unclear", uncertainties: ["Check the foil."] } });
  });
  await home();
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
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
      name: source, mimeType: "text/csv", buffer: Buffer.from("Player,Card Number,Parallel\nOlivia Lake,215,Gold\nTest Rookie,007,Blue\n"),
    });
    await page.getByLabel("Default set").fill("Premier");
    await page.getByLabel("Default year or season").fill("2024");
    await button("Preview checklist").click();
    await page.getByText(/Test Rookie.+#007/).waitFor();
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
  await page.getByLabel("Identification method").selectOption("local");
  await page.getByRole("checkbox", { name: "Auto-identify new pairs" }).check();
  await upload.setInputFiles(files(photo));
  await page.getByText(/No unique local match/).waitFor();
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
  const { page, home, button, tab } = await open(t);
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
  return { page, button, upload, calls, posts };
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
