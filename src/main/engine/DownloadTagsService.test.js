"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Database } = require("../database/database");
const { DownloadsRepo } = require("../database/downloads-repo");
const { DownloadTagsRepo } = require("../database/download-tags-repo");
const { DownloadTagsService } = require("./DownloadTagsService");
const { DownloadManager } = require("./DownloadManager");

function saveDownload(repo, id) {
  return repo.save({
    id,
    url: `https://example.test/${id}.bin`,
    filename: `${id}.bin`,
    savePath: "C:/Downloads",
    status: "paused",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
}

async function openManager(folder) {
  const database = new Database(folder);
  await database.initialize();
  const downloadsRepo = new DownloadsRepo(database);
  const downloadTagsRepo = new DownloadTagsRepo(database);
  const manager = new DownloadManager({
    settings: {
      resumeOnStartup: false,
      scheduleEnabled: false,
      maxConcurrentDownloads: 2,
      retryAttempts: 0,
    },
    downloadsRepo,
    downloadTagsRepo,
    engineFactory: () => {
      throw new Error("Paused fixture must not start a transfer.");
    },
  });
  await manager.restoreDownloads();
  return { database, downloadsRepo, downloadTagsRepo, manager };
}

test("tag service restores assignments, updates live items, and rejects private-session tagging", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-tag-service-"));
  let first = await openManager(folder);
  t.after(async () => {
    first.manager.stopped = true;
    first.database.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  saveDownload(first.downloadsRepo, "one");
  saveDownload(first.downloadsRepo, "two");
  const work = first.downloadTagsRepo.create("Work");
  await first.manager.restoreDownloads();
  const service = new DownloadTagsService({ manager: first.manager, repository: first.downloadTagsRepo });
  const fullAssignmentReads = first.downloadTagsRepo.getAllAssignments.bind(first.downloadTagsRepo);
  let fullAssignmentReadCount = 0;
  first.downloadTagsRepo.getAllAssignments = () => {
    fullAssignmentReadCount++;
    return fullAssignmentReads();
  };
  assert.equal(service.assign(["one", "two"], [work.id]), 2);
  assert.equal(fullAssignmentReadCount, 0);
  assert.deepEqual(first.manager.requireItem("one").downloadTagIds, [work.id]);
  assert.deepEqual(first.manager.getAll().find((item) => item.id === "two").downloadTagIds, [work.id]);
  assert.equal(service.unassign(["one"], [work.id]), 1);
  assert.deepEqual(first.manager.requireItem("one").downloadTagIds, []);

  const privateItem = {
    id: "private",
    privateSession: true,
    status: "paused",
    downloadTagIds: [],
  };
  first.manager.items.set(privateItem.id, privateItem);
  assert.throws(() => service.assign([privateItem.id], [work.id]), /private-window/);
  first.manager.items.delete(privateItem.id);

  first.manager.stopped = true;
  first.database.close();
  first = await openManager(folder);
  assert.deepEqual(first.manager.requireItem("one").downloadTagIds, []);
  assert.deepEqual(first.manager.requireItem("two").downloadTagIds, [work.id]);
  assert.equal(first.downloadTagsRepo.getForDownload("two")[0].name, "Work");
});

test("deleting a tag removes it from the live list and persistent assignments", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-tag-delete-"));
  const { database, downloadsRepo, downloadTagsRepo, manager } = await openManager(folder);
  t.after(async () => {
    manager.stopped = true;
    database.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  saveDownload(downloadsRepo, "one");
  await manager.restoreDownloads();
  const tag = downloadTagsRepo.create("Temporary");
  const service = new DownloadTagsService({ manager, repository: downloadTagsRepo });
  service.assign(["one"], [tag.id]);
  assert.equal(service.delete(tag.id), true);
  assert.deepEqual(manager.requireItem("one").downloadTagIds, []);
  assert.deepEqual(downloadTagsRepo.getAllAssignments(), new Map());
});