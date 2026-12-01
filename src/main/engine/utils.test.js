const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Database } = require("../database/database");
const { DownloadsRepo } = require("../database/downloads-repo");
const { SettingsRepo } = require("../database/settings-repo");
const {
  sanitizeFilename,
  getFilenameFromURL,
  formatBytes,
} = require("./utils");
const { DownloadManager } = require("./DownloadManager");
test("download metadata helpers sanitize and format safely", () => {
  assert.equal(sanitizeFilename("../bad:name?.mp4"), "_bad_name_.mp4");
  assert.equal(
    getFilenameFromURL("https://example.test/path%20name.zip"),
    "path name.zip",
  );
  assert.equal(formatBytes(1536), "1.5 KB");
});
test("filename sanitizing strips truncation-edge dots and spaces and preserves Unicode characters", () => {
  assert.equal(
    sanitizeFilename("a".repeat(219) + ".suffix"),
    "a".repeat(219),
  );
  assert.equal(
    sanitizeFilename("a".repeat(219) + " .suffix"),
    "a".repeat(219),
  );
  const unicode = sanitizeFilename("a".repeat(219) + "😀tail");
  assert.equal(unicode, "a".repeat(219) + "😀");
  assert.equal(Array.from(unicode).length, 220);
  assert.equal(sanitizeFilename("CON." + "x".repeat(240)).startsWith("_CON."), true);
});

test("SQLite repositories persist, filter, update and delete records", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "downbound-test-"));
  const db = new Database(dir);
  await db.initialize();
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const downloads = new DownloadsRepo(db);
  const settings = new SettingsRepo(db);
  downloads.save({
    id: "a",
    url: "https://example.test/a",
    filename: "a",
    savePath: dir,
    status: "completed",
    totalSize: 10,
    downloadedSize: 10,
  });
  assert.equal(downloads.get("a").status, "completed");
  assert.equal(downloads.stats().completed, 1);
  assert.equal(downloads.clearCompleted(), 1);
  settings.set("theme", "dark");
  assert.equal(settings.get("theme"), "dark");
  assert.deepEqual(settings.getAll(), { theme: "dark" });
});
test("download manager rejects unsupported protocols before queueing", async () => {
  const manager = new DownloadManager({
    settings: {},
    downloadsRepo: { save() {} },
  });
  await assert.rejects(
    manager.addDownload({ url: "file:///etc/passwd" }),
    /http:.*https:.*ftp:/,
  );
  assert.equal(manager.queue.length, 0);
  await manager.shutdown();
});


test("filename safety neutralizes bidi controls and Windows reserved device names", () => {
  for (const cp of [0x061c,0x200e,0x200f,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069]) {
    assert.equal(sanitizeFilename("report"+String.fromCodePoint(cp)+".txt"), "report_.txt");
  }
  for (const stem of ["COM","LPT"]) for (const digit of ["¹","²","³"]) {
    assert.equal(sanitizeFilename(stem+digit+".txt"), "_"+stem+digit+".txt");
  }
  for (const name of ["CON","PRN","AUX","NUL","COM1","LPT9"]) {
    assert.equal(sanitizeFilename(name+" .txt"), "_"+name+" .txt");
  }
  for (const name of ["résumé final.zip","تقرير.pdf","מסמך.txt","日本語.txt","فارسی\u200cنام.txt","👩‍💻.png","COM10.txt","CONSOLE.txt"]) {
    assert.equal(sanitizeFilename(name), name);
  }
});
