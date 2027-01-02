import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants, copyFile, chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const DAY = 86400000;
const PHOTO = /^[a-zA-Z0-9_-]{1,128}\.(jpg|png|webp)$/;
const SNAPSHOT = /^(auto|manual)-\d{13}-[a-f0-9-]{36}$/;
const database = "cardvault.db";
const protectedCopy = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE;
const root = db => db.name + ".backups";
const enabled = db => db.prepare("SELECT value FROM settings WHERE key='auto_backup'").get()?.value === "true";

async function requireDirectory(path) {
  if (!(await lstat(path)).isDirectory()) throw new Error("Expected a private backup directory.");
}

async function fingerprint(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || !stat.size) throw new Error("Missing or unreadable backup file.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes: stat.size, sha256: hash.digest("hex") };
}

async function copyPrivate(source, destination) {
  if (!(await lstat(source)).isFile()) throw new Error("Invalid source file.");
  await copyFile(source, destination, protectedCopy);
  await chmod(destination, 0o600);
}

function inspectDatabase(folder, photos) {
  const db = new Database(join(folder, database), { readonly: true, fileMustExist: true });
  try {
    if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("Database integrity check failed.");
    const imageIds = new Set(photos.map(name => name.split(".")[0]));
    const check = id => {
      if (id && !imageIds.has(id)) throw new Error("A referenced photo is missing. Sync all photos and try again.");
    };
    let cards = 0;
    for (const row of db.prepare("SELECT front_img_id, back_img_id FROM user_items").iterate()) {
      cards++;
      check(row.front_img_id);
      check(row.back_img_id);
    }
    for (const row of db.prepare("SELECT snapshot FROM shared_batches").iterate()) {
      for (const entry of JSON.parse(row.snapshot).entries) {
        check(entry.frontImgId);
        check(entry.backImgId);
      }
    }
    return cards;
  } finally { db.close(); }
}

async function readJson(folder, name) {
  const path = join(folder, name);
  if (!(await lstat(path)).isFile()) throw new Error("Expected a regular file.");
  return JSON.parse(await readFile(path, "utf8"));
}

async function validate(folder, manifest) {
  await requireDirectory(folder);
  await requireDirectory(join(folder, "images"));
  if (manifest?.version !== 1 || !Array.isArray(manifest.files) || manifest.files[0]?.name !== database) {
    throw new Error("Invalid backup format.");
  }
  const names = new Set();
  for (const file of manifest.files) {
    if (typeof file.name !== "string" || names.has(file.name) || (names.size && !PHOTO.test(file.name))) throw new Error("Invalid file in backup.");
    names.add(file.name);
    const actual = await fingerprint(file.name === database ? join(folder, database) : join(folder, "images", file.name));
    if (actual.bytes !== file.bytes || actual.sha256 !== file.sha256) throw new Error("Backup checksum mismatch.");
  }
  return inspectDatabase(folder, [...names].slice(1));
}

export async function verifySnapshot(folder) {
  await requireDirectory(folder);
  const manifest = await readJson(folder, "manifest.json");
  const cards = await validate(folder, manifest);
  if (cards !== manifest.cards) throw new Error("Backup card count mismatch.");
  return manifest;
}

// Recovery is deliberately separate from the running server. Never overwrite
// a database or mix an old photo directory into a current collection.
export async function restoreSnapshot(folder, target) {
  const manifest = await verifySnapshot(folder);
  await mkdir(target, { mode: 0o700 });
  try {
    await mkdir(join(target, "images"), { mode: 0o700 });
    for (const { name } of manifest.files) {
      const path = name === database ? database : join("images", name);
      await copyPrivate(join(folder, path), join(target, path));
    }
    await validate(target, manifest);
    return join(target, database);
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}

async function listSnapshots(db) {
  const dir = root(db);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await requireDirectory(dir);
  const snapshots = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SNAPSHOT.test(entry.name)) continue;
    try {
      const { id, created, cards, photos, bytes } = await readJson(join(dir, entry.name), "summary.json");
      if (id === entry.name && [created, cards, photos, bytes].every(Number.isSafeInteger)) snapshots.push({ id, created, cards, photos, bytes });
    } catch { /* An incomplete copy must never count as a recovery point. */ }
  }
  return snapshots.sort((a, b) => b.created - a.created);
}

async function makeSnapshot(db, automatic) {
  const created = Date.now();
  const id = (automatic ? "auto-" : "manual-") + created + "-" + randomUUID();
  const staging = join(root(db), ".writing-" + id);
  const images = join(dirname(db.name), "images");
  await mkdir(staging, { mode: 0o700 });
  try {
    await mkdir(join(staging, "images"), { mode: 0o700 });
    const dbFile = join(staging, database);
    await db.backup(dbFile);
    await chmod(dbFile, 0o600);
    const files = [{ name: database, ...await fingerprint(dbFile) }];
    let photos = [];
    try {
      await requireDirectory(images);
      photos = (await readdir(images)).filter(name => PHOTO.test(name));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    for (const name of photos) {
      const source = join(images, name);
      files.push({ name, ...await fingerprint(source) });
      await copyPrivate(source, join(staging, "images", name));
    }
    const manifest = { version: 1, files };
    const cards = await validate(staging, manifest);
    const summary = { id, created, cards, photos: photos.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) };
    await writeFile(join(staging, "manifest.json"), JSON.stringify({ ...manifest, cards }), { mode: 0o600 });
    await writeFile(join(staging, "summary.json"), JSON.stringify(summary), { mode: 0o600 });
    await rename(staging, join(root(db), id));
    return summary;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export function createBackupManager(db) {
  let busy = false;
  let lastError = "";
  async function run({ verify, automatic = false } = {}) {
    if (busy) throw new Error("A backup check is already running.");
    busy = true;
    try {
      const snapshots = await listSnapshots(db);
      if (verify !== undefined) {
        if (!snapshots.some(s => s.id === verify)) throw new Error("Unknown backup.");
        await verifySnapshot(join(root(db), verify));
        return;
      }
      const daily = snapshots.filter(s => s.id.startsWith("auto-"));
      if (automatic && (!enabled(db) || daily[0]?.created > Date.now() - DAY)) return;
      await makeSnapshot(db, automatic);
      if (automatic) {
        for (const old of daily.slice(6)) await rm(join(root(db), old.id), { recursive: true });
      }
      lastError = "";
    } catch (error) {
      if (!verify) lastError = error.message;
      throw error;
    } finally { busy = false; }
  }
  async function status() {
    return { automatic: enabled(db), snapshots: await listSnapshots(db), busy, lastError, folder: root(db) };
  }
  function start(server) {
    const tick = () => {
      if (db.open && enabled(db) && !busy) run({ automatic: true }).catch(error => console.warn("Automatic backup failed", error.message));
    };
    const timer = setInterval(tick, 15 * 60000);
    timer.unref();
    server.once("close", () => clearInterval(timer));
    tick();
  }
  return { run, status, start };
}
