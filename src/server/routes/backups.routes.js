import { requireProtectedConfigWrite } from "../auth.js";

export function registerBackupRoutes(app, manager) {
  const respond = (run) => async (req, res) => {
    try {
      if (run) await manager.run(run(req));
      res.json(await manager.status());
    } catch (error) { res.status(409).json({ error: error.message }); }
  };
  app.get("/api/backups", requireProtectedConfigWrite, respond());
  app.post("/api/backups", requireProtectedConfigWrite, respond(req => ({ automatic: req.body?.automatic === true })));
  app.post("/api/backups/:id/verify", requireProtectedConfigWrite, respond(req => ({ verify: req.params.id })));
}
