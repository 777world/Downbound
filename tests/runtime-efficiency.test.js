"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const { formatTrayTooltip } = require("../src/main/tray-tooltip");

test("tray uses the same sorted public transfer information without cloning history", () => {
  const manager = new DownloadManager();
  const statuses = ["completed", "downloading", "paused", "processing", "connecting", "seeding", "failed"];
  for (let i = 0; i < 70; i++) {
    manager.items.set(String(i), {
      id: String(i), url: "https://example.test/file", filename: "file-" + i,
      createdAt: new Date(i * 1000).toISOString(), status: statuses[i % statuses.length],
      headers: { Cookie: "secret" }, sessionHeaders: { Cookie: "secret" },
      downloadedSize: i, totalSize: 100, speed: i * 1024,
    });
  }
  const expected = formatTrayTooltip(manager.getAll());
  const actual = manager.getTrayDownloads();
  assert.deepEqual(actual, manager.getAll().filter(i => ["connecting", "downloading", "processing"].includes(i.status)));
  assert.equal(formatTrayTooltip(actual), expected);
  assert.equal(manager.hasActiveTransfers(), true);
  for (const item of manager.items.values()) item.status = "completed";
  assert.equal(manager.hasActiveTransfers(), false);
  assert.deepEqual(manager.getTrayDownloads(), []);
  manager.items.get("0").status = "seeding";
  assert.equal(manager.hasActiveTransfers(), true);
});

test("progress coalesces at 250ms, terminal flush remains immediate and removed jobs cancel empty timers", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const manager = new DownloadManager();
  manager.items.set("a", {id:"a"});
  const updates = [];
  manager.on("progress", data => updates.push(data));
  for (let i = 0; i < 100; i++) manager.queueProgress("a", {downloadedSize:i});
  t.mock.timers.tick(249);
  assert.deepEqual(updates, []);
  t.mock.timers.tick(1);
  assert.deepEqual(updates, [{id:"a",downloadedSize:99}]);
  manager.queueProgress("a",{downloadedSize:100});
  manager.flushProgress();
  assert.deepEqual(updates.at(-1), {id:"a",downloadedSize:100});
  manager.queueProgress("a",{downloadedSize:101});
  manager.discardProgress("a");
  assert.equal(manager.progressTimer,null);
  assert.equal(manager.persistenceTimer,null);
  t.mock.timers.tick(2000);
  assert.equal(updates.length,2);
});
