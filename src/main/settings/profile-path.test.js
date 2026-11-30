const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { profileDatabase, resolveProfilePath } = require("./profile-path");
const Database = require("better-sqlite3");
function makeDatabase(file) {
  const database = new Database(file);
  database.exec("CREATE TABLE downloads (id TEXT); CREATE TABLE settings (key TEXT, value TEXT)");
  database.close();
}

test("rebranding keeps the authenticated profile and its database in place", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downbound-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previous = path.join(root, "previous-product");
  const preferred = path.join(root, "downbound");
  fs.mkdirSync(previous);
  const database = path.join(previous, "history.db");
  makeDatabase(database);
  fs.writeFileSync(path.join(previous, "browser-bridge.json"), JSON.stringify({
    version: 2, nativeToken: "a".repeat(64), recoveryToken: "b".repeat(64), clientTokens: {},
  }));
  assert.equal(resolveProfilePath(root, preferred), previous);
  assert.equal(profileDatabase(previous), database);
  assert.equal(fs.existsSync(preferred), false);
  fs.mkdirSync(preferred);
  fs.writeFileSync(path.join(preferred, "downbound.db"), "SQLite format 3\0");
  assert.equal(resolveProfilePath(root, preferred), preferred);
});

test("profile discovery rejects ambiguous existing databases", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downbound-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  makeDatabase(path.join(root, "one.db"));
  makeDatabase(path.join(root, "two.db"));
  assert.throws(() => profileDatabase(root), /Multiple profile databases/);
});
