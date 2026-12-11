"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Database } = require("./database");
const { DownloadsRepo } = require("./downloads-repo");
const { DownloadManager } = require("../engine/DownloadManager");

async function fixture(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-progress-"));
  const db = new Database(folder);
  await db.initialize();
  const repo = new DownloadsRepo(db);
  const manager = new DownloadManager({ downloadsRepo: repo });
  t.after(async () => {
    clearTimeout(manager.persistenceTimer);
    clearTimeout(manager.progressTimer);
    db.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  const add = (id, extra = {}) => {
    const item = {
      id, url: "https://example.test/" + id, filename: id + ".bin",
      savePath: folder, status: "downloading", totalSize: 1000,
      downloadedSize: 10, headers: { Accept: "*/*" }, ...extra,
    };
    manager.items.set(id, item);
    manager.persist(item);
    return item;
  };
  const progress = (item, size) => {
    item.downloadedSize = size;
    manager.progressDirty.add(item.id);
  };
  return { db, repo, manager, add, progress };
}

test("one atomic progress flush excludes private and removed jobs and preserves credential redaction", async (t) => {
  const { db, repo, manager, add, progress } = await fixture(t);
  const a = add("a"), b = add("b"), secret = add("private", {privateSession:true});
  progress(a, 120); progress(b, 320); progress(secret, 90);
  a.sessionHeaders = {Cookie:"fixture-private"};
  a.headers.Authorization = "fixture-private";
  manager.progressDirty.add("missing");
  const batch = t.mock.method(repo, "saveProgressBatch", repo.saveProgressBatch);
  manager.flushPersistence();
  assert.equal(batch.mock.callCount(), 1);
  assert.equal(batch.mock.calls[0].arguments[0].length, 2);
  assert.equal(repo.get("a").downloadedSize,120);
  assert.equal(repo.get("b").downloadedSize,320);
  assert.equal(repo.get("private"),null);
  assert.equal(repo.get("missing"),null);
  assert.equal(manager.progressDirty.size,0);
  const raw = JSON.stringify(db.db.prepare("SELECT * FROM downloads").all());
  assert.ok(!raw.includes("fixture-private"));
  assert.equal(a.sessionHeaders.Cookie,"fixture-private");
});

test("failed batch rolls back every update, retains dirty entries, and retries successfully", async (t) => {
  const {db,repo,manager,add,progress} = await fixture(t);
  const a=add("a"), b=add("b");
  const oldUpdatedAt=a.updatedAt;
  progress(a,200);progress(b,400);
  db.db.exec("CREATE TRIGGER fail_progress BEFORE UPDATE ON downloads WHEN NEW.id='b' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  assert.throws(()=>manager.flushPersistence(), /fixture failure/);
  assert.equal(repo.get("a").downloadedSize,10);
  assert.equal(repo.get("b").downloadedSize,10);
  assert.equal(a.updatedAt,oldUpdatedAt);
  assert.deepEqual([...manager.progressDirty],["a","b"]);
  db.db.exec("DROP TRIGGER fail_progress");
  manager.flushPersistence();
  assert.equal(repo.get("a").downloadedSize,200);
  assert.equal(repo.get("b").downloadedSize,400);
  assert.equal(manager.progressDirty.size,0);
});

test("terminal save remains immediate, failed individual write retains dirty state", async (t) => {
  const {db,repo,manager,add,progress} = await fixture(t);
  const a=add("a");
  progress(a,200);
  db.db.exec("CREATE TRIGGER fail_progress BEFORE UPDATE ON downloads BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  assert.throws(()=>manager.persist(a), /fixture failure/);
  assert.equal(manager.progressDirty.has("a"),true);
  db.db.exec("DROP TRIGGER fail_progress");
  a.status="completed";a.downloadedSize=1000;
  manager.persist(a);
  assert.equal(repo.get("a").status,"completed");
  assert.equal(repo.get("a").downloadedSize,1000);
  assert.equal(manager.progressDirty.size,0);
});

test("scheduled progress failure is reported and retried without dropping dirty state", async (t) => {
  const {db,repo,manager,add,progress} = await fixture(t);
  const a=add("a"); progress(a,500);
  let warnings=0;
  manager.on("persistence-error",()=>warnings++);
  db.db.exec("CREATE TRIGGER fail_progress BEFORE UPDATE ON downloads BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  t.mock.timers.enable({apis:["setTimeout"]});
  manager.schedulePersistence();
  t.mock.timers.tick(2000);
  assert.equal(warnings,1);
  assert.equal(manager.progressDirty.has("a"),true);
  assert.equal(repo.get("a").downloadedSize,10);
  db.db.exec("DROP TRIGGER fail_progress");
  t.mock.timers.tick(2000);
  assert.equal(repo.get("a").downloadedSize,500);
  assert.equal(manager.progressDirty.size,0);
  assert.equal(manager.persistenceTimer,null);
});
