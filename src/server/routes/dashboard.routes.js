import { getDashboardData } from "../services/dashboard/dashboardService.js";
import { all, get, run, runInImmediateTransaction } from "../database.js";
import { portfolioTotals } from "../services/dashboard/kpiService.js";

// Retain the last actual observation per UTC day. Never infer earlier values
// from the cards that happen to remain in the vault today.
function recordPortfolio() {
  const totals = portfolioTotals();
  run(`INSERT INTO portfolio_observations (day, value_cents, owned, priced)
    VALUES (date('now'), ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET value_cents=excluded.value_cents,
      owned=excluded.owned, priced=excluded.priced`,
    [Math.round(totals.value * 100), totals.owned, totals.priced]);
}

export function startPortfolioObservations(server) {
  let last;
  const tick = () => {
    try {
      const { stamp } = get(`SELECT date('now') || ':' || value AS stamp FROM inventory_revision WHERE id=1`);
      if (stamp === last) return;
      if (get("SELECT 1 FROM user_items LIMIT 1") || get("SELECT 1 FROM portfolio_observations WHERE day=date('now')")) {
        runInImmediateTransaction(recordPortfolio);
      }
      last = stamp;
    } catch (error) {
      console.warn("Portfolio observation failed", error.message);
    }
  };
  // Allow boot to finish, then refresh only for changed inventory or a new day.
  const initial = setTimeout(tick, 3000);
  const timer = setInterval(tick, 60000);
  timer.unref();
  initial.unref();
  server.once("close", () => {
    clearInterval(timer);
    clearTimeout(initial);
    tick();
  });
}

export function registerDashboardRoutes(app) {
  app.post("/api/dashboard/portfolio", (_req, res) => {
    runInImmediateTransaction(recordPortfolio);
    res.json(all(`SELECT day AS date, value_cents / 100.0 AS price, owned, priced
      FROM portfolio_observations ORDER BY day DESC LIMIT 365`).reverse());
  });

  app.get("/api/dashboard", (_req, res) => {
    try {
      res.json(getDashboardData());
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });
}
