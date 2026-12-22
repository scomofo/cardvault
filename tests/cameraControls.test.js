import test from "node:test";
import assert from "node:assert/strict";
import { readCameraControls, setCameraControl } from "../src/lib/cameraControls.js";

function camera(capabilities, settings) {
  const calls = [];
  const track = {
    readyState: "live",
    getCapabilities: () => ({ ...capabilities }),
    getSettings: () => ({ ...settings }),
    applyConstraints: async ({ advanced }) => {
      assert.equal(advanced.length, 1);
      calls.push(advanced[0]);
      Object.assign(settings, advanced[0]);
    },
  };
  return { track, calls };
}

const zoom = { min: 1, max: 4, step: 0.1 };
const modes = ["continuous", "manual"];
const keys = (track) => readCameraControls(track).map(({ key }) => key);

test("discovery exposes only supported adjustable controls with current readings", () => {
  const { track, calls } = camera({
    zoom, focusMode: [...modes, "unknown", "manual"], torch: [false, true],
    exposureMode: ["continuous"], focusDistance: zoom, exposureCompensation: { min: -2, max: 2 },
    brightness: { min: 1, max: 1 }, contrast: { min: 1, max: 10, step: 0 },
    whiteBalanceMode: modes, pan: zoom, width: zoom,
  }, {
    zoom: 1.5, focusMode: "continuous", focusDistance: 2, exposureMode: "continuous",
    brightness: 1, contrast: 3, torch: false, exposureCompensation: 0, pan: 1, width: 2,
  });
  assert.deepEqual(readCameraControls(track), [
    { key: "zoom", label: "Zoom", type: "range", ...zoom, value: 1.5 },
    { key: "focusMode", label: "Focus", type: "select", options: modes, value: "continuous" },
    { key: "exposureCompensation", label: "Exposure compensation (EV)", type: "range", min: -2, max: 2, step: "any", value: 0 },
    { key: "torch", label: "Torch", type: "toggle", value: false },
  ]);
  assert.deepEqual(calls, []);
});

test("missing APIs, failed queries and incomplete or fixed device reports offer no controls", () => {
  const { track } = camera({ zoom }, { zoom: 2 });
  const fail = () => { throw new Error("virtual camera"); };
  for (const unavailable of [
    null, {}, { ...track, readyState: "ended" }, { ...track, applyConstraints: null },
    { ...track, getSettings: fail }, { ...track, getCapabilities: fail },
    camera({ zoom, torch: [false] }, { zoom: NaN, torch: false }).track,
    camera({ zoom: { min: 0, max: Infinity }, focusMode: modes }, { zoom: 1, focusMode: "unknown" }).track,
    camera({ zoom, torch: true }, { zoom: 6 }).track,
  ]) assert.deepEqual(readCameraControls(unavailable), []);
});

test("manual controls follow mode changes and never override a switch back to automatic", async () => {
  const { track, calls } = camera({
    focusMode: modes, focusDistance: zoom, whiteBalanceMode: modes,
    colorTemperature: { min: 3000, max: 7000, step: 100 }, exposureMode: modes,
    exposureCompensation: { min: -2, max: 2, step: 0.5 }, exposureTime: zoom,
  }, {
    focusMode: "continuous", focusDistance: 2, whiteBalanceMode: "manual", colorTemperature: 4000,
    exposureMode: "continuous", exposureCompensation: 0, exposureTime: 1.2,
  });
  await assert.rejects(setCameraControl(track, "focusDistance", 2.2), /unavailable/i);
  assert.equal(calls.length, 0);
  await setCameraControl(track, "focusMode", "manual");
  assert.ok(keys(track).includes("focusDistance"));
  await setCameraControl(track, "focusDistance", 2.2);
  assert.equal(calls.at(-1).focusMode, "manual");
  await setCameraControl(track, "exposureMode", "manual");
  assert.equal("exposureCompensation" in calls.at(-1), false);
  assert.equal(calls.at(-1).colorTemperature, 4000);
  assert.equal(calls.at(-1).focusDistance, 2.2);
  assert.ok(keys(track).includes("exposureTime"));
  await setCameraControl(track, "exposureMode", "continuous");
  assert.equal("exposureTime" in calls.at(-1), false);
  await setCameraControl(track, "whiteBalanceMode", "continuous");
  assert.equal("colorTemperature" in calls.at(-1), false);
  await setCameraControl(track, "focusMode", "continuous");
  assert.equal("focusDistance" in calls.at(-1), false);
});

test("adjustments retain other supported values without replaying torch or track metadata", async () => {
  const { track, calls } = camera({ zoom, torch: true, focusMode: modes }, {
    zoom: 1, torch: false, focusMode: "continuous", deviceId: "camera", width: 1920, brightness: 12,
  });
  assert.equal((await setCameraControl(track, "torch", true)).torch, true);
  assert.equal((await setCameraControl(track, "zoom", 1.3)).zoom, 1.3);
  assert.deepEqual(calls.at(-1), { zoom: 1.3, focusMode: "continuous" });
  assert.equal((await setCameraControl(track, "torch", false)).torch, false);
  assert.deepEqual(calls.at(-1), { torch: false, zoom: 1.3, focusMode: "continuous" });
});

test("unknown, off-step, out-of-bounds and mistyped values never reach the device", async () => {
  const { track, calls } = camera({ zoom, torch: true, focusMode: modes }, {
    zoom: 2, torch: false, focusMode: "manual",
  });
  for (const value of [NaN, Infinity, null, true, "2", 0, 4.1, 1.15]) {
    await assert.rejects(setCameraControl(track, "zoom", value), /supported value/i);
  }
  for (const [key, value] of [
    ["__proto__", {}], ["pan", 1], ["width", 100], ["focusMode", "auto"], ["torch", "true"], ["torch", 1],
  ]) await assert.rejects(setCameraControl(track, key, value));
  assert.deepEqual(calls, []);
});

test("refused, ignored, rounded and interrupted adjustments cannot report success", async () => {
  const { track } = camera({ zoom }, { zoom: 1 });
  track.applyConstraints = async () => { throw new Error("native failure"); };
  await assert.rejects(setCameraControl(track, "zoom", 1.2), /could not change zoom/i);
  track.applyConstraints = async () => {};
  await assert.rejects(setCameraControl(track, "zoom", 1.2), /did not confirm/i);
  for (const actual of [1.3, undefined, "1.2"]) {
    track.getSettings = () => ({ zoom: 1 });
    track.applyConstraints = async () => { track.getSettings = () => ({ zoom: actual }); };
    await assert.rejects(setCameraControl(track, "zoom", 1.2), /did not confirm/i);
  }
  track.getSettings = () => ({ zoom: 1 });
  track.applyConstraints = async () => {
    track.readyState = "ended";
    track.getSettings = () => ({ zoom: 1.2 });
  };
  await assert.rejects(setCameraControl(track, "zoom", 1.2), /did not confirm/i);
});

test("a tiny step and a manual distance require an actual change in the right mode", async () => {
  const { track } = camera({ focusMode: modes, focusDistance: { min: 0, max: 1, step: 1e-8 } },
    { focusMode: "manual", focusDistance: 0.1 });
  track.applyConstraints = async () => {};
  await assert.rejects(setCameraControl(track, "focusDistance", 0.10000001), /did not confirm/i);
  track.applyConstraints = async () => {
    track.getSettings = () => ({ focusMode: "continuous", focusDistance: 0.3 });
  };
  await assert.rejects(setCameraControl(track, "focusDistance", 0.3), /did not confirm/i);
});
