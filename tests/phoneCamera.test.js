import test from "node:test";
import assert from "node:assert/strict";
import { cameraConstraints } from "../src/lib/cameraCapture.js";
import { isPhoneCamera, openPhoneCamera } from "../src/lib/phoneCamera.js";

const camera = (deviceId, label) => ({ deviceId, label, kind: "videoinput" });
const webcam = camera("builtin", "FaceTime HD Camera");
const iphone = camera("phone", "Scott’s iPhone 15 Pro Camera");
const camo = camera("virtual", "Camo Studio");
const mic = { kind: "audioinput", label: "iPhone Microphone", deviceId: "mic" };
const hidden = camera("", "");

function fakeStream({ deviceId, label }, events = []) {
  const video = {
    label, readyState: "live",
    getSettings: () => ({ deviceId }),
    stop() {
      events.push("stop:" + label);
      this.readyState = "ended";
    },
  };
  return { getVideoTracks: () => [video], getTracks: () => [video] };
}

test("only named iPhone, Continuity Camera and Camo video sources qualify", () => {
  for (const name of ["iPhone", "John's iPhone Camera", "Continuity Camera", "Camo", "Camo Camera", "Reincubate Camo", "Camo Virtual Camera", "CAMO   Studio"]) {
    assert.equal(isPhoneCamera(camera("id", name)), true, name);
  }
  for (const input of [webcam, hidden, mic, camera("id", "USB Camera"), camera("id", "OBS Virtual Camera"),
    camera("id", "Camouflage Webcam"), camera("id", "NotAniPhone"), camera("", "iPhone")]) {
    assert.equal(isPhoneCamera(input), false, input.label);
  }
});

test("opens the single named phone source by exact ID even if a webcam was previously picked", async () => {
  for (const phone of [iphone, camo]) {
    const stream = fakeStream(phone);
    const calls = [];
    const result = await openPhoneCamera({
      enumerateDevices: async () => [webcam, mic, phone],
      getUserMedia: async (constraints) => { calls.push(constraints); return stream; },
    }, webcam.deviceId);
    assert.deepEqual(calls, [cameraConstraints(phone.deviceId)]);
    assert.deepEqual(result.devices, [webcam, phone]);
    assert.equal(result.stream, stream);
    assert.equal(stream.getVideoTracks()[0].readyState, "live");
  }
});

test("temporary permission stream is video-only and stopped before opening the named camera", async () => {
  const events = [];
  let enumerations = 0;
  const stream = fakeStream(camo);
  const result = await openPhoneCamera({
    enumerateDevices: async () => ++enumerations === 1 ? [hidden] : [webcam, camo],
    getUserMedia: async (constraints) => {
      events.push(constraints);
      return constraints.video === true ? fakeStream(webcam, events) : stream;
    },
  });
  assert.deepEqual(events, [{ video: true, audio: false }, "stop:" + webcam.label, cameraConstraints(camo.deviceId)]);
  assert.equal(result.stream, stream);
});

test("discovery releases all tracks on missing names, an empty list and enumeration failures", async () => {
  for (const outcome of [[], [hidden], [webcam], new Error("enumeration failed")]) {
    const stops = [];
    let reads = 0;
    await assert.rejects(openPhoneCamera({
      enumerateDevices: async () => {
        if (++reads === 1) return [];
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
      getUserMedia: async () => ({ getTracks: () => [1, 2].map((index) => ({ stop: () => stops.push(index) })) }),
    }), (error) => Array.isArray(error.devices) && /iPhone/.test(error.message));
    assert.deepEqual(stops, [1, 2]);
  }
});

test("an absent phone never opens a named webcam, even when it is the preferred ID", async () => {
  await assert.rejects(openPhoneCamera({
    enumerateDevices: async () => [mic, webcam],
    getUserMedia: async () => assert.fail("should not open an unrelated camera"),
  }, webcam.deviceId), (error) => {
    assert.match(error.message, /No iPhone/);
    assert.deepEqual(error.devices, [webcam]);
    return true;
  });
});

test("multiple phone sources require an explicit valid phone selection", async () => {
  const inputs = [iphone, webcam, camo];
  const calls = [];
  const api = {
    enumerateDevices: async () => inputs,
    getUserMedia: async (options) => { calls.push(options); return fakeStream(camo); },
  };
  for (const preferred of ["", "gone", webcam.deviceId]) {
    await assert.rejects(openPhoneCamera(api, preferred), (error) => {
      assert.match(error.message, /Choose/);
      assert.deepEqual(error.devices, inputs);
      return true;
    });
  }
  await openPhoneCamera(api, camo.deviceId);
  assert.deepEqual(calls, [cameraConstraints(camo.deviceId)]);
});

test("never falls back to the default camera if exact selection fails or permission is denied", async () => {
  for (const name of ["NotAllowedError", "NotFoundError", "OverconstrainedError"]) {
    const calls = [];
    const cause = Object.assign(new Error("failed"), { name });
    await assert.rejects(openPhoneCamera({
      enumerateDevices: async () => [webcam, iphone],
      getUserMedia: async (options) => { calls.push(options); throw cause; },
    }), (error) => {
      assert.equal(error.name, name);
      assert.equal(error.cause, cause);
      assert.deepEqual(error.devices, [webcam, iphone]);
      return true;
    });
    assert.deepEqual(calls, [cameraConstraints(iphone.deviceId)]);
  }
});

test("a wrong, disconnected or unidentified camera is stopped and never returned", async () => {
  for (const input of [webcam, { ...iphone, deviceId: "other" }, { ...webcam, deviceId: iphone.deviceId },
    { ...camo, deviceId: iphone.deviceId }, hidden, iphone]) {
    const events = [];
    const stream = fakeStream(input, events);
    if (input === iphone) stream.getVideoTracks()[0].readyState = "ended";
    await assert.rejects(openPhoneCamera({
      enumerateDevices: async () => [iphone, webcam],
      getUserMedia: async () => stream,
    }), /could not be verified/);
    assert.deepEqual(events, ["stop:" + input.label]);
  }
});

test("when track IDs are hidden, require an exact unique label", async () => {
  const result = await openPhoneCamera({
    enumerateDevices: async () => [iphone, webcam],
    getUserMedia: async () => fakeStream({ label: iphone.label }),
  });
  assert.equal(result.stream.getVideoTracks()[0].label, iphone.label);
  const duplicate = camera("another", iphone.label);
  const stream = fakeStream({ label: iphone.label });
  await assert.rejects(openPhoneCamera({
    enumerateDevices: async () => [iphone, duplicate],
    getUserMedia: async () => stream,
  }, iphone.deviceId), /could not be verified/);
  assert.equal(stream.getVideoTracks()[0].readyState, "ended");
});
