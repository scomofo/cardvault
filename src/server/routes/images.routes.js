import { get } from "../database.js";
import { readImageFile, saveImageFile } from "../services/imageStore.js";
import { requireJsonBody } from "../validation/common.js";

// A shared queue and a reviewed group both identify photos by immutable ID.
// Retaking a photo creates a new ID. Existing unshared files remain editable.
function reserved(id) {
  return get(`SELECT 1 FROM grouped_draft_items m JOIN user_items i ON i.id=m.item_id
    WHERE i.front_img_id=? OR i.back_img_id=? LIMIT 1`, [id, id]) ||
    get(`SELECT 1 FROM shared_batches b, json_each(b.snapshot,'$.entries') e
      WHERE json_extract(e.value,'$.frontImgId')=? OR json_extract(e.value,'$.backImgId')=? LIMIT 1`, [id, id]);
}

export function registerImageRoutes(app) {
  app.post("/api/images/:id", requireJsonBody, (req, res) => {
    try {
      const existing = readImageFile(req.params.id);
      if (existing && (req.body?.onlyIfMissing === true || reserved(req.params.id))) {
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
