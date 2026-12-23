// Inspect small RGBA previews locally. A plain, contrasting mat with a clear
// margin around every side of the card is essential for this optical trigger.
function borderColor({ width, height, data }) {
  const color = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x > 1 && y > 1 && x < width - 2 && y < height - 2) continue;
      const i = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++) color[channel] += data[i + channel];
      count++;
    }
  }
  return color.map((sum) => sum / count);
}

function inspect(frame, background) {
  const { width, height, data } = frame;
  const border = borderColor(frame);
  // Subtract small global exposure shifts without adapting to a new mat.
  const shift = border.map((value, i) => value - (background?.border[i] ?? 0));
  if (background && shift.some((delta) => Math.abs(delta) > 38)) return "obstructed";
  const mask = new Uint8Array(width * height);
  const rows = new Uint16Array(height);
  const columns = new Uint16Array(width);
  let area = 0, edge = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const i = p * 4;
      let difference = 0;
      for (let k = 0; k < 3; k++) {
        difference += Math.abs(data[i + k] - (background?.data[i + k] ?? 0) - shift[k]);
      }
      if (difference < 84) continue;
      mask[p] = 1;
      rows[y]++;
      columns[x]++;
      area++;
      if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) edge++;
    }
  }
  if (area < width * height * 0.015 && edge < 8) return "empty";
  if (!background || edge >= 8 || area < width * height * 0.08) return "obstructed";

  // Ignore isolated specks. Reject hands reaching in from an edge, cut-off
  // cards, and non-rectangular silhouettes before checking stability.
  const activeColumn = (n) => n > height * 0.08;
  const activeRow = (n) => n > width * 0.08;
  const left = columns.findIndex(activeColumn), top = rows.findIndex(activeRow);
  const right = columns.findLastIndex(activeColumn), bottom = rows.findLastIndex(activeRow);
  const w = right - left + 1, h = bottom - top + 1;
  const ratio = Math.min(w, h) / Math.max(w, h);
  if (left < 2 || top < 2 || right >= width - 2 || bottom >= height - 2 ||
      Math.abs(left + right + 1 - width) > width * 0.24 ||
      Math.abs(top + bottom + 1 - height) > height * 0.24 ||
      ratio < 0.55 || ratio > 0.88 || area < w * h * 0.63) return "obstructed";

  for (const startX of [left, right - Math.floor(w / 5) + 1]) {
    for (const startY of [top, bottom - Math.floor(h / 5) + 1]) {
      let filled = 0;
      for (let y = 0; y < Math.floor(h / 5); y++) {
        for (let x = 0; x < Math.floor(w / 5); x++) filled += mask[(startY + y) * width + startX + x];
      }
      if (filled < Math.floor(w / 5) * Math.floor(h / 5) * 0.55) return "obstructed";
    }
  }

  // Sample the interior in card coordinates. Sliding or turning the same
  // face upside down must not look like a flip.
  const portrait = w < h;
  const signature = [];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 12; x++) {
      const u = 0.1 + 0.8 * (x + 0.5) / 12, v = 0.1 + 0.8 * (y + 0.5) / 16;
      const sx = left + Math.floor((portrait ? u : v) * w);
      const sy = top + Math.floor((portrait ? v : 1 - u) * h);
      const i = (sy * width + sx) * 4;
      signature.push([data[i] - shift[0], data[i + 1] - shift[1], data[i + 2] - shift[2]]);
    }
  }
  return signature;
}

function changedFace(front, current) {
  for (const rotated of [false, true]) {
    let changed = 0;
    for (let i = 0; i < front.length; i++) {
      const a = front[i], b = current[rotated ? front.length - 1 - i : i];
      if (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > 120) changed++;
    }
    if (changed < current.length * 0.26) return false;
  }
  return true;
}

function steady(a, b) {
  let moving = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 45) moving++;
  }
  return moving < a.length / 4 * 0.012;
}

export const captureCues = {
  calibrate: "Keep the mat empty and still.",
  front: "Place the front in the centre. Keep all four edges visible.",
  back: "Front captured. Flip the card and hold the back still.",
  remove: "Pair saved. Clear the mat before the next card.",
};

export function createAutoCapture() {
  let phase = "calibrate", background, front, pending;
  let anchor, since, lastTime, count;
  function resetHold() { anchor = null; }
  function wait(cue = captureCues[phase]) {
    resetHold();
    return { cue };
  }
  return {
    get phase() { return phase; },
    get pending() { return !!pending; },
    resetHold,
    observe(frame, time) {
      if (pending) return { cue: "Capturing…" };
      if (background && (frame.width !== background.width || frame.height !== background.height)) {
        throw new Error("The preview changed. Clear the mat and recalibrate.");
      }
      const shape = inspect(frame, background);
      const empty = phase === "calibrate" || phase === "remove";
      if (empty && shape !== "empty") {
        return wait(phase === "remove" ? captureCues.remove : "Clear the mat. Use a plain background and even light.");
      }
      if (!empty && shape === "empty") return wait();
      if (!empty && shape === "obstructed") return wait("Centre one card and move your hands clear.");
      if (phase === "back" && !changedFace(front, shape)) return wait();

      if (!anchor || time <= lastTime || time - lastTime > 350 || !steady(anchor, frame.data)) {
        anchor = frame.data;
        since = time;
        count = 0;
      }
      count++;
      lastTime = time;
      if (count < 5 || time - since < (empty ? 500 : 850)) {
        return { cue: empty ? captureCues[phase] : "Hold still for the " + phase + "…" };
      }
      if (empty) {
        if (!background) background = { width: frame.width, height: frame.height, data: frame.data, border: borderColor(frame) };
        phase = "front";
        return wait();
      }
      pending = shape;
      return { cue: "Capturing " + phase + "…", capture: phase };
    },
    // Called only after the shutter, and for backs the queue write, succeeds.
    accept() {
      if (!pending) return;
      front = phase === "front" ? pending : null;
      phase = phase === "front" ? "back" : "remove";
      pending = null;
      resetHold();
    },
  };
}
