import test from "node:test";
import assert from "node:assert/strict";
import { createAutoCapture } from "../src/lib/autoCapture.js";

function frame({ card, left = 30, hand = false, noise = 0, shift = 0 } = {}) {
  const width = 100, height = 80;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = card && x >= left && x < left + 40 && y >= 12 && y < 68;
      let color = [28, 40, 35];
      if (inside) {
        const stripe = card === "rotated" ? y < 33 : y >= 47;
        color = card === "back" ? [240, 212, 82] : stripe ? [100, 120, 180] : [225, 224, 220];
      }
      if (hand && y < 37 && x > 36 && x < 60) color = [170, 109, 70];
      const i = y * width + x;
      const jitter = noise ? (i + noise) % 9 - 4 : 0;
      for (let c = 0; c < 3; c++) data[i * 4 + c] = color[c] + jitter + shift;
    }
  }
  return { width, height, data };
}

function station() {
  const detector = createAutoCapture();
  const captures = [];
  let time = 0;
  return {
    detector, captures,
    show(options, frames = 12, interval = 100) {
      const image = frame(options);
      for (let i = 0; i < frames; i++) {
        const { capture } = detector.observe(image, time += interval);
        if (capture) captures.push(capture);
      }
    },
  };
}

test("a card already on the mat cannot calibrate, and exposure drift or sensor noise cannot fire", () => {
  const { detector, captures, show } = station();
  show({ card: "front" });
  show({ hand: true });
  assert.equal(detector.phase, "calibrate");
  show({});
  assert.equal(detector.phase, "front");
  for (let i = 1; i < 22; i++) show({ noise: i, shift: i }, 1);
  show({ shift: 100 });
  assert.deepEqual(captures, []);
});

test("motion, hands, clipped cards, long gaps and partial holds are rejected", () => {
  const { detector, captures, show } = station();
  show({});
  show({ card: "front", left: 0 });
  show({ card: "front", hand: true });
  for (let i = 0; i < 20; i++) show({ card: "front", left: 25 + i % 10 }, 1);
  show({ card: "front" }, 6, 500);
  show({ card: "front" }, 5);
  detector.resetHold();
  show({ card: "front" }, 7);
  assert.deepEqual(captures, []);
  show({ card: "front" }, 4);
  assert.deepEqual(captures, ["front"]);
});

test("the same face shifted, rotated, lifted, or changed slightly cannot count as the back", () => {
  const { detector, captures, show } = station();
  show({});
  show({ card: "front" });
  detector.accept();
  show({ card: "front" });
  show({});
  show({ card: "front", left: 38, shift: 15 });
  show({ card: "rotated" });
  show({ card: "back", hand: true });
  assert.deepEqual(captures, ["front"]);
  show({ card: "back" });
  assert.deepEqual(captures, ["front", "back"]);
});

test("a delayed save and the waiting card cannot start a new pair until the mat clears", () => {
  const { detector, captures, show } = station();
  show({});
  show({ card: "front" });
  detector.accept();
  show({ card: "back" });
  assert.equal(detector.pending, true);
  show({});
  show({ card: "front" });
  assert.equal(detector.phase, "back");
  detector.accept();
  assert.equal(detector.phase, "remove");
  show({ card: "back" });
  show({}, 3);
  show({ card: "front" });
  assert.deepEqual(captures, ["front", "back"]);
  show({});
  show({ card: "front" });
  assert.deepEqual(captures, ["front", "back", "front"]);
});
