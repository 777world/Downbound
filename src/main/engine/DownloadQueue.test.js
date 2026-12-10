"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const queueMethods = require("./DownloadQueue");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function queueHarness(item, createEngine) {
  return Object.assign(
    {
      items: new Map([[item.id, item]]),
      queue: [],
      running: new Map(),
      pausedEngines: new Map(),
      retryTimers: new Map(),
      settings: { maxConcurrentDownloads: 1, retryAttempts: 0 },
      queueSequence: 0,
      stopped: false,
      bulkPauseInProgress: false,
      globalSpeedLimit: 0,
      createEngine,
      persist() {},
      snapshot() {},
      flushProgress() {},
      flushPersistence() {},
      clearRetry(id) {
        clearTimeout(this.retryTimers.get(id));
        this.retryTimers.delete(id);
      },
      requireItem(id) {
        const found = this.items.get(id);
        if (!found) throw new Error("This download no longer exists.");
        return found;
      },
      burnSession() {},
    },
    queueMethods,
  );
}

test("immediate resume after pause keeps the replacement engine running", async (t) => {
  const item = {
    id: "queue-race",
    status: "queued",
    priority: 0,
    queueOrder: 1,
    attempt: 0,
  };
  const engines = [];
  const queue = queueHarness(item, () => {
    const task = deferred();
    const engine = {
      start() {
        engines.push(engine);
        return task.promise;
      },
      async pause() {
        item.status = "paused";
        return true;
      },
      async shutdown() {
        task.resolve();
      },
      finish() {
        task.resolve();
      },
    };
    return engine;
  });
  t.after(() => queue.shutdown());

  queue.enqueue(item);
  const original = engines[0];
  assert.ok(original);
  item.status = "downloading";

  assert.equal(await queue.pause(item.id), true);
  assert.equal(item.status, "paused");
  assert.equal(queue.running.has(item.id), false);

  assert.equal(queue.resume(item.id), true);
  const replacement = engines[1];
  assert.ok(replacement);
  assert.equal(queue.running.get(item.id), replacement);

  original.finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    queue.running.get(item.id),
    replacement,
    "the original start promise must not remove the resumed engine",
  );
});

test("batch pause does not start queued work between active pauses", async (t) => {
  const activeA = {
    id: "active-a",
    status: "downloading",
    priority: 0,
    queueOrder: 1,
  };
  const activeB = {
    id: "active-b",
    status: "downloading",
    priority: 0,
    queueOrder: 2,
  };
  const queued = {
    id: "queued-c",
    status: "queued",
    priority: 0,
    queueOrder: 3,
  };
  const queue = queueHarness(activeA, (item) => {
    throw new Error(`Unexpected engine creation for ${item.id}.`);
  });
  queue.items.set(activeB.id, activeB);
  queue.items.set(queued.id, queued);

  let completedActivePauses = 0;
  for (const item of [activeA, activeB])
    queue.running.set(item.id, {
      async pause() {
        item.status = "paused";
        completedActivePauses++;
        return true;
      },
    });
  queue.queue.push(queued.id);

  const startsAtPauseCount = [];
  queue.createEngine = (item) => {
    const task = deferred();
    return {
      start() {
        startsAtPauseCount.push(completedActivePauses);
        return task.promise;
      },
      async shutdown() {
        task.resolve();
      },
    };
  };
  t.after(() => queue.shutdown());

  const result = await queue.pauseAll({ ids: [activeA.id, activeB.id] });

  assert.deepEqual(result, { count: 2, total: 2, failed: 0 });
  assert.equal(activeA.status, "paused");
  assert.equal(activeB.status, "paused");
  assert.deepEqual(
    startsAtPauseCount,
    [2],
    "unselected work may start only after the entire pause batch settles",
  );
});

test("named queue priority and concurrency are enforced without starving other queues", async (t) => {
  const highOne = { id: "high-one", queueId: "high", status: "queued", priority: 0, queueOrder: 1 };
  const highTwo = { id: "high-two", queueId: "high", status: "queued", priority: 0, queueOrder: 2 };
  const highThree = { id: "high-three", queueId: "high", status: "queued", priority: 0, queueOrder: 3 };
  const low = { id: "low", queueId: "low", status: "queued", priority: 0, queueOrder: 4 };
  const items = [highOne, highTwo, highThree, low];
  const queue = queueHarness(items[0], () => null);
  queue.settings.maxConcurrentDownloads = 4;
  for (const item of items.slice(1)) queue.items.set(item.id, item);
  const started = [];
  const tasks = new Map();
  queue.createEngine = (item) => {
    const task = deferred();
    tasks.set(item.id, task);
    return {
      start() {
        started.push(item.id);
        item.status = "downloading";
        return task.promise;
      },
      shutdown() { task.resolve(); },
    };
  };
  queue.queue.push(...items.map((item) => item.id));
  queue.updateQueueConfigurations([
    { id: "default", settings: { maxConcurrentDownloads: 1 }, paused: false },
    { id: "high", settings: { priority: 20, maxConcurrentDownloads: 2 }, paused: false },
    { id: "low", settings: { priority: 0, maxConcurrentDownloads: 1 }, paused: false },
  ]);
  t.after(() => queue.shutdown());

  assert.deepEqual(started, ["high-one", "high-two", "low"]);
  assert.equal(queue.running.size, 3);
  highOne.status = "completed";
  tasks.get("high-one").resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started.at(-1), "high-three");
  assert.equal(queue.running.size, 3);
});

test("scheduled queues do not block an eligible queue", async (t) => {
  const scheduled = {
    id: "scheduled",
    queueId: "later",
    status: "queued",
    priority: 1,
    queueOrder: 1,
  };
  const available = {
    id: "available",
    queueId: "default",
    status: "queued",
    priority: 0,
    queueOrder: 2,
  };
  const queue = queueHarness(scheduled, () => null);
  queue.settings.maxConcurrentDownloads = 1;
  queue.items.set(available.id, available);
  const started = [];
  let task;
  queue.createEngine = (item) => {
    task = deferred();
    return {
      start() { started.push(item.id); item.status = "downloading"; return task.promise; },
      shutdown() { task.resolve(); },
    };
  };
  queue.queue.push(scheduled.id, available.id);
  const now = new Date();
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const start = (nowMinute + 2) % 1440;
  const end = (nowMinute + 3) % 1440;
  queue.updateQueueConfigurations([
    { id: "default", settings: {}, paused: false },
    {
      id: "later",
      settings: {
        priority: 50,
        maxConcurrentDownloads: 1,
        scheduleEnabled: true,
        scheduleStartMinute: start,
        scheduleEndMinute: end,
      },
      paused: false,
    },
  ]);
  t.after(() => queue.shutdown());

  assert.deepEqual(started, ["available"]);
  assert.equal(queue.running.has(available.id), true);
  assert.equal(queue.running.has(scheduled.id), false);
});

test("manual progression waits for an explicit start-next request", async (t) => {
  const item = {
    id: "manual",
    queueId: "manual-queue",
    status: "queued",
    priority: 0,
    queueOrder: 1,
    attempt: 0,
  };
  let task;
  const queue = queueHarness(item, () => {
    task = deferred();
    return {
      start() { item.status = "downloading"; return task.promise; },
      shutdown() { task.resolve(); },
    };
  });
  queue.queueConfigs = new Map([
    ["default", { id: "default", settings: {}, paused: false }],
    ["manual-queue", {
      id: "manual-queue",
      settings: { automaticProgression: false, maxConcurrentDownloads: 1 },
      paused: true,
    }],
  ]);
  queue.queue.push(item.id);
  queue.pump();
  assert.equal(queue.running.size, 0);
  assert.equal(queue.startNext("manual-queue"), false);

  queue.queueConfigs.get("manual-queue").paused = false;
  assert.equal(queue.startNext("manual-queue"), true);
  assert.equal(queue.running.has(item.id), true);
  t.after(() => queue.shutdown());
});

test("manual progression retries an explicitly started item without starting the next item", async (t) => {
  const item = {
    id: "manual-retry",
    queueId: "manual-queue",
    status: "queued",
    priority: 0,
    queueOrder: 1,
    attempt: 0,
  };
  const next = {
    id: "manual-next",
    queueId: "manual-queue",
    status: "queued",
    priority: 0,
    queueOrder: 2,
    attempt: 0,
  };
  const retryTask = deferred();
  const failure = Object.assign(new Error("Temporary failure."), {
    retryable: true,
    retryAfterMs: 1,
  });
  const starts = [];
  const queue = queueHarness(item, (target) => ({
    start() {
      starts.push(target.id);
      target.status = "downloading";
      if (target.id === item.id && target.attempt === 0)
        return Promise.reject(failure);
      return retryTask.promise;
    },
    shutdown() { retryTask.resolve(); },
  }));
  queue.items.set(next.id, next);
  queue.settings.retryAttempts = 1;
  queue.settings.retryDelaySeconds = 0.001;
  queue.queueConfigs = new Map([
    ["default", { id: "default", settings: {}, paused: false }],
    ["manual-queue", {
      id: "manual-queue",
      settings: { automaticProgression: false, maxConcurrentDownloads: 1 },
      paused: false,
    }],
  ]);
  queue.failItem = (target, error) => {
    target.status = "failed";
    target.error = error.message;
  };
  queue.queue.push(item.id, next.id);
  t.after(() => queue.shutdown());

  assert.equal(queue.startNext("manual-queue"), true);
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.deepEqual(starts, [item.id, item.id]);
  assert.equal(item.status, "downloading");
  assert.equal(next.status, "queued");
  assert.equal(queue.running.has(item.id), true);
  assert.equal(queue.running.has(next.id), false);

  item.status = "completed";
  retryTask.resolve();
  await new Promise((resolve) => setImmediate(resolve));
});

test("queue speed limits remain beneath global and per-download limits", () => {
  const item = {
    id: "rate-limited",
    queueId: "fast",
    status: "downloading",
    downloadSpeedLimit: 30,
  };
  const queue = queueHarness(item, () => null);
  queue.globalSpeedLimit = 80;
  queue.queueConfigs = new Map([
    ["default", { id: "default", settings: {}, paused: false }],
    ["fast", { id: "fast", settings: { speedLimit: 40 }, paused: false }],
  ]);
  assert.equal(queue.limitFor(item), 30);
  item.downloadSpeedLimit = 60;
  assert.equal(queue.limitFor(item), 40);
  queue.globalSpeedLimit = 20;
  assert.equal(queue.limitFor(item), 20);
});
test("repeated start-next requests authorize distinct waiting downloads", async (t) => {
  const busy = { id: "busy", queueId: "manual", status: "downloading" };
  const first = { id: "first", queueId: "manual", status: "queued", queueOrder: 1 };
  const second = { id: "second", queueId: "manual", status: "queued", queueOrder: 2 };
  const queue = queueHarness(busy, () => {
    throw new Error("The occupied slot must prevent new transfers.");
  });
  queue.items.set(first.id, first);
  queue.items.set(second.id, second);
  queue.running.set(busy.id, { shutdown() {} });
  queue.queueConfigs = new Map([
    ["manual", { id: "manual", settings: { automaticProgression: false }, paused: false }],
  ]);
  queue.queue.push(first.id, second.id);
  t.after(() => queue.shutdown());

  assert.equal(queue.startNext("manual"), true);
  assert.equal(first.manualQueueStart, true);
  assert.equal(queue.startNext("manual"), true);
  assert.equal(second.manualQueueStart, true);
  assert.equal(queue.startNext("manual"), false);
  assert.equal(queue.running.size, 1);
});

test("explicit resume consumes queue-pause ownership before persisting", () => {
  const item = { id: "held", queueId: "manual", status: "paused", pausedByQueue: true };
  const queue = queueHarness(item, () => { throw new Error("Held queue must not start"); });
  queue.queueConfigs = new Map([
    ["manual", { id: "manual", settings: { automaticProgression: false }, paused: true }],
  ]);
  const writes = [];
  queue.persist = value => writes.push({ ...value });

  assert.equal(queue.resume(item.id), true);
  assert.equal(item.status, "queued");
  assert.equal(item.pausedByQueue, undefined);
  assert.equal(writes.at(-1).pausedByQueue, undefined);
  assert.equal(item.manualQueueStart, true);
  assert.equal(queue.running.size, 0);
});

test("rejected explicit resume preserves queue-pause ownership", () => {
  const item = { id: "expired", status: "paused", pausedByQueue: true, sessionRequired: true };
  const queue = queueHarness(item, () => null);
  assert.throws(() => queue.resume(item.id), /Session expired/);
  assert.equal(item.pausedByQueue, true);
  assert.equal(item.status, "paused");
});

test("pausing a waiting manual download withdraws its pending start authorization", async () => {
  const item = { id: "waiting", queueId: "manual", status: "queued", manualQueueStart: true };
  const queue = queueHarness(item, () => { throw new Error("Unexpected start"); });
  queue.queue.push(item.id);
  assert.equal(await queue.pause(item.id), true);
  assert.equal(item.status, "paused");
  assert.equal(item.manualQueueStart, undefined);
  assert.deepEqual(queue.queue, []);
});

test("a pending retry respects the destination queue's manual-start policy after a move", async (t) => {
  const { DownloadQueuesService } = require("./DownloadQueuesService");
  const item = { id: "moved-retry", queueId: "source", status: "queued", attempt: 0 };
  const failure = Object.assign(new Error("Temporary failure"), { retryable: true, retryAfterMs: 20 });
  let starts = 0;
  const queue = queueHarness(item, () => ({
    start() { starts++; return Promise.reject(failure); },
    shutdown() {},
  }));
  queue.settings.retryAttempts = 1;
  queue.settings.retryDelaySeconds = 0.001;
  const configs = ["source", "target"].map(id => ({
    id, settings: { automaticProgression: false }, paused: false,
  }));
  const service = new DownloadQueuesService({
    manager: queue, repository: { list: () => configs, moveDownloads: () => 1 },
  });
  queue.failItem = target => { target.status = "failed"; };
  t.after(() => queue.shutdown());
  assert.equal(queue.startNext("source"), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(item.status, "retrying");
  service.moveDownloads([item.id], "target");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(starts, 1);
  assert.equal(item.status, "queued");
  assert.notEqual(item.manualQueueStart, true);
  assert.equal(queue.running.size, 0);
});

test("full slots leave the waiting queue untouched until the next admission", async (t) => {
  const active = { id: "active", queueId: "default", status: "downloading", queueOrder: 1 };
  const low = { id: "low", queueId: "default", status: "queued", queueOrder: 2 };
  const high = { id: "high", queueId: "default", status: "queued", priority: 10, queueOrder: 3 };
  const starts = [];
  const queue = queueHarness(active, item => {
    const task = deferred();
    return { start() { starts.push(item.id); item.status = "downloading"; return task.promise; }, shutdown() { task.resolve(); } };
  });
  queue.items.set(low.id, low);
  queue.items.set(high.id, high);
  queue.running.set(active.id, {});
  queue.queue.push(low.id, high.id);
  let sortCalls = 0;
  queue.queue.sort = function (compare) { sortCalls++; return Array.prototype.sort.call(this, compare); };
  for (let i = 0; i < 20; i++) queue.pump();
  assert.equal(sortCalls, 0);
  assert.deepEqual(starts, []);
  queue.running.delete(active.id);
  active.status = "completed";
  queue.pump();
  assert.deepEqual(starts, ["high"]);
  assert.equal(sortCalls, 1);
  await queue.shutdown();
});

test("blocked queue policy is computed once per admission pass and refreshed on the next pass", async (t) => {
  const item = { id: "0", queueId: "manual", status: "queued", queueOrder: 1 };
  let started;
  const queue = queueHarness(item, item => {
    const task = deferred();
    return { start() { started = item.id; item.status = "downloading"; return task.promise; }, shutdown() { task.resolve(); } };
  });
  queue.queueConfigs = new Map([["manual", { id: "manual", paused: false, settings: { automaticProgression: false } }]]);
  for (let i = 1; i < 2000; i++) queue.items.set(String(i), { id: String(i), queueId: "manual", status: "queued", queueOrder: i + 1 });
  queue.queue = [...queue.items.keys()];
  const policy = t.mock.method(queue, "queueSettingsFor", queue.queueSettingsFor);
  queue.pump();
  assert.equal(policy.mock.callCount(), 1);
  assert.equal(started, undefined);
  queue.queueConfigs.get("manual").settings.automaticProgression = true;
  queue.pump();
  assert.equal(started, "0");
  assert.equal(policy.mock.callCount(), 2);
  await queue.shutdown();
});

test("reordering large history avoids spread limits and advances order even if persistence fails", () => {
  const item = { id: "one", status: "queued", queueOrder: 2 };
  const second = { id: "two", status: "queued", queueOrder: 3 };
  const queue = queueHarness(item, () => null);
  queue.stopped = true;
  queue.items.set(second.id, second);
  for (let i = 0; i < 130000; i++)
    queue.items.set("old-"+i, { id: "old-"+i, status: "completed", queueOrder: i+10 });
  assert.equal(queue.reorder(["two", "one"]), true);
  assert.equal(second.queueOrder, 130010);
  assert.equal(item.queueOrder, 130011);
  queue.persist = () => { throw new Error("disk write failed"); };
  assert.throws(() => queue.reorder(["one", "two"]), /disk write failed/);
  assert.equal(item.queueOrder, 130012);
  assert.equal(queue.allocateQueueOrder(), 130013);
});

test("manual start selects highest priority, earliest order and stable ties without sorting", () => {
  const make = (id, priority, queueOrder, extra = {}) => ({ id, priority, queueOrder, queueId: "default", status: "queued", ...extra });
  const rows = [make("low", 1, 1), make("later", 3, 4), make("first", 3, 2), make("tie", 3, 2), make("already", 10, 1, { manualQueueStart: true })];
  const queue = queueHarness(rows[0], () => null);
  queue.stopped = true;
  for (const item of rows) queue.items.set(item.id, item);
  assert.equal(queue.startNext("default"), true);
  assert.equal(rows[2].manualQueueStart, true);
  assert.equal(queue.startNext("default"), true);
  assert.equal(rows[3].manualQueueStart, true);
});
