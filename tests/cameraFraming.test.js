import test from "node:test";
import assert from "node:assert/strict";
import { frameGeometry } from "../src/lib/cameraFraming.js";
import { captureCameraImage } from "../src/lib/cameraCapture.js";

test("clockwise quarter turns preserve the centre of a landscape or portrait crop", () => {
  for (const [w, h] of [[1920, 1080], [1080, 1920]]) {
    for (let turns = 0; turns < 4; turns++) {
      const result = frameGeometry(w, h, { zoom: 2, turns });
      assert.equal(result.width, (turns % 2 ? h : w) / 2);
      assert.equal(result.height, (turns % 2 ? w : h) / 2);
      assert.equal(result.left + result.cropWidth / 2, w / 2);
      assert.equal(result.top + result.cropHeight / 2, h / 2);
      assert.equal(result.degrees, turns * 90);
    }
  }
  for (const framing of [{ zoom: 0 }, { turns: 0.5 }, { turns: 4 }, { zoom: Infinity }]) {
    assert.throws(() => frameGeometry(800, 600, framing), /framing/);
  }
});

test("framed captures use the exact preview crop and never trigger a second still", async () => {
  const video = { readyState: 3, videoWidth: 1600, videoHeight: 1200 };
  const track = { readyState: "live" };
  const operations = [];
  const ctx = {
    translate: (...args) => operations.push(args),
    rotate: (angle) => operations.push(angle),
    drawImage: (...args) => operations.push(args),
  };
  const canvas = { getContext: () => ctx, toDataURL: () => "frame" };
  let stillAttempted = false;
  class Still { constructor() { stillAttempted = true; } }
  const options = { video, track, canvas, framing: { turns: 1, zoom: 2 }, ImageCaptureClass: Still };
  assert.equal((await captureCameraImage(options)).dataUrl, "frame");
  assert.deepEqual([canvas.width, canvas.height], [600, 800]);
  assert.deepEqual(operations, [[300, 400], Math.PI / 2, [video, 400, 300, 800, 600, -400, -300, 800, 600]]);
  assert.equal(stillAttempted, false);
  track.muted = true;
  await assert.rejects(captureCameraImage(options), /ready/);
});
