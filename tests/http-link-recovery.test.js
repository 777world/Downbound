"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Database } = require("../src/main/database/database");
const { DownloadsRepo } = require("../src/main/database/downloads-repo");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const { TransferWorker } = require("../src/main/engine/transfer-worker");
const { fixtureServer, waitFor, checksum } = require("./helpers");

async function interruptedDownload(t, url) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-recovery-"));
  const savePath = path.join(root, "downloads");
  const tempPath = path.join(root, "partial");
  const db = new Database(root);
  const worker = new TransferWorker("http");
  let manager;
  t.after(async () => {
    try {
      await manager?.shutdown();
    } finally {
      await worker.close();
      db.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  await db.initialize();
  const downloadsRepo = new DownloadsRepo(db);
  const startManager = () => new DownloadManager({
    settings: { defaultDownloadPath: savePath, maxConnectionsPerDownload: 1 },
    tempPath,
    downloadsRepo,
    engineFactory: (_item, options) => worker.createTransfer(options),
  });
  manager = startManager();
  const id = await manager.addDownload({ url });
  await waitFor(() => manager.requireItem(id).downloadedSize > 0);
  assert.equal(await manager.pause(id), true);
  const stateFile = path.join(tempPath, id, `.downbound-${id}.json`);
  const checkpoint = await fs.readFile(stateFile, "utf8");
  const [offset] = JSON.parse(checkpoint).offsets;
  assert.ok(offset > 0 && offset < manager.requireItem(id).totalSize);
  return {
    id,
    offset,
    checkpoint,
    savePath,
    stateFile,
    get manager() { return manager; },
    async reopen() {
      await manager.shutdown();
      manager = startManager();
      await manager.restoreDownloads();
    },
  };
}

test("a refreshed redirect to the same final resource preserves progress after restart", async (t) => {
  const server = await fixtureServer(t, { size: 2 * 1024 * 1024, delay: 45 });
  const job = await interruptedDownload(t, `${server.url}/redirect?old`);
  await job.manager.recover(job.id, { url: `${server.url}/redirect?new` });
  assert.equal(await fs.readFile(job.stateFile, "utf8"), job.checkpoint);
  await job.reopen();
  const firstNewRequest = server.state.requests.length;
  assert.equal(job.manager.resume(job.id), true);
  await waitFor(() => job.manager.requireItem(job.id).status === "completed", 10_000);
  const item = job.manager.requireItem(job.id);
  assert.deepEqual(await fs.readFile(item.filePath), server.state.data);
  assert.ok(server.state.requests.slice(firstNewRequest).some((r) => r.range === `bytes=${job.offset}-`));
});

test("a new URL with the original whole-file SHA-256 reuses the durable prefix", async (t) => {
  const server = await fixtureServer(t, {
    size: 2 * 1024 * 1024,
    delay: 45,
    extra(_request, response, url, state) {
      response.setHeader("X-Checksum-SHA256", checksum(state.data));
      if (url.search === "?new") state.etag = '"fixture-v2"';
    },
  });
  const job = await interruptedDownload(t, `${server.url}/file.bin?old`);
  await job.manager.recover(job.id, { url: `${server.url}/file.bin?new` });
  assert.equal(job.manager.resume(job.id), true);
  await waitFor(() => job.manager.requireItem(job.id).status === "completed", 10_000);
  assert.deepEqual(await fs.readFile(job.manager.requireItem(job.id).filePath), server.state.data);
  assert.ok(server.state.requests.some((request) => request.url.endsWith("?new") && request.range === `bytes=${job.offset}-`));
});

test("a reused ETag on a different URL leaves the checkpoint untouched", async (t) => {
  const server = await fixtureServer(t, { size: 2 * 1024 * 1024, delay: 45 });
  const job = await interruptedDownload(t, `${server.url}/file.bin?old`);
  await job.manager.recover(job.id, { url: `${server.url}/file.bin?unverified` });
  await job.reopen();
  assert.equal(job.manager.resume(job.id), true);
  await waitFor(() => job.manager.requireItem(job.id).status === "failed", 10_000);
  assert.equal(job.manager.requireItem(job.id).errorCode, "RECOVERY_FILE_UNVERIFIED");
  assert.equal(await fs.readFile(job.stateFile, "utf8"), job.checkpoint);
  assert.deepEqual(await fs.readdir(job.savePath), []);

  await job.manager.recover(job.id, { url: `${server.url}/file.bin?old` });
  assert.equal(job.manager.resume(job.id), true);
  await waitFor(() => job.manager.requireItem(job.id).status === "completed", 10_000);
  assert.deepEqual(await fs.readFile(job.manager.requireItem(job.id).filePath), server.state.data);
});

test("browser refresh adopts the replacement cookie only for the matching path", async (t) => {
  const server = await fixtureServer(t, { size: 2 * 1024 * 1024, delay: 45 });
  const job = await interruptedDownload(t, `${server.url}/redirect?old`);
  job.manager.requireItem(job.id).awaitingBrowserConfirmation = true;
  const firstNewRequest = server.state.requests.length;
  const url = `${server.url}/redirect?new`;
  await assert.rejects(job.manager.refreshBrowserDownload(job.id, { url, cookieJar: "invalid" }), /cookies must be a list/i);
  assert.equal(job.manager.requireItem(job.id).url, `${server.url}/redirect?old`);
  await job.manager.refreshBrowserDownload(job.id, {
    url,
    headers: { Cookie: "legacy=browser" },
    cookieJar: [{ name: "renewed", value: "yes", domain: "127.0.0.1", path: "/file.bin" }],
  });
  await waitFor(() => job.manager.requireItem(job.id).status === "completed", 10_000);
  const observed = server.state.requests.slice(firstNewRequest);
  assert.ok(observed.some((request) => request.url === "/redirect?new" && !request.cookie));
  assert.ok(observed.some((request) => request.url === "/file.bin" && request.range === `bytes=${job.offset}-` && request.cookie === "renewed=yes"));
  assert.deepEqual(await fs.readFile(job.manager.requireItem(job.id).filePath), server.state.data);
});
