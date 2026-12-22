// Only the back image is decoded. Restrict input to inline photos because
// Tesseract also accepts arbitrary URLs and would otherwise fetch them.
async function backCanvas(dataUrl) {
  const image = new Image();
  image.src = dataUrl;
  try { await image.decode(); } catch { return null; }
  const scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

let queue = Promise.resolve();
let reader;
let idle;

function release() {
  reader?.terminate();
  reader = null;
}

async function recognize(dataUrl, signal) {
  signal?.throwIfAborted();
  const canvas = await backCanvas(dataUrl);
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
      reader.read(canvas),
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

export async function readCardText(dataUrl, { signal } = {}) {
  signal?.throwIfAborted();
  if (typeof dataUrl !== "string" || !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(dataUrl)) return "";
  if (typeof Worker === "undefined" || typeof WebAssembly === "undefined") throw new Error("Local OCR unavailable.");

  // A caller can withdraw immediately. Keep the queue occupied until any
  // already-running recognition finishes, as the worker is not reentrant.
  const task = queue.then(() => recognize(dataUrl, signal));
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
