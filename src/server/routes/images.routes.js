import { readImageFile, saveImageFile } from "../services/imageStore.js";
import { requireJsonBody } from "../validation/common.js";

export function registerImageRoutes(app) {
  app.post("/api/images/:id", requireJsonBody, (req, res) => {
    try {
      const existing = req.body?.onlyIfMissing === true && readImageFile(req.params.id);
      if (existing) {
        const data = `data:${existing.mime};base64,${existing.buffer.toString("base64")}`;
        if (data !== req.body.dataUrl) return res.status(409).json({ error: `A different photo already uses ID ${req.params.id}. Restore stopped.` });
        return res.json({ id: req.params.id, size: existing.buffer.length, mime: existing.mime });
      }
      const result = saveImageFile(req.params.id, req.body?.dataUrl);
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.status(201).json({ id: result.id, size: result.size, mime: result.mime });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/images/:id", (req, res) => {
    try {
      const image = readImageFile(req.params.id);
      if (!image) return res.status(404).json({ error: "Image not found" });
      res.setHeader("Content-Type", image.mime);
      res.send(image.buffer);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });
}
