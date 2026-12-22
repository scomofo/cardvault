import test from "node:test";
import assert from "node:assert/strict";
import { settingsAPI } from "../src/lib/api.js";
import { setupPassword } from "../src/lib/authApi.js";
import { startTestServer } from "./helpers/testServer.js";

for (const mode of ["session", "proxy"]) {
  test(`settings and setup requests authenticate with the ${mode} token`, async (t) => {
    const proxyToken = "test-only-proxy-token";
    const { baseUrl } = await startTestServer(t, {
      dirPrefix: "cardvault-settings-auth-",
      env: { PROXY_TOKEN: mode === "proxy" ? proxyToken : "" },
    });
    const originalFetch = globalThis.fetch;
    const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const values = new Map();
    t.after(() => {
      globalThis.fetch = originalFetch;
      if (storage) Object.defineProperty(globalThis, "localStorage", storage);
      else delete globalThis.localStorage;
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, value: { getItem: (key) => values.get(key) ?? null },
    });
    globalThis.fetch = (path, options) => originalFetch(baseUrl + path, options);

    const session = mode === "session" ? await setupPassword("test-password") : null;
    await assert.rejects(settingsAPI.ebayStatus(), { status: 401 });
    values.set("cv_proxy_token", proxyToken);
    if (session) values.set("cv_session_token", session.data.token);

    await settingsAPI.saveEbayCredentials({
      appId: "app-id", certId: "cert-id", ruName: "TestRuName",
      sandbox: true, callbackUrl: baseUrl + "/api/ebay/callback",
    });
    assert.equal((await settingsAPI.ebayStatus()).configured, true);
    await settingsAPI.setEbayEnvironment(false);
    assert.equal((await settingsAPI.ebayStatus()).sandbox, false);
    assert.equal((await settingsAPI.disconnectEbay()).disconnected, true);
    await settingsAPI.saveAiKey("sk-ant-test-settings-0123456789");
    assert.equal((await settingsAPI.aiStatus()).configured, true);
    await settingsAPI.update({ cv_service_autostart: "true" });
    assert.equal((await settingsAPI.get()).cv_service_autostart, "true");

    values.clear();
    await assert.rejects(settingsAPI.disconnectEbay(), { status: 401 });
  });
}
