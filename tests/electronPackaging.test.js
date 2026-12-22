import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

test("Mac and Windows packages include the server, native shell and preload bridge", async () => {
  const included = (file) => manifest.build.files.some((pattern) =>
    pattern.endsWith("/**") ? file.startsWith(pattern.slice(0, -2)) : pattern === file,
  );
  const visited = new Set();
  async function inspect(file, trail = []) {
    if (visited.has(file)) return;
    visited.add(file);
    assert.ok(included(file), `Missing packaged module: ${[...trail, file].join(" → ")}`);
    const source = await readFile(new URL(file, root), "utf8");
    for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)) {
      if (!specifier.startsWith(".")) continue;
      await inspect(path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)), [...trail, file]);
    }
  }
  await inspect("server.js");
  await inspect(manifest.main);
  await inspect("src/electron/preload.cjs");
  assert.ok(included("dist/index.html"));
  assert.ok(manifest.build.asarUnpack.includes("node_modules/better-sqlite3/**"));
});

test("Windows installer ships its tray icon and the Mac app opts into Continuity Camera", async () => {
  const { build, scripts } = manifest;
  assert.match(scripts["win:build"], /electron-builder --win --x64/);
  assert.ok(build.win.target.includes("nsis"));
  const resource = build.win.extraResources.find((file) => file.to === "icon.ico");
  assert.equal(resource.from, build.win.icon);
  const icon = await readFile(new URL(resource.from, root));
  assert.deepEqual([...icon.subarray(0, 4)], [0, 0, 1, 0]);
  assert.equal(build.mac.extendInfo.NSCameraUseContinuityCameraDeviceType, true);
  assert.ok(build.mac.extendInfo.NSCameraUsageDescription);
});

test("desktop dev uses portable commands and overrides LAN and HTTPS web settings", async () => {
  assert.equal(manifest.scripts["win:dev"], manifest.scripts["mac:dev"]);
  const source = await readFile(new URL("src/electron/dev.js", root), "utf8");
  let commands;
  vm.runInNewContext(source.replace(/^import .*;\n/gm, ""), {
    concurrently(input) { commands = input; return { result: Promise.resolve() }; },
  });
  for (const name of ["api", "vite", "electron"]) {
    const { env, command } = commands.find((item) => item.name === name);
    assert.equal(env.HOST, "127.0.0.1");
    assert.equal(env.CARDVAULT_DEV_URL, "http://127.0.0.1:3000");
    assert.equal(env.CARDVAULT_API_URL, "http://127.0.0.1:3001");
    assert.equal(env.SSL_KEY_FILE, "");
    assert.doesNotMatch(command, /\b[A-Z_]+=|\bbash\b/);
  }
});
