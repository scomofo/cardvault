import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { hostIdentity, allowPrivateRequest, selectDatabase, checkPinnedHost, assertUnusedServe } from "../scripts/privateHost.js";

function status() {
  return {
    BackendState: "Running",
    Self: { DNSName: "studio.example.ts.net.", UserID: 123 },
    User: { "123": { LoginName: "owner@example.org" } },
  };
}

test("only an active, personal Tailscale node can host", () => {
  assert.deepEqual(hostIdentity(status()), { hostname: "studio.example.ts.net", owner: "owner@example.org" });
  for (const change of [
    { BackendState: "Stopped" }, { User: {} }, { Self: {} },
    { CurrentTailnet: { MagicDNSEnabled: false } }, { Self: { ...status().Self, Online: false } },
    { Self: { ...status().Self, Tags: ["tag:shared"] } },
    { Self: { ...status().Self, DNSName: "outside.example.com." } },
    { Self: { ...status().Self, DNSName: "a/b.example.ts.net." } },
  ]) assert.throws(() => hostIdentity({ ...status(), ...change }));
});

test("require the host's Tailscale login for every resource and an exact origin for browser writes", () => {
  const identity = hostIdentity(status());
  const url = "https://studio.example.ts.net";
  function allowed(headers = {}, method = "GET", ip = "127.0.0.1") {
    return allowPrivateRequest({
      socket: { remoteAddress: ip },
      method,
      headers: { host: identity.hostname, "tailscale-user-login": identity.owner, ...headers },
    }, identity);
  }
  assert.equal(allowed(), true);
  assert.equal(allowed({ origin: url }, "POST"), true);
  for (const login of [undefined, "", "other@example.org", "owner@example.org, other@example.org"]) {
    assert.equal(allowed({ "tailscale-user-login": login }), false);
  }
  assert.equal(allowed({}, "GET", "100.90.1.9"), false);
  assert.equal(allowed({ host: "other.example.com" }), false);
  assert.equal(allowed({}, "DELETE"), false);
  for (const origin of ["null", "https://other.example.org", url + ":3000", url.replace("https:", "http:")]) {
    assert.equal(allowed({ origin }, "PUT"), false);
    assert.equal(allowed({ origin }), false);
  }
});

test("a mistyped, missing or ambiguous location never silently creates an empty collection", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cardvault-location-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const repo = join(root, "checkout");
  const target = join(home, "CardVault", "data", "cardvault.db");
  const old = join(repo, "data", "cardvault.db");
  const choose = (args = {}) => selectDatabase({ home, repo, ...args });
  assert.throws(() => choose());
  assert.throws(() => choose({ configured: "relative.db" }));
  assert.throws(() => choose({ configured: old, initialize: true }));
  assert.equal(choose({ initialize: true }), target);
  mkdirSync(join(repo, "data"), { recursive: true });
  writeFileSync(old, "sqlite-fixture");
  assert.throws(() => choose({ initialize: true }));
  assert.equal(choose({ configured: old }), old);
  for (const directory of ["public", "dist"]) {
    const folder = join(repo, directory);
    mkdirSync(folder);
    const configured = join(folder, "cardvault.db");
    writeFileSync(configured, "fixture");
    assert.throws(() => choose({ configured }), /outside/);
  }
  mkdirSync(join(home, "CardVault", "data"), { recursive: true });
  writeFileSync(target, "sqlite-fixture");
  assert.equal(choose(), target);
  assert.throws(() => choose({ initialize: true }));
  writeFileSync(target, "");
  assert.throws(() => choose());
});

test("a different sign-in, collection, address or pre-existing service halts setup", () => {
  const pin = { ...hostIdentity(status()), database: "/data/cardvault.db" };
  checkPinnedHost(undefined, pin);
  checkPinnedHost(pin, { ...pin });
  for (const field of Object.keys(pin)) {
    assert.throws(() => checkPinnedHost(pin, { ...pin, [field]: "other" }));
  }
  assert.throws(() => checkPinnedHost(null, pin));
  assertUnusedServe(null);
  assertUnusedServe({ TCP: {}, Web: null });
  for (const field of ["TCP", "Web", "AllowFunnel", "Foreground"]) {
    assert.throws(() => assertUnusedServe({ [field]: { active: true } }));
  }
});
