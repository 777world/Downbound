"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Database } = require("../database/database");
const { DownloadsRepo } = require("../database/downloads-repo");
const { DownloadQueuesRepo } = require("../database/download-queues-repo");
const { DownloadQueuesService } = require("./DownloadQueuesService");

async function openFixture(t, name) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-queue-service-" + name + "-"));
  const database = new Database(folder);
  await database.initialize();
  t.after(async () => {
    database.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  return {
    database,
    downloads: new DownloadsRepo(database),
    queues: new DownloadQueuesRepo(database),
  };
}

function saveDownload(repo, id, queueId = "default", status = "paused") {
  return repo.save({
    id,
    url: "https://example.test/" + id,
    filename: id + ".bin",
    savePath: "C:/Downloads",
    status,
    downloadedSize: 123,
    createdAt: "2026-01-01T00:00:00.000Z",
    queueId,
    priority: 1,
    queueOrder: 8,
  });
}

function managerHarness(items, downloads = null) {
  return {
    settings: {
      defaultDownloadPath: "C:/Downloads",
      destinationRules: { Documents: "C:/Documents" },
      organizeByType: false,
      maxConcurrentDownloads: 12,
      speedLimit: 0,
    },
    items: new Map(items.map((item) => [item.id, item])),
    queueConfigs: new Map(),
    snapshots: 0,
    updateQueueConfigurations(queues) {
      this.queueConfigs = new Map(queues.map((queue) => [queue.id, queue]));
    },
    queueSettingsFor(id) {
      const queue = this.queueConfigs.get(id) || this.queueConfigs.get("default");
      return { ...this.settings, ...(queue?.settings || {}) };
    },
    previewDestination(input = {}, settings = this.settings) {
      const category = input.kind === "torrent"
        ? "Torrents"
        : input.media
          ? input.media.type === "subtitle" ? "Documents" : input.media.audioOnly ? "Audio" : "Video"
          : /\.pdf$/i.test(input.filename || input.url || "") ? "Documents" : "Other";
      const rule = settings.destinationRules?.[category];
      const base = rule || settings.defaultDownloadPath;
      return { folder: !rule && settings.organizeByType ? path.join(base, category) : base };
    },
    persist(item) { if (downloads) downloads.save(item, item); },
    requireItem(id) {
      const item = this.items.get(id);
      if (!item) throw new Error("This download no longer exists.");
      return item;
    },
    snapshot() { this.snapshots++; },
    async pause(id) {
      this.requireItem(id).status = "paused";
      return true;
    },
    resumeResult: false,
    resume(id) {
      if (!this.resumeResult) return false;
      this.requireItem(id).status = "queued";
      return true;
    },
    startNext(id) { this.startedQueue = id; return true; },
    pump() { this.pumped = true; },
  };
}

test("queue service moves inactive downloads and deletion returns them to Default", async (t) => {
  const { downloads, queues } = await openFixture(t, "membership");
  const saved = saveDownload(downloads, "one");
  const queue = queues.create("Archive");
  const live = [
    { ...saved, queueId: "default", status: "paused", destinationExplicit: false, filename: "one.bin", savePath: "C:/Downloads", destinationPolicy: { queueManaged: true } },
    { id: "active", queueId: "default", status: "downloading" },
    { id: "private", queueId: "default", status: "paused", privateSession: true },
  ];
  const manager = managerHarness(live, downloads);
  const service = new DownloadQueuesService({ manager, repository: queues });

  assert.equal(service.moveDownloads(["one"], queue.id), 1);
  assert.equal(manager.requireItem("one").queueId, queue.id);
  assert.equal(downloads.get("one").queueId, queue.id);
  assert.deepEqual(manager.requireItem("one").destinationPolicy, { queueManaged: true });
  assert.deepEqual(downloads.get("one").destinationPolicy, { queueManaged: true });
  assert.equal(manager.requireItem("one").savePath, "C:/Downloads");
  assert.equal(manager.pumped, true);
  assert.throws(() => service.moveDownloads(["active"], queue.id), /Pause active downloads/);
  assert.throws(() => service.moveDownloads(["private"], queue.id), /Private-window/);
  assert.throws(() => service.moveDownloads(["missing"], queue.id), /no longer exists/);

  assert.deepEqual(service.delete(queue.id), { deleted: true, moved: 1 });
  const restored = downloads.get("one");
  assert.equal(manager.requireItem("one").queueId, "default");
  assert.equal(restored.queueId, "default");
  assert.equal(restored.status, saved.status);
  assert.equal(restored.downloadedSize, saved.downloadedSize);
  assert.equal(restored.queueOrder, saved.queueOrder);
  assert.ok(manager.snapshots >= 2);
});

test("queue resume preserves queue-pause ownership if an item cannot resume yet", async (t) => {
  const { queues } = await openFixture(t, "pause-resume");
  const queue = queues.create("Night");
  const active = {
    id: "active",
    queueId: queue.id,
    status: "downloading",
    pausedByQueue: false,
  };
  const manager = managerHarness([active]);
  const service = new DownloadQueuesService({ manager, repository: queues });

  assert.deepEqual(await service.pause(queue.id), { paused: 1, total: 1, failed: 0 });
  assert.equal(queues.get(queue.id).paused, true);
  assert.equal(active.status, "paused");
  assert.equal(active.pausedByQueue, true);

  assert.deepEqual(await service.resume(queue.id), { resumed: 0, total: 1, failed: 1 });
  assert.equal(active.pausedByQueue, true);
  assert.equal(queues.get(queue.id).paused, false);

  manager.resumeResult = true;
  assert.deepEqual(await service.resume(queue.id), { resumed: 1, total: 1, failed: 0 });
  assert.equal(active.status, "queued");
  assert.equal(Object.hasOwn(active, "pausedByQueue"), false);
});

test("queue destination changes refresh and persist only pending queue-managed items", async (t) => {
  const { downloads, queues } = await openFixture(t, "settings");
  const manager = managerHarness([], downloads);
  const service = new DownloadQueuesService({ manager, repository: queues });
  const created = service.create("Documents");
  assert.equal(created.settings.defaultDownloadPath, "C:/Downloads");
  assert.deepEqual(created.settings.destinationRules, { Documents: "C:/Documents" });
  assert.equal(created.settings.organizeByType, false);

  const pending = {
    id: "pending", queueId: created.id, status: "paused", filename: "report.pdf",
    url: "https://example.test/report.pdf", savePath: "C:/Old", destinationExplicit: false,
    destinationPolicy: { queueManaged: true }, kind: "file",
  };
  const explicit = {
    id: "explicit", queueId: created.id, status: "paused", filename: "picked.pdf",
    url: "https://example.test/picked.pdf", savePath: "D:/Picked", destinationExplicit: true, kind: "file",
  };
  const reserved = {
    id: "reserved", queueId: created.id, status: "paused", filename: "reserved.pdf",
    url: "https://example.test/reserved.pdf", savePath: "E:/Reserved", destinationExplicit: false,
    targetReserved: true, kind: "file",
  };
  for (const item of [pending, explicit, reserved]) {
    manager.items.set(item.id, item);
    downloads.save(item, item);
  }

  const updated = service.updateSettings(created.id, {
    priority: 5,
    maxConcurrentDownloads: 2,
    automaticProgression: false,
    defaultDownloadPath: "C:/Updated",
    destinationRules: { Documents: "C:/UpdatedDocuments" },
  });
  assert.equal(updated.settings.priority, 5);
  assert.equal(updated.settings.maxConcurrentDownloads, 2);
  assert.equal(updated.settings.automaticProgression, false);
  assert.equal(manager.queueConfigs.get(created.id).settings.priority, 5);
  assert.equal(pending.savePath, "C:/UpdatedDocuments");
  assert.deepEqual(pending.destinationPolicy, { queueManaged: true });
  assert.equal(downloads.get("pending").savePath, "C:/UpdatedDocuments");
  assert.equal(downloads.get("pending").destinationPolicy.queueManaged, true);
  assert.equal(explicit.savePath, "D:/Picked");
  assert.equal(explicit.destinationPolicy, undefined);
  assert.equal(reserved.savePath, "E:/Reserved");
  assert.equal(reserved.destinationPolicy, undefined);
});
test("queue deletion returns active and queued members to Default without changing transfer state", async (t) => {
  const { downloads, queues } = await openFixture(t, "delete-members");
  const queue = queues.create("Work");
  saveDownload(downloads, "running", queue.id, "downloading");
  saveDownload(downloads, "waiting", queue.id, "queued");
  const manager = managerHarness([
    { id: "running", queueId: queue.id, status: "downloading" },
    { id: "waiting", queueId: queue.id, status: "queued" },
  ]);
  const service = new DownloadQueuesService({ manager, repository: queues });

  assert.deepEqual(service.delete(queue.id), { deleted: true, moved: 2 });
  for (const id of ["running", "waiting"]) {
    assert.equal(downloads.get(id).queueId, "default");
    assert.equal(manager.requireItem(id).queueId, "default");
  }
  assert.equal(downloads.get("running").status, "downloading");
  assert.equal(downloads.get("waiting").status, "queued");
});

test("startNext rejects paused queues and delegates one-item progression", async (t) => {
  const { queues } = await openFixture(t, "start-next");
  const queue = queues.create("Manual");
  const manager = managerHarness([]);
  const service = new DownloadQueuesService({ manager, repository: queues });

  assert.equal(service.startNext(queue.id), true);
  assert.equal(manager.startedQueue, queue.id);
  await service.pause(queue.id);
  assert.throws(() => service.startNext(queue.id), /Resume this queue/);
});