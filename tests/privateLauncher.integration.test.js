import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

// Use an isolated home and a test-only CLI. No real tailnet or account is touched.
test("the launcher builds and serves the full UI privately, then rejects a changed account", {
  skip: process.platform === "win32" || process.execPath.includes(" "),
  timeout: 90000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "cv-launcher-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cli = join(home, "tailscale");
  writeFileSync(cli, `#!${process.execPath}
const args = process.argv.slice(2);
const login = process.env.FIXTURE_LOGIN;
if (args.join(" ") === "status --json") {
  console.log(JSON.stringify({
    BackendState: "Running", Self: { DNSName: "studio.example.ts.net.", UserID: 9 },
    User: { "9": { LoginName: login } },
  }));
} else if (args.join(" ") === "serve status --json") {
  console.log("{}");
} else {
  (async () => {
    const assert = require("node:assert/strict");
    assert.deepEqual(args.slice(0, 2), ["serve", "--https=443"]);
    const target = new URL(args[2]);
    assert.equal(target.hostname, "127.0.0.1");
    assert.equal((await fetch(target)).status, 403);
    const headers = { "Tailscale-User-Login": login };
    const page = await fetch(target, { headers });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<script[^>]*src=.*assets/);
    const cards = await fetch(target + "api/items", { headers });
    assert.deepEqual(await cards.json(), []);
    console.log("Fixture verified UI and storage");
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
`, { mode: 0o700 });
  const run = (name, ...args) => promisify(execFile)(process.execPath, ["scripts/host-private.mjs", ...args], {
    timeout: 60000,
    env: {
      HOME: home, PATH: home, CARDVAULT_ENV_FILE: join(home, "missing.env"), FIXTURE_LOGIN: name,
      SSL_KEY_FILE: "missing-key.pem", SSL_CERT_FILE: "missing-cert.pem",
    },
  });
  const { stdout } = await run("owner@example.org", "--new");
  assert.match(stdout, /Fixture verified UI and storage/);
  const pin = JSON.parse(readFileSync(join(home, ".cardvault-private.json"), "utf8"));
  assert.equal(pin.database, join(home, "CardVault", "data", "cardvault.db"));
  await assert.rejects(run("other@example.org"), /another account/);
});
