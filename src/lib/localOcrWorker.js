import { createWorker, OEM, PSM } from "tesseract.js";
import workerPath from "tesseract.js/dist/worker.min.js?url";
import corePath from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import english from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";

// Every resource is a Vite asset, including the portable LSTM engine with
// embedded WebAssembly. Never let Tesseract fall back to a remote default.
export async function startReader() {
  for (const asset of [workerPath, corePath, english]) {
    if (!asset || new URL(asset, location.href).origin !== location.origin) {
      throw new Error("Local OCR assets are unavailable.");
    }
  }
  const langPath = new URL(".", new URL(english, location.href)).href;
  const worker = await new Promise((resolve, reject) => {
    // Some worker initialization failures only reach the error handler.
    // A stalled load must not block every subsequent card in the queue.
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      reject(new Error("Local OCR failed to start in time."));
    }, 20_000);
    const fail = () => {
      clearTimeout(timeout);
      reject(new Error("Local OCR could not load its resources."));
    };
    createWorker("eng", OEM.LSTM_ONLY, {
      workerPath, corePath, langPath, workerBlobURL: false,
      cacheMethod: "none", errorHandler: fail,
    }).then((ready) => {
      clearTimeout(timeout);
      if (expired) ready.terminate();
      else resolve(ready);
    }, fail);
  });
  return {
    read: async (canvas, singleLine) => {
      const mode = singleLine ? PSM.SINGLE_LINE : PSM.SPARSE_TEXT;
      const { data } = await worker.recognize(canvas, { tessedit_pageseg_mode: mode, user_defined_dpi: "300" });
      return data.text.trim();
    },
    terminate: () => worker.terminate(),
  };
}
