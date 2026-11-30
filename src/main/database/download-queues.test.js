"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Database } = require("./database");
const { DownloadsRepo } = require("./downloads-repo");
const {
  DEFAULT_QUEUE_ID,
  DownloadQueuesRepo,
} = require("./download-queues-repo");

function saveDownload(repo, id, queueId = DEFAULT_QUEUE_ID) {
  return repo.save({
    id,
    url: "https://example.test/" + id,
    filename: id + ".bin",
    savePath: "C:/Downloads",
    status: "queued",
    downloadedSize: 123,
    createdAt: "2026-01-01T00:00:00.000Z",
    queueId,
    priority: 1,
    queueOrder: 42,
  });
}

async function openDatabase(t, suffix) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-queues-" + suffix + "-"));
  const database = new Database(folder);
  await database.initialize();
  t.after(async () => {
    database.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  return {
    folder,
    database,
    downloads: new DownloadsRepo(database),
    queues: new DownloadQueuesRepo(database),
  };
}

test("v3 migration assigns existing downloads to Default without changing status or order", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-queues-v3-"));
  const Native = require("better-sqlite3");
  const legacy = new Native(path.join(folder, "downbound.db"));
  legacy.exec([
    "CREATE TABLE downloads (",
    "id TEXT PRIMARY KEY, url TEXT NOT NULL, filename TEXT NOT NULL,",
    "savePath TEXT NOT NULL, status TEXT NOT NULL, totalSize INTEGER DEFAULT 0,",
    "downloadedSize INTEGER DEFAULT 0, speed REAL DEFAULT 0, mimeType TEXT,",
    "category TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,",
    "error TEXT, headers TEXT, kind TEXT DEFAULT 'file', metadata TEXT NOT NULL DEFAULT '{}'",
    ");",
    "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
  ].join("\n"));
  legacy.prepare(
    "INSERT INTO downloads (id,url,filename,savePath,status,downloadedSize,createdAt,updatedAt,metadata) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    "legacy",
    "https://example.test/legacy",
    "legacy.bin",
    "C:/Downloads",
    "queued",
    123,
    "2025-01-01T00:00:00.000Z",
    "2025-01-02T00:00:00.000Z",
    JSON.stringify({ priority: 1, queueOrder: 42 }),
  );
  legacy.pragma("user_version = 3");
  legacy.close();

  const database = new Database(folder);
  await database.initialize();
  t.after(async () => {
    database.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  const item = new DownloadsRepo(database).get("legacy");
  const queues = new DownloadQueuesRepo(database);
  assert.equal(database.db.pragma("user_version", { simple: true }), 4);
  assert.equal(queues.get(DEFAULT_QUEUE_ID).name, "Default");
  assert.equal(item.queueId, DEFAULT_QUEUE_ID);
  assert.equal(item.status, "queued");
  assert.equal(item.downloadedSize, 123);
  assert.equal(item.priority, 1);
  assert.equal(item.queueOrder, 42);
});

test("queue settings validate, persist, rename, and retain paused state", async (t) => {
  const { queues } = await openDatabase(t, "settings");
  const created = queues.create("  Research   Queue ", {
    priority: 12,
    maxConcurrentDownloads: 4,
    speedLimit: 2 * 1024 * 1024,
    scheduleEnabled: true,
    scheduleStartMinute: 60,
    scheduleEndMinute: 360,
    destinationRules: { Documents: "C:/Research" },
    automaticProgression: false,
  });
  assert.equal(created.name, "Research Queue");
  assert.equal(created.settings.priority, 12);
  assert.equal(created.settings.maxConcurrentDownloads, 4);
  assert.equal(created.settings.scheduleEnabled, true);
  assert.equal(created.settings.automaticProgression, false);
  assert.equal(queues.rename(created.id, "Archive").name, "Archive");
  assert.equal(queues.updateSettings(created.id, { speedLimit: 0 }).settings.speedLimit, 0);
  assert.equal(queues.setPaused(created.id, true).paused, true);
  assert.throws(() => queues.create(" archive "), /already exists/);
  assert.throws(() => queues.updateSettings(created.id, { speedLimit: -1 }), /out of range/);
  assert.throws(() => queues.updateSettings(created.id, { arbitrary: true }), /Unknown queue setting/);
  assert.throws(() => queues.create("Invalid path", { destinationRules: { Documents: "relative" } }), /absolute folders/);
  assert.throws(() => queues.create("x".repeat(65)), /1 to 64/);
});

test("moving and deleting queues preserve download state and order", async (t) => {
  const { downloads, queues } = await openDatabase(t, "membership");
  const one = saveDownload(downloads, "one");
  saveDownload(downloads, "two");
  const archive = queues.create("Archive");
  assert.throws(() => queues.moveDownloads(["one", "missing"], archive.id), /no longer exist/);
  assert.equal(downloads.get("one").queueId, DEFAULT_QUEUE_ID);
  assert.equal(queues.moveDownloads(["one", "two"], archive.id), 2);
  assert.equal(downloads.get("one").queueId, archive.id);
  assert.deepEqual(queues.delete(archive.id), { deleted: true, moved: 2 });
  const restored = downloads.get("one");
  assert.equal(restored.queueId, DEFAULT_QUEUE_ID);
  assert.equal(restored.status, one.status);
  assert.equal(restored.downloadedSize, one.downloadedSize);
  assert.equal(restored.queueOrder, one.queueOrder);
  assert.throws(() => queues.delete(DEFAULT_QUEUE_ID), /cannot be deleted/);
});