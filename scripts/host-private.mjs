import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "dotenv";
import { build } from "vite";
import Database from "better-sqlite3";
import { hostIdentity, privateServer, selectDatabase, checkPinnedHost, assertUnusedServe } from "./privateHost.js";

function tailscaleJson(...args) {
  try {
    const output = execFileSync("tailscale", [...args, "--json"], {
      encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 15000, stdio: ["ignore", "pipe", "inherit"],
    });
    return JSON.parse(output);
  } catch {
    throw new Error("Could not read Tailscale status. Install the CLI and sign in on this computer, then try again.");
  }
}

function inspectDatabase(path) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const { count } = db.prepare("SELECT count(*) AS count FROM user_items").get();
    console.log("Saved cards in the selected collection:", count);
  } finally {
    db.close();
  }
}

async function run() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--new")) throw new Error("Use npm run host or npm run host -- --new.");
  config({ path: process.env.CARDVAULT_ENV_FILE || undefined });
  if (process.env.PROXY_TOKEN?.trim()) throw new Error("Use a separate checkout without PROXY_TOKEN for the built-in UI.");
  const home = homedir();
  const pinPath = join(home, ".cardvault-private.json");
  const pin = existsSync(pinPath) ? JSON.parse(readFileSync(pinPath, "utf8")) : undefined;
  const identity = hostIdentity(tailscaleJson("status"));
  assertUnusedServe(tailscaleJson("serve", "status"));
  const initialize = args[0] === "--new";
  const appData = process.platform === "darwin" ? join(home, "Library", "Application Support") : process.env.APPDATA;
  const location = {
    home, repo: process.cwd(), initialize,
    configured: process.env.CARDVAULT_DB_PATH || pin?.database,
    desktop: appData ? [join(appData, "CardVault", "cardvault.db")] : [],
  };
  const database = selectDatabase(location);
  const binding = { ...identity, database };
  checkPinnedHost(pin, binding);
  const dist = mkdtempSync(join(tmpdir(), "cardvault-ui-"));
  process.once("exit", () => rmSync(dist, { recursive: true, force: true }));

  console.log("Private host account:", identity.owner);
  console.log("Collection:", database);
  Object.assign(process.env, {
    HOST: "127.0.0.1", DEV_HOSTNAME: identity.hostname, VITE_API_BASE: "/api",
    SSL_KEY_FILE: "", SSL_CERT_FILE: "", SSL_CA_FILE: "",
    CARDVAULT_DB_PATH: database, CARDVAULT_DIST_DIR: dist,
  });
  await build({ logLevel: "warn", build: { outDir: dist, emptyOutDir: false } });
  // Check again before opening the database in case sign-in changed during build.
  checkPinnedHost(binding, { ...hostIdentity(tailscaleJson("status")), database });
  assertUnusedServe(tailscaleJson("serve", "status"));
  selectDatabase(location);
  if (!initialize) inspectDatabase(database);
  const { app } = await import("../server.js");
  if (!pin) writeFileSync(pinPath, JSON.stringify(binding, null, 2), { flag: "wx", mode: 0o600 });

  const server = privateServer(app, identity);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const target = "http://127.0.0.1:" + server.address().port;
  console.log("When Tailscale reports ready, open https://" + identity.hostname + " on all three devices.");
  console.log("Leave this window open. Press Ctrl+C to stop sharing.");
  const proxy = spawn("tailscale", ["serve", "--https=443", target], { stdio: "inherit" });
  function stop() {
    proxy.kill();
    server.close();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const [code] = await once(proxy, "exit");
    if (code && !proxy.killed) throw new Error("Tailscale Serve stopped. Check the message above.");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

run().catch(error => {
  console.error("CardVault could not start.", error.message);
  process.exitCode = 1;
});
