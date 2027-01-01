import { randomUUID } from "node:crypto";
import { normalizedChecklist } from "../../lib/checklistImport.js";
import { requireProtectedConfigWrite } from "../auth.js";
import { all, get, getDB } from "../database.js";

// The local OCR index stays private by default. Only explicitly shared reference
// fields can cross devices. Replacements and removals target an exact revision.
export function registerChecklistRoutes(app) {
  const stale = res => res.status(409).json({ error: "This checklist has changed. Refresh shared checklists before retrying." });
  app.get("/api/checklists", (_req, res) => {
    res.json(all("SELECT name,version,count,updated_at AS updatedAt FROM shared_checklists ORDER BY name COLLATE NOCASE"));
  });
  app.get("/api/checklists/:version", (req, res) => {
    const row = get("SELECT name,cards FROM shared_checklists WHERE version=?", [req.params.version]);
    if (!row) return stale(res);
    res.json({ name: row.name, cards: JSON.parse(row.cards) });
  });
  app.post("/api/checklists", requireProtectedConfigWrite, (req, res) => {
    const { name, cards, version } = req.body || {};
    if (typeof name !== "string" || !name.trim() || name.length > 255 || /[\\/\p{Cc}]/u.test(name) ||
        (version != null && typeof version !== "string")) return res.status(400).json({ error: "Check the file name and revision." });
    let parsed;
    try {
      parsed = normalizedChecklist(cards);
      if (parsed.skipped || parsed.duplicates) throw new Error("Fix duplicate or invalid references before sharing.");
    } catch (error) { return res.status(400).json({ error: error.message }); }
    const next = randomUUID();
    const args = [next, parsed.cards.length, JSON.stringify(parsed.cards), name];
    const result = version == null
      ? getDB().prepare("INSERT OR IGNORE INTO shared_checklists(version,count,cards,name) VALUES(?,?,?,?)").run(...args)
      : getDB().prepare("UPDATE shared_checklists SET version=?,count=?,cards=?,updated_at=datetime('now') WHERE name=? AND version=?").run(...args, version);
    if (!result.changes) return stale(res);
    res.json({ name, version: next, count: parsed.cards.length });
  });
  app.delete("/api/checklists/:version", requireProtectedConfigWrite, (req, res) => {
    if (!getDB().prepare("DELETE FROM shared_checklists WHERE version=?").run(req.params.version).changes) return stale(res);
    res.json({ removed: true });
  });
}
