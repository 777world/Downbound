"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const persistenceMethods = require("./DownloadPersistence");

function restoreHarness(savedItems, queueConfigs, settings = {}) {
  const manager = Object.assign(
    {
      items: new Map(),
      queue: [],
      queueConfigs: new Map(queueConfigs.map((queue) => [queue.id, queue])),
      settings: { resumeOnStartup: false, ...settings },
      repo: { getAll: () => savedItems },
      downloadTagsRepo: { getAllAssignments: () => new Map() },
      sessionVault: null,
      rememberedSessions: new Set(),
      persisted: [],
      pumpCalls: 0,
      queueConfigFor(id) {
        return this.queueConfigs.get(id) ||
          this.queueConfigs.get("default") ||
          { id: "default", settings: {}, paused: false };
      },
      queueSettingsFor(id) {
        const queue = this.queueConfigFor(id);
        return { ...this.settings, ...(queue.settings || {}) };
      },
      previewDestination() {
        return { folder: "C:/Downloads" };
      },
      pump() {
        this.pumpCalls++;
      },
    },
    persistenceMethods,
  );
  manager.persist = (item) => manager.persisted.push({ ...item });
  return manager;
}

test("restore keeps scheduled and paused-queue entries queued, but pauses ordinary and non-durable retries", async () => {
  const manager = restoreHarness(
    [
      { id: "scheduled", queueId: "scheduled", status: "queued", headers: {} },
      { id: "held", queueId: "held", status: "queued", headers: {} },
      { id: "ordinary", queueId: "default", status: "queued", headers: {} },
      { id: "retrying", queueId: "scheduled", status: "retrying", headers: {} },
    ],
    [
      { id: "default", settings: {}, paused: false },
      { id: "scheduled", settings: { scheduleEnabled: true }, paused: false },
      { id: "held", settings: {}, paused: true },
    ],
  );

  await manager.restoreDownloads();

  assert.equal(manager.items.get("scheduled").status, "queued");
  assert.equal(manager.items.get("held").status, "queued");
  assert.equal(manager.items.get("ordinary").status, "paused");
  assert.equal(manager.items.get("retrying").status, "paused");
  assert.deepEqual(manager.queue, ["scheduled", "held"]);
  assert.equal(manager.pumpCalls, 1);
  assert.equal(manager.persisted.length, 4);
});

test("resume-on-startup requeues ordinary downloads without bypassing queue policy", async () => {
  const manager = restoreHarness(
    [
      { id: "automatic", queueId: "default", status: "queued", headers: {} },
      { id: "manual", queueId: "manual", status: "queued", headers: {} },
    ],
    [
      { id: "default", settings: {}, paused: false },
      {
        id: "manual",
        settings: { automaticProgression: false },
        paused: false,
      },
    ],
    { resumeOnStartup: true },
  );

  await manager.restoreDownloads();

  assert.equal(manager.items.get("automatic").status, "queued");
  assert.equal(manager.items.get("manual").status, "queued");
  assert.deepEqual(manager.queue, ["automatic", "manual"]);
  assert.equal(manager.items.get("manual").manualQueueStart, undefined);
  assert.equal(manager.pumpCalls, 1);
});

test("active target reservation keeps the start-time routing rules after queue settings change", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const root = await fs.mkdtemp(path.join(__dirname, ".reservation-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const original = path.join(root, "original-documents");
  const changed = path.join(root, "changed-documents");
  const item = {
    id: "active", status: "connecting", queueId: "work",
    kind: "file", filename: "unknown", savePath: root,
    destinationPolicy: { queueManaged: true },
  };
  const settings = { defaultDownloadPath: root, destinationRules: { Documents: original } };
  const manager = restoreHarness([], [{ id: "work", settings, paused: false }]);
  manager.items.set(item.id, item);
  manager.reservationQueue = Promise.resolve();
  manager.previewDestination = ({ filename }, policy) => ({
    folder: filename.endsWith(".pdf") ? policy.destinationRules.Documents : policy.defaultDownloadPath,
  });

  const reserve = manager.createTargetReservation(item, manager.queueSettingsFor("work"));
  settings.destinationRules.Documents = changed;
  await fs.mkdir(original, { recursive: true });
  await fs.writeFile(path.join(original, "report.pdf"), "existing");
  const result = await reserve({ filename: "report.pdf" });

  assert.deepEqual(result, { filename: "report (1).pdf", savePath: original });
  assert.equal(item.targetReserved, true);
  assert.equal(await fs.readFile(path.join(original, "report.pdf"), "utf8"), "existing");
  assert.equal(await fs.access(changed).then(() => true, () => false), false);
});

test("a new transfer uses updated routing while explicit destinations remain unchanged", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const root = await fs.mkdtemp(path.join(__dirname, ".reservation-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const newFolder = path.join(root, "new");
  const explicitFolder = path.join(root, "explicit");
  const settings = { defaultDownloadPath: newFolder };
  const manager = restoreHarness([], [{ id: "work", settings, paused: false }]);
  manager.reservationQueue = Promise.resolve();
  manager.previewDestination = (_input, policy) => ({ folder: policy.defaultDownloadPath });
  const routed = { id: "routed", queueId: "work", kind: "file", savePath: root, destinationPolicy: { queueManaged: true } };
  const explicit = { id: "explicit", queueId: "work", kind: "file", savePath: explicitFolder, destinationExplicit: true };
  manager.items.set(routed.id, routed);
  manager.items.set(explicit.id, explicit);
  const route = manager.createTargetReservation(routed, manager.queueSettingsFor("work"));
  const direct = manager.createTargetReservation(explicit, manager.queueSettingsFor("work"));
  assert.equal((await route({ filename: "report.pdf" })).savePath, newFolder);
  assert.equal((await direct({ filename: "report.pdf" })).savePath, explicitFolder);
});

test("interrupted retry does not carry manual start permission across restart", async () => {
  const manager = restoreHarness(
    [{ id: "retrying", queueId: "manual", status: "retrying", manualQueueStart: true, headers: {} }],
    [{ id: "manual", settings: { automaticProgression: false }, paused: false }],
    { resumeOnStartup: true },
  );
  await manager.restoreDownloads();
  assert.equal(manager.items.get("retrying").status, "queued");
  assert.equal(manager.items.get("retrying").manualQueueStart, undefined);
});
