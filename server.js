import express from "express";
import { createBackupManager } from "./src/server/services/backups.js";
import { registerBackupRoutes } from "./src/server/routes/backups.routes.js";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { config } from "dotenv";
import { existsSync } from "node:fs";
import { resolve as pathResolve } from "node:path";
import { initDB, get as dbGet, run as dbRun } from "./src/server/database.js";
import { seedReferenceData } from "./src/server/seed.js";
import { startPortfolioObservations } from "./src/server/routes/dashboard.routes.js";
import { registerRoutes } from "./src/server/routes/index.js";
import { authCheck, enforceTrustedHostAndOrigin, requireProtectedConfigWrite, requireSession } from "./src/server/auth.js";
import { getTrustedDevHosts, isAllowedDevOrigin } from "./src/server/networkTrust.js";
import { normalizeAiKey } from "./src/server/runtimeConfig.js";
import { identifyCard } from "./src/server/integrations/ai/cardVision.js";
import { researchCard } from "./src/server/integrations/ai/cardResearch.js";

config({ path: process.env.CARDVAULT_ENV_FILE || undefined });

const app = express();
const PORT = Number(process.env.PORT || 3001);
// Loopback by default so a fresh checkout never exposes the API (and its
// settings, which include API keys) to the LAN. Set HOST=0.0.0.0 to opt in
// to phone scanning over Wi-Fi (see .env.example).
const HOST = process.env.HOST || "127.0.0.1";
const CV_SERVICE_URL = (process.env.CV_SERVICE_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

// Initialize database and seed reference data
const backups = createBackupManager(initDB());
seedReferenceData();

function getProviderKey(provider, envKey) {
  const configured = normalizeAiKey(provider, envKey);
  if (configured) return configured;
  const stored = dbGet("SELECT value FROM settings WHERE key = ?", [provider + "_api_key"])?.value;
  return normalizeAiKey(provider, stored);
}

const keys = {
  anthropic: getProviderKey("anthropic", process.env.ANTHROPIC_API_KEY),
  openai: getProviderKey("openai", process.env.OPENAI_API_KEY),
};

function aiStatus() {
  function describe(key, prefix) {
    return { configured: Boolean(key), masked: key ? prefix + "..." + key.slice(-4) : null };
  }
  const anthropic = describe(keys.anthropic, "sk-ant-");
  const openai = describe(keys.openai, "sk-");
  return { configured: anthropic.configured || openai.configured, masked: anthropic.masked, anthropic, openai };
}

const ALLOWED_MODELS = [
  "claude-sonnet-4-6",
  "claude-haiku-4-5-20251001",
];
const MAX_TOKENS_CAP = 4000;
const CV_ANALYZE_TIMEOUT_MS = 30_000;
const CV_HEALTH_TIMEOUT_MS = 5_000;

function getNetworkUrls(port) {
  return [...getTrustedDevHosts()]
    .filter((host) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host))
    .map((host) => `http://${host}:${port}`);
}

async function fetchWithTimeout(url, options = {}, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

// Security headers
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

// Allow local and private-network origins so the iPhone can hit the dev server on the MacBook.
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || isAllowedDevOrigin(origin)) {
        return callback(null, true);
      }

      console.warn(`Blocked CORS origin: ${origin}`);
      return callback(null, false);
    },
  })
);

// Card photos are sent to these local analysis routes as base64 JSON payloads.
app.use("/api/ai", express.json({ limit: "25mb" }));
app.use("/api/cv/analyze", express.json({ limit: "5mb" }));
// Eight MiB of photo bytes expand to just under eleven MiB as base64.
app.use("/api/checklists", express.json({ limit: "24mb" }));
app.use("/api/images", express.json({ limit: "11mb" }));
app.use("/api/migrate", express.json({ limit: "12mb" }));
app.use(express.json({ limit: "2mb" }));

// When PROXY_TOKEN is configured (API-only deployments), require bearer auth
// for every /api route. Without a token this is a no-op. The built-in UI is
// served as static files (not under /api), and README documents leaving
// PROXY_TOKEN blank when using the built-in UI.
app.use("/api", authCheck);
// Reject DNS-rebinding (foreign Host) and cross-site state-changing requests
// (foreign Origin) when no bearer token is configured. See auth.js.
app.use("/api", enforceTrustedHostAndOrigin);

// Rate limiting on AI endpoint
const aiLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests - try again in a minute" },
});

// Validate and sanitize request body before forwarding
function validateBody(req, res, next) {
  const { model, max_tokens, messages, system } = req.body;

  if (!model || !ALLOWED_MODELS.includes(model)) {
    return res.status(400).json({ error: `Invalid model. Allowed: ${ALLOWED_MODELS.join(", ")}` });
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "messages must be a non-empty array" });
  }

  req.sanitizedBody = {
    model,
    max_tokens: Math.min(parseInt(max_tokens, 10) || 800, MAX_TOKENS_CAP),
    messages,
    ...(system && { system }),
    ...(req.body.tools && { tools: req.body.tools }),
  };
  next();
}

app.get("/api/ai/status", (_req, res) => res.json(aiStatus()));

app.post("/api/ai/key", requireSession, requireProtectedConfigWrite, (req, res) => {
  const { key, provider = "anthropic" } = req.body || {};
  const normalized = normalizeAiKey(provider, key);
  if (!normalized) return res.status(400).json({ error: "Check the provider and API key format." });
  try {
    dbRun(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [provider + "_api_key", normalized],
    );
    keys[provider] = normalized;
    res.json(aiStatus());
  } catch {
    res.status(500).json({ error: "Could not save the API key. Check database access." });
  }
});

// Expose only numeric usage, including on a no-match or incomplete reply.
function setUsageHeaders(res, usage, searches) {
  const valid = (count) => Number.isSafeInteger(count) && count >= 0;
  if (res.headersSent || !usage || !valid(usage.input_tokens) || !valid(usage.output_tokens)) return;
  const headers = {
    "X-CardVault-Input-Tokens": String(usage.input_tokens),
    "X-CardVault-Output-Tokens": String(usage.output_tokens),
  };
  const cached = usage.input_tokens_details?.cached_tokens;
  const writes = usage.input_tokens_details?.cache_write_tokens;
  if ((valid(cached) ? cached : 0) + (valid(writes) ? writes : 0) <= usage.input_tokens) {
    if (valid(cached)) headers["X-CardVault-Cached-Tokens"] = String(cached);
    if (valid(writes)) headers["X-CardVault-Cache-Write-Tokens"] = String(writes);
  }
  if (valid(searches)) headers["X-CardVault-Web-Searches"] = String(searches);
  res.append("Access-Control-Expose-Headers", Object.keys(headers).join(", "));
  res.set(headers);
}

async function aiResponse(res, operation) {
  // A retake cancels the browser request. Stop waiting for the provider too.
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 60_000);
  res.once("close", abort);
  try {
    await operation(controller.signal);
  } catch {
    if (res.destroyed) return;
    if (controller.signal.aborted) return res.status(504).json({ error: "AI request timed out" });
    res.status(502).json({ error: "AI proxy failed" });
  } finally {
    clearTimeout(timer);
    res.off("close", abort);
  }
}

// All AI routes share the same per-IP budget. Identification accepts only
// card photos. The server owns the provider request and the output schema.
app.post("/api/ai/identify", requireSession, aiLimiter, (req, res) =>
  aiResponse(res, async (signal) => {
    const { status, body } = await identifyCard(req.body, keys, signal, (usage) => setUsageHeaders(res, usage));
    res.status(status).json(body);
  }));

app.post("/api/ai/research", requireSession, aiLimiter, (req, res) =>
  aiResponse(res, async (signal) => {
    const { status, body } = await researchCard(req.body, keys.openai, signal, (usage, searches) => setUsageHeaders(res, usage, searches));
    res.status(status).json(body);
  }));

app.post("/api/ai", requireSession, aiLimiter, validateBody, (req, res) => {
  if (!keys.anthropic) {
    return res.status(503).json({ error: "No API key configured. Add your Anthropic API key in Settings." });
  }
  return aiResponse(res, async (signal) => {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": keys.anthropic,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(req.sanitizedBody),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return res.status(response.status).json({ error: "AI request failed" });
    }
    res.json(await response.json());
  });
});

// CV service proxy for production builds without the Vite proxy.
app.post("/api/cv/analyze", async (req, res) => {
  try {
    const response = await fetchWithTimeout(`${CV_SERVICE_URL}/analyze-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body),
    }, CV_ANALYZE_TIMEOUT_MS);
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (error) {
    if (error.name === "AbortError") {
      return res.status(504).json({ error: "CV service timeout", details: "CV analysis took too long" });
    }
    res.status(502).json({ error: "CV service unavailable", details: error.message });
  }
});

app.get("/api/cv/health", async (_req, res) => {
  try {
    const response = await fetchWithTimeout(`${CV_SERVICE_URL}/health`, {}, CV_HEALTH_TIMEOUT_MS);
    const data = await response.json();
    res.json(data);
  } catch {
    res.status(503).json({ status: "offline" });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    routes: {
      root: 'ok',
      api: 'ok',
      ai: (keys.anthropic || keys.openai) ? 'configured' : 'no_key',
    }
  });
});

registerRoutes(app);
registerBackupRoutes(app, backups);

// Serve the built React UI when present (production / Electron `.app` mode).
const distDir = pathResolve(process.env.CARDVAULT_DIST_DIR || "./dist");
if (existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(pathResolve(distDir, "index.html"));
  });
}

export function startServer({ port = PORT, host = HOST } = {}) {
  return new Promise((resolveStart, rejectStart) => {
    const server = app.listen(port, host);
    // Without this, EADDRINUSE (a leftover CardVault process, another app
    // on the port) leaves the promise pending forever — the Electron shell
    // awaits it before showing a window, so the app would hang with no
    // window and no error.
    server.once("error", rejectStart);
    server.once("listening", () => {
      server.off("error", rejectStart);
      console.log(`CardVault API running on http://localhost:${port}`);
      for (const url of getNetworkUrls(port)) {
        console.log(`  Network: ${url}`);
      }
      console.log(`  CV service: ${CV_SERVICE_URL}`);
      if (!keys.anthropic && !keys.openai) console.log("  AI features: disabled (no API key - set via Settings UI)");
      backups.start(server);
      startPortfolioObservations(server);
      resolveStart(server);
    });
  });
}

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === new URL(`file://${pathResolve(process.argv[1])}`).href;
  } catch {
    return false;
  }
})();

if (isMainModule) {
  startServer().then((server) => {
    // Exit via process.exit so exit hooks run (e.g. NODE_V8_COVERAGE flushes
    // coverage data when integration tests terminate the server).
    const shutdown = () => {
      server.close(() => process.exit(0));
      server.closeAllConnections?.();
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  }).catch((error) => {
    console.error(`Failed to start CardVault API on ${HOST}:${PORT}:`, error.message);
    process.exit(1);
  });
}

export { app };
