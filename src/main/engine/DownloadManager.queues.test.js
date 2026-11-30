"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Database } = require("../database/database");
const { DownloadsRepo } = require("../database/downloads-repo");
const {
  DownloadQueuesRepo,
  QUEUE_SETTINGS_DEFAULTS,
} = require("../database/download-queues-repo");
const { DownloadManager } = require("./DownloadManager");
const { DownloadQueuesService } = require("./DownloadQueuesService");

function megaFolderFixture() {
  return {
    name: "Shared folder",
    key: "root-key",
    directory: true,
    children: [
      {
        name: "Nested folder",
        key: "nested-key",
        nodeId: "nested-1",
        directory: true,
        children: [
          {
            name: "payload.bin",
            key: "file-key",
            nodeId: "file-1",
            directory: false,
            size: 42,
          },
        ],
      },
    ],
  };
}

test("DownloadManager preserves selected queues and queue destinations across intake paths", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-manager-queues-"));
  const database = new Database(folder);
  await database.initialize();
  const downloads = new DownloadsRepo(database);
  const queues = new DownloadQueuesRepo(database);
  const queueRoot = path.join(folder, "queue-root");
  const documentsRoot = path.join(folder, "queue-documents");
  const mediaRoot = path.join(folder, "queue-media");
  const torrentRoot = path.join(folder, "queue-torrents");
  const queue = queues.create("Work", {
    ...QUEUE_SETTINGS_DEFAULTS,
    defaultDownloadPath: queueRoot,
    destinationRules: { Documents: documentsRoot, Video: mediaRoot, Torrents: torrentRoot },
    maxConcurrentDownloads: 1,
    speedLimit: 2048,
  });
  const engineOptions = new Map();
  let megaLoadCount = 0;
  const settings = {
      defaultDownloadPath: path.join(folder, "global-root"),
      destinationRules: {},
      organizeByType: false,
      autoStartDownloads: false,
      maxConcurrentDownloads: 4,
      maxConnectionsPerDownload: 8,
      requestTimeoutSeconds: 30,
      speedLimit: 8192,
      retryAttempts: 0,
    };
  const manager = new DownloadManager({
    settings,
    downloadsRepo: downloads,
    downloadQueuesRepo: queues,
    tempPath: path.join(folder, "temp"),
    loadMega: async () => {
      megaLoadCount++;
      return megaFolderFixture();
    },
    engineFactory: (item, options) => {
      engineOptions.set(item.id, options);
      return new EventEmitter();
    },
  });
  t.after(async () => {
    manager.stopped = true;
    database.close();
    await fs.rm(folder, { recursive: true, force: true });
  });

  await assert.rejects(
    manager.addDownload({
      url: "https://mega.nz/folder/share#F!key",
      queueId: "missing-queue",
    }), /available download queue/,
  );
  assert.equal(megaLoadCount, 0);

  const megaId = await manager.addDownload({
    url: "https://mega.nz/folder/share#F!key",
    queueId: queue.id,
    startImmediately: false,
  });
  const megaItem = manager.requireItem(megaId);
  assert.equal(megaItem.queueId, queue.id);
  assert.equal(megaItem.savePath, path.join(queueRoot, "Shared folder", "Nested folder"));
  assert.equal(downloads.get(megaId).queueId, queue.id);
  assert.equal(await fs.stat(megaItem.savePath).then((entry) => entry.isDirectory()), true);

  const fileId = await manager.addDownload({
    url: "https://example.test/report.pdf",
    queueId: queue.id,
    startImmediately: false,
  });
  assert.equal(manager.requireItem(fileId).queueId, queue.id);
  assert.equal(manager.requireItem(fileId).savePath, documentsRoot);
  assert.equal(downloads.get(fileId).queueId, queue.id);
  assert.equal(manager.requireItem(fileId).destinationExplicit, false);
  assert.deepEqual(manager.requireItem(fileId).destinationPolicy, { queueManaged: true });

  const torrentId = await manager.addTorrent({
    torrent: "magnet:?xt=urn:btih:0123456789012345678901234567890123456789",
    torrentName: "Archive",
    queueId: queue.id,
    startImmediately: false,
  });
  assert.equal(manager.requireItem(torrentId).queueId, queue.id);
  assert.equal(downloads.get(torrentId).queueId, queue.id);
  assert.equal(manager.requireItem(torrentId).destinationExplicit, false);
  assert.deepEqual(manager.requireItem(torrentId).destinationPolicy, { queueManaged: true });

  const mediaId = await manager.addMedia({
    url: "https://media.example.test/watch/one",
    media: { title: "Clip", type: "video", audioOnly: false },
    queueId: queue.id,
    startImmediately: false,
  });
  assert.equal(manager.requireItem(mediaId).queueId, queue.id);
  assert.equal(downloads.get(mediaId).queueId, queue.id);
  assert.equal(manager.requireItem(mediaId).destinationExplicit, false);
  assert.deepEqual(manager.requireItem(mediaId).destinationPolicy, { queueManaged: true });
  assert.equal(manager.requireItem(mediaId).savePath, mediaRoot);

  const nextDocuments = path.join(folder, "updated-documents");
  const nextMedia = path.join(folder, "updated-media");
  const nextTorrents = path.join(folder, "updated-torrents");
  const queueService = new DownloadQueuesService({ manager, repository: queues });
  queueService.updateSettings(queue.id, {
    destinationRules: { Documents: nextDocuments, Video: nextMedia, Torrents: nextTorrents },
  });
  assert.equal(manager.requireItem(fileId).savePath, nextDocuments);
  assert.equal(manager.requireItem(mediaId).savePath, nextMedia);
  assert.equal(manager.requireItem(torrentId).savePath, nextTorrents);

  const restored = new DownloadManager({
    settings,
    downloadsRepo: downloads,
    downloadQueuesRepo: queues,
    tempPath: path.join(folder, "temp"),
    engineFactory: () => new EventEmitter(),
  });
  t.after(() => { restored.stopped = true; });
  await restored.restoreDownloads();
  const fileTarget = await restored.reserveTarget(restored.requireItem(fileId), { filename: "report.pdf" });
  const mediaTarget = await restored.reserveTarget(restored.requireItem(mediaId), { filename: "clip.mp4" });
  const torrentTarget = await restored.reserveTarget(restored.requireItem(torrentId), { filename: "Archive.tar" });
  assert.equal(fileTarget.savePath, nextDocuments);
  assert.equal(mediaTarget.savePath, nextMedia);
  assert.equal(torrentTarget.savePath, nextTorrents);

  manager.createEngine(manager.requireItem(fileId));
  assert.equal(engineOptions.get(fileId).maxConcurrentDownloads, 1);
  assert.equal(engineOptions.get(fileId).speedLimit, 2048);
});