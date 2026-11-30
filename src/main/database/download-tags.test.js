"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Database } = require("./database");
const { DownloadsRepo } = require("./downloads-repo");
const { DownloadTagsRepo } = require("./download-tags-repo");

async function fixture(t, suffix, { legacyVersion2 = false } = {}) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), `downbound-tags-${suffix}-`));
  if (legacyVersion2) {
    const Native = require("better-sqlite3");
    const legacy = new Native(path.join(folder, "downbound.db"));
    legacy.exec(`CREATE TABLE downloads (
      id TEXT PRIMARY KEY, url TEXT NOT NULL, filename TEXT NOT NULL,
      savePath TEXT NOT NULL, status TEXT NOT NULL, totalSize INTEGER DEFAULT 0,
      downloadedSize INTEGER DEFAULT 0, speed REAL DEFAULT 0, mimeType TEXT,
      category TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      error TEXT, headers TEXT, kind TEXT DEFAULT 'file', metadata TEXT NOT NULL DEFAULT '{}'
    ); CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO downloads (id,url,filename,savePath,status,createdAt,updatedAt,metadata)
      VALUES ('legacy','https://example.test/legacy.bin','legacy.bin','C:/Downloads','paused','2025-01-01','2025-01-02','{"priority":1}');
    INSERT INTO settings (key,value) VALUES ('theme','"graphite"');
    PRAGMA user_version = 2;`);
    legacy.close();
  }
  const database = new Database(folder);
  await database.initialize();
  t.after(() => {
    database.close();
    return fs.rm(folder, { recursive: true, force: true });
  });
  const downloads = new DownloadsRepo(database);
  const tags = new DownloadTagsRepo(database);
  return { database, downloads, tags };
}

function saveDownload(downloads, id) {
  return downloads.save({
    id,
    url: `https://example.test/${id}.bin`,
    filename: `${id}.bin`,
    savePath: "C:/Downloads",
    status: "paused",
    createdAt: "2026-01-01T00:00:00.000Z",
    downloadedSize: 0,
    downloadTagIds: ["must-not-be-duplicated-in-metadata"],
  });
}

test("fresh and v2 databases gain separate tag tables without rewriting download metadata", async (t) => {
  const fresh = await fixture(t, "fresh");
  const legacy = await fixture(t, "legacy", { legacyVersion2: true });
  for (const { database } of [fresh, legacy]) {
    assert.equal(database.db.pragma("user_version", { simple: true }), 4);
    const tables = database.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).all().map(({ name }) => name);
    assert.ok(tables.includes("download_tags"));
    assert.ok(tables.includes("download_tag_assignments"));
  }
  assert.equal(legacy.downloads.get("legacy").filename, "legacy.bin");
  assert.equal(legacy.downloads.get("legacy").status, "paused");
  assert.equal(legacy.downloads.get("legacy").priority, 1);
  assert.equal(legacy.database.db.prepare("SELECT value FROM settings WHERE key='theme'").get().value, '"graphite"');

  saveDownload(fresh.downloads, "kept");
  const row = fresh.database.db.prepare("SELECT metadata FROM downloads WHERE id=?").get("kept");
  assert.equal(Object.hasOwn(JSON.parse(row.metadata), "downloadTagIds"), false);
  assert.equal(fresh.downloads.get("kept").filename, "kept.bin");
  assert.equal(fresh.downloads.get("kept").status, "paused");
});

test("tags normalize names, assign in bulk, rename, unassign, and cascade on deletion", async (t) => {
  const { database, downloads, tags } = await fixture(t, "lifecycle");
  saveDownload(downloads, "one");
  saveDownload(downloads, "two");
  const research = tags.create("  Team   Research ");
  const archive = tags.create("Archive");
  assert.equal(research.name, "Team Research");
  assert.throws(() => tags.create("team research"), /already exists/);
  assert.throws(() => tags.create("\n"), /Tag names/);

  assert.equal(tags.assign(["one", "two"], [research.id, archive.id]), 4);
  assert.equal(tags.assign(["one", "two"], [research.id, archive.id]), 0);
  assert.deepEqual(new Set(tags.getAllAssignments().get("one")), new Set([research.id, archive.id]));
  const selectedAssignments = tags.getAssignmentsForDownloads(["one", "missing"]);
  assert.deepEqual([...selectedAssignments.keys()], ["one"]);
  assert.deepEqual(
    new Set(selectedAssignments.get("one")),
    new Set([research.id, archive.id]),
  );
  assert.equal(tags.rename(research.id, "Reading List").name, "Reading List");
  assert.equal(tags.unassign(["one"], [archive.id]), 1);
  assert.deepEqual(tags.getForDownload("one").map(({ id }) => id), [research.id]);
  assert.equal(tags.delete(archive.id), true);
  assert.deepEqual(tags.getAllAssignments().get("two"), [research.id]);

  downloads.remove("two");
  assert.equal(tags.getAllAssignments().has("two"), false);
  assert.equal(database.db.pragma("foreign_keys", { simple: true }), 1);
});

test("invalid assignment batches are rejected without partial writes", async (t) => {
  const { downloads, tags } = await fixture(t, "validation");
  saveDownload(downloads, "one");
  const tag = tags.create("Review");
  assert.throws(() => tags.assign(["one", "missing"], [tag.id]), /downloads no longer exist/);
  assert.throws(() => tags.assign(["one"], [tag.id, "missing-tag"]), /tags no longer exist/);
  assert.deepEqual(tags.getAllAssignments(), new Map());
  assert.throws(() => tags.assign("one", [tag.id]), /selection/);
  assert.throws(() => tags.rename(tag.id, "x".repeat(65)), /1 to 64/);
});

test("tag export imports by tag name, is idempotent, and skips absent local downloads", async (t) => {
  const source = await fixture(t, "source");
  saveDownload(source.downloads, "one");
  const alpha = source.tags.create("Alpha");
  const beta = source.tags.create("Beta");
  source.tags.assign(["one"], [alpha.id, beta.id]);
  const data = source.tags.exportData();
  data.assignments.push({ downloadId: "not-in-this-profile", tagId: alpha.id });

  const target = await fixture(t, "target");
  saveDownload(target.downloads, "one");
  const first = target.tags.importData(data);
  assert.deepEqual(first, { tagsCreated: 2, assignmentsAdded: 2, missingDownloads: 1 });
  assert.deepEqual(target.tags.getForDownload("one").map(({ name }) => name), ["Alpha", "Beta"]);
  assert.deepEqual(target.tags.importData(data), { tagsCreated: 0, assignmentsAdded: 0, missingDownloads: 1 });

  const invalid = { ...data, assignments: [{ downloadId: "one", tagId: "unknown" }] };
  assert.throws(() => target.tags.importData(invalid), /invalid assignment/i);
  assert.equal(target.tags.list().length, 2);
});