"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { DownloadQueuesService } = require("./DownloadQueuesService");

test("queue destination updates do not retarget active or finished transfers", () => {
  const queue = { id: "work", settings: {}, paused: false };
  const items = ["queued", "paused", "connecting", "downloading", "processing", "completed", "cancelled", "failed"].map(status => ({
    id: status, queueId: queue.id, status, savePath: "C:/Original",
  }));
  const persisted = [];
  const manager = {
    settings: {},
    items: new Map(items.map(item => [item.id, item])),
    previewDestination: () => ({ folder: "D:/New" }),
    persist: item => persisted.push(item.id),
    snapshot() {},
  };
  const repository = {
    list: () => [queue],
    updateSettings: (_id, settings) => ({ ...queue, settings }),
  };
  const service = new DownloadQueuesService({ manager, repository });

  service.updateSettings(queue.id, { defaultDownloadPath: "D:/New" });

  for (const item of items) {
    const protectedStatus = ["connecting", "downloading", "processing", "completed", "cancelled"].includes(item.status);
    assert.equal(item.savePath, protectedStatus ? "C:/Original" : "D:/New", item.status);
    assert.equal(Boolean(item.destinationPolicy), !protectedStatus, item.status);
  }
  assert.deepEqual(persisted, ["queued", "paused", "failed"]);
});

test("moving a queue-paused download keeps it paused without transferring pause ownership", async () => {
  const item = { id: "one", queueId: "source", status: "paused", pausedByQueue: true };
  const queues = ["source", "target", "default"].map(id => ({ id, settings: {}, paused: true }));
  const resumed = [];
  const persisted = [];
  const manager = {
    settings: {}, items: new Map([[item.id, item]]),
    requireItem: () => item,
    persist: value => persisted.push({ ...value }),
    snapshot() {},
    resume: id => { resumed.push(id); return true; },
  };
  const repository = {
    list: () => queues,
    moveDownloads: () => 1,
    setPaused() {},
  };
  const service = new DownloadQueuesService({ manager, repository });
  service.moveDownloads([item.id], "source");
  assert.equal(item.pausedByQueue, true, "same-queue assignment preserves ownership");
  service.moveDownloads([item.id], "target");
  assert.equal(item.status, "paused");
  assert.equal(item.pausedByQueue, undefined);
  assert.equal(persisted.at(-1).pausedByQueue, undefined);
  assert.deepEqual(await service.resume("target"), { resumed: 0, total: 0, failed: 0 });
  assert.deepEqual(resumed, []);
});

test("deleting a queue leaves its paused downloads paused without stale ownership", async () => {
  const item = { id: "one", queueId: "source", status: "paused", pausedByQueue: true };
  const manager = {
    settings: {}, items: new Map([[item.id, item]]),
    snapshot() {},
    resume() { throw new Error("Unexpected resume"); },
  };
  const repository = {
    list: () => [],
    delete: () => ({ deleted: true, moved: 1 }),
    setPaused() {},
  };
  const service = new DownloadQueuesService({ manager, repository });
  service.delete("source");
  assert.equal(item.queueId, "default");
  assert.equal(item.status, "paused");
  assert.equal(item.pausedByQueue, undefined);
  assert.deepEqual(await service.resume("default"), { resumed: 0, total: 0, failed: 0 });
});

test("manual start authorization does not follow a waiting item into another queue", () => {
  const item = { id: "waiting", queueId: "source", status: "queued", manualQueueStart: true };
  const manager = {
    settings: {}, items: new Map([[item.id, item]]),
    requireItem: () => item,
    snapshot() {},
  };
  const repository = { list: () => [], moveDownloads: () => 1 };
  const service = new DownloadQueuesService({ manager, repository });
  service.moveDownloads([item.id], "source");
  assert.equal(item.manualQueueStart, true);
  service.moveDownloads([item.id], "target");
  assert.equal(item.manualQueueStart, undefined);
  assert.equal(item.status, "queued");
});

test("queue transition cannot be interrupted by resume, delete or membership changes", async () => {
  const item = { id: "active", queueId: "work", status: "downloading" };
  const other = { id: "other", queueId: "other", status: "paused" };
  const states = [];
  let finishPause;
  const manager = {
    settings: {}, items: new Map([[item.id, item], [other.id, other]]),
    requireItem(id) { return this.items.get(id); },
    pause: () => new Promise(resolve => { finishPause = () => { item.status = "paused"; resolve(true); }; }),
    resume() { item.status = "queued"; return true; },
    snapshot() {},
  };
  const repository = {
    list: () => [],
    setPaused: (id, value) => states.push([id, value]),
    moveDownloads: () => 1,
    delete: () => ({ deleted: true, moved: 1 }),
  };
  const service = new DownloadQueuesService({ manager, repository });
  const pending = service.pause("work");
  try {
    await assert.rejects(service.resume("work"), /queue operation.*progress/i);
    await assert.rejects(service.pause("work"), /queue operation.*progress/i);
    assert.throws(() => service.delete("work"), /queue operation.*progress/i);
    assert.throws(() => service.moveDownloads([other.id], "work"), /queue operation.*progress/i);
    assert.deepEqual(states, [["work", true]]);
    assert.deepEqual(await service.resume("other"), { resumed: 0, total: 0, failed: 0 });
  } finally {
    finishPause();
    await pending;
  }
  assert.equal(item.status, "paused");
  assert.deepEqual(await service.resume("work"), { resumed: 1, total: 1, failed: 0 });
  assert.equal(item.status, "queued");
});
