const DatabaseSync = require("better-sqlite3");
const fs = require("node:fs");
const path = require("node:path");

class Database {
  constructor(userDataPath) {
    this.file = require("../settings/profile-path").profileDatabase(userDataPath);
  }
  async initialize() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec([
      "CREATE TABLE IF NOT EXISTS downloads (",
      "  id TEXT PRIMARY KEY, url TEXT NOT NULL, filename TEXT NOT NULL,",
      "  savePath TEXT NOT NULL, status TEXT NOT NULL, totalSize INTEGER DEFAULT 0,",
      "  downloadedSize INTEGER DEFAULT 0, speed REAL DEFAULT 0, mimeType TEXT,",
      "  category TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,",
      "  error TEXT, headers TEXT, kind TEXT DEFAULT 'file', metadata TEXT NOT NULL DEFAULT '{}'",
      ");",
      "CREATE INDEX IF NOT EXISTS idx_download_status ON downloads(status);",
      "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    ].join("\n"));
    if (
      !this.db
        .pragma("table_info(downloads)")
        .some((column) => column.name === "metadata")
    ) {
      this.db.exec(
        "ALTER TABLE downloads ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'",
      );
    }
    this.db.exec([
      "CREATE TABLE IF NOT EXISTS download_queues (",
      "  id TEXT PRIMARY KEY,",
      "  name TEXT NOT NULL,",
      "  nameKey TEXT NOT NULL UNIQUE,",
      "  settings TEXT NOT NULL DEFAULT '{}',",
      "  paused INTEGER NOT NULL DEFAULT 0,",
      "  createdAt TEXT NOT NULL,",
      "  updatedAt TEXT NOT NULL",
      ");",
    ].join("\n"));
    const queueNow = new Date().toISOString();
    this.db.prepare(
      "INSERT OR IGNORE INTO download_queues (id, name, nameKey, settings, paused, createdAt, updatedAt) VALUES (?, ?, ?, ?, 0, ?, ?)",
    ).run("default", "Default", "default", "{}", queueNow, queueNow);
    this.db.exec([
      "CREATE TABLE IF NOT EXISTS download_tags (",
      "  id TEXT PRIMARY KEY,",
      "  name TEXT NOT NULL,",
      "  nameKey TEXT NOT NULL UNIQUE,",
      "  createdAt TEXT NOT NULL,",
      "  updatedAt TEXT NOT NULL",
      ");",
      "CREATE TABLE IF NOT EXISTS download_tag_assignments (",
      "  downloadId TEXT NOT NULL,",
      "  tagId TEXT NOT NULL,",
      "  assignedAt TEXT NOT NULL,",
      "  PRIMARY KEY (downloadId, tagId),",
      "  FOREIGN KEY (downloadId) REFERENCES downloads(id) ON DELETE CASCADE,",
      "  FOREIGN KEY (tagId) REFERENCES download_tags(id) ON DELETE CASCADE",
      ");",
      "CREATE INDEX IF NOT EXISTS idx_download_tag_assignments_tag ON download_tag_assignments(tagId, downloadId);",
    ].join("\n"));
    if (
      !this.db
        .pragma("table_info(downloads)")
        .some((column) => column.name === "queueId")
    ) {
      this.db.exec(
        "ALTER TABLE downloads ADD COLUMN queueId TEXT NOT NULL DEFAULT 'default'",
      );
    }
    this.db.exec(
      "UPDATE downloads SET queueId = 'default' WHERE queueId IS NULL OR queueId = ''",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_download_queue ON downloads(queueId)",
    );
    this.db.pragma("user_version = 4");
  }
  releaseIdleCache() {
    if (!this.db?.open || this.db.inTransaction) return false;
    // SQLite releases reclaimable page-cache allocations without closing the
    // connection, changing durability settings or touching persistent records.
    this.db.pragma("shrink_memory");
    return true;
  }
  close() {
    if (this.db?.open) {
      this.db.pragma("wal_checkpoint(TRUNCATE)");
      this.db.close();
    }
  }
}
module.exports = { Database };