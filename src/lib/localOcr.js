import { numberRegion } from "./setLock.js";

// Only the back image is decoded. Restrict input to inline photos because
// Tesseract also accepts arbitrary URLs and would otherwise fetch them.
async function backCanvas(dataUrl, region) {
  const image = new Image();
  image.src = dataUrl;
  try { await image.decode(); } catch { return null; }
  const { x, y, width, height } = region || { x: 0, y: 0, width: 1, height: 1 };
  const sw = image.naturalWidth * width, sh = image.naturalHeight * height;
  const scale = Math.min(region ? 4 : 1, (region ? 900 : 1800) / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  const padding = region ? 12 : 0;
  const canvas = document.createElement("canvas");
  canvas.width = w + 2 * padding;
  canvas.height = h + 2 * padding;
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, image.naturalWidth * x, image.naturalHeight * y, sw, sh, padding, padding, w, h);
  return canvas;
}

let queue = Promise.resolve();
let reader;
let idle;

function release() {
  reader?.terminate();
  reader = null;
}

async function recognize(dataUrl, signal, region) {
  signal?.throwIfAborted();
  const canvas = await backCanvas(dataUrl, region);
  if (!canvas) return "";
  signal?.throwIfAborted();
  clearTimeout(idle);
  let timeout;
  try {
    if (!reader) {
      const { startReader } = await import("./localOcrWorker.js");
      signal?.throwIfAborted();
      reader = await startReader();
    }
    if (signal?.aborted) return "";
    return await Promise.race([
      reader.read(canvas, !!region),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Local text recognition timed out.")), 20_000);
      }),
    ]);
  } catch (error) {
    release();
    throw error;
  } finally {
    clearTimeout(timeout);
    if (reader) idle = setTimeout(release, 60_000);
  }
}

export async function readCardText(dataUrl, { signal, region = null } = {}) {
  signal?.throwIfAborted();
  if (typeof dataUrl !== "string" || !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(dataUrl)) return "";
  if (typeof Worker === "undefined" || typeof WebAssembly === "undefined") throw new Error("Local OCR unavailable.");
  if (region && !numberRegion(region)) throw new Error("Select a valid card number area.");

  // A caller can withdraw immediately. Keep the queue occupied until any
  // already-running recognition finishes, as the worker is not reentrant.
  const task = queue.then(() => recognize(dataUrl, signal, region));
  queue = task.then(() => {}, () => {});
  if (!signal) return task;
  let cancel;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    })]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
