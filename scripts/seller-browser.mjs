// Run npm run build, then npm run test:browser with Chrome or CHROME_PATH.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { startTestServer } from "../tests/helpers/testServer.js";

const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNGcAAAAASUVORK5CYII=";
const card = { name: "Traded Rookie", id: "one", frontImgId: "img_one_front", backImgId: "img_one_back" };
const server = async (t) => (await startTestServer(t, { dirPrefix: "cardvault-browser-" })).baseUrl;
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
        ctx.fillStyle = "white";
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
    await page.keyboard.press("Space");
    const progress = page.locator(".capture-progress");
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
