const { isSensitiveHeader } = require("../utils/sensitive-headers");
const path = require("node:path");
const COLUMNS = [
  "id",
  "url",
  "filename",
  "savePath",
  "status",
  "totalSize",
  "downloadedSize",
  "speed",
  "mimeType",
  "category",
  "createdAt",
  "updatedAt",
  "error",
  "headers",
  "kind",
  "queueId",
];
function parse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
class DownloadsRepo {
  constructor(database) {
    this.db = database.db;
    const fields = [...COLUMNS, "metadata"];
    const mutableFields = fields.filter(key => !["id","createdAt"].includes(key));
    const upsertSql = `INSERT INTO downloads (${fields.join(",")}) VALUES (${fields.map(key => `@${key}`).join(",")}) ON CONFLICT(id) DO UPDATE SET ${mutableFields.map(key => `${key}=excluded.${key}`).join(",")}`;
    this.upsert = this.db.prepare(upsertSql);
    // Terminal history restoration is idempotent. Compare every persisted
    // mutable field except the clock; actual migrations still write atomically.
    const changedFields = mutableFields.filter(key => key !== "updatedAt");
    this.restoreHistory = this.db.prepare(upsertSql + " WHERE " + changedFields.map(key => `downloads.${key} IS NOT excluded.${key}`).join(" OR "));
    // Prepare hot-path statements once rather than on every progress/sample read.
    this.getOne = this.db.prepare("SELECT * FROM downloads WHERE id=?");
    this.all = this.db.prepare(
      "SELECT * FROM downloads ORDER BY createdAt DESC, rowid DESC",
    );
    // Startup maintenance needs only these fields, not URLs, headers or display metadata.
    this.statusRows = this.db.prepare("SELECT * FROM downloads WHERE status=? ORDER BY createdAt DESC, rowid DESC");
    this.cleanupRows = this.db.prepare("SELECT id, status, kind, savePath, metadata FROM downloads ORDER BY createdAt DESC, rowid DESC");
    this.deleteOne = this.db.prepare("DELETE FROM downloads WHERE id=?");
    // Progress samples already share a flush interval. Commit that interval
    // atomically instead of issuing a separate WAL transaction for each job.
    this.saveProgressBatch = this.db.transaction((items) =>
      items.map((item) => this.save(item, item)),
    );
    this.saveRestoredHistoryBatch = this.db.transaction(items => items.map(item => {
      if (!["completed","cancelled"].includes(item.status) || !item.updatedAt) return this.save(item,item);
      const row = this.normalize(item,item);
      if (!this.restoreHistory.run(row).changes) row.updatedAt = item.updatedAt;
      return this.decode(row);
    }));
  }
  normalize(item, previous) {
    if (previous === undefined) previous = this.get(item.id);
    const data = { ...previous, ...item };
    return {
      id: data.id,
      url: data.url,
      filename: data.filename || "download",
      savePath: data.savePath || "",
      status: data.status || "queued",
      totalSize: Math.max(0, Number(data.totalSize) || 0),
      downloadedSize: Math.max(0, Number(data.downloadedSize) || 0),
      speed: Math.max(0, Number(data.speed) || 0),
      mimeType: data.mimeType || null,
      category: data.category || "Other",
      createdAt:
        previous?.createdAt || data.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      error: data.error || null,
      headers: JSON.stringify(
        Object.fromEntries(
          Object.entries(
            typeof data.headers === "string"
              ? parse(data.headers, {})
              : data.headers || {},
          ).filter(([key]) => !isSensitiveHeader(key)),
        ),
      ),
      kind: data.kind || "file",
      queueId: typeof data.queueId === "string" && data.queueId ? data.queueId : "default",
      metadata: JSON.stringify(
        Object.fromEntries(
          Object.entries(data).filter(
            ([key, value]) =>
              !COLUMNS.includes(key) &&
              key !== "sessionHeaders" &&
              key !== "sftpAuth" &&
              key !== "sftpNeedsAuth" &&
              key !== "playbackUrl" &&
              key !== "playbackAudioUrl" &&
              key !== "playbackMetadata" &&
              key !== "liveVariantUrl" &&
              key !== "liveAudioUrl" &&
              key !== "downloadTagIds" &&
              key !== "metadata" &&
              value !== undefined,
          ),
        ),
      ),
    };
  }
  decode(row) {
    if (!row) return null;
    const item = {
      ...parse(row.metadata, {}),
      ...Object.fromEntries(
        Object.entries(row).filter(([key]) => key !== "metadata"),
      ),
      headers: parse(row.headers, {}),
    };
    // v1 did not persist filePath. Recover its original destination, but OS
    // actions still check the real file's existence before opening/deleting it.
    if (
      item.status === "completed" &&
      !item.filePath &&
      path.isAbsolute(item.savePath) &&
      item.filename === path.basename(item.filename)
    )
      item.filePath = path.join(item.savePath, item.filename);
    return item;
  }
  save(item, previous) {
    const row = this.normalize(item, previous);
    this.upsert.run(row);
    // The normalized row is exactly what was written; avoid a second SELECT on
    // every status update while retaining the existing decode/migration rules.
    return this.decode(row);
  }
  get(id) {
    return this.decode(this.getOne.get(id));
  }
  getAll() {
    return this.all.all().map((row) => this.decode(row));
  }
  *restoreEntries() {
    // Materialize the raw query once: no live SQLite cursor survives an await
    // or a recovery write. Release each raw row as soon as it is decoded.
    const rows = this.all.all();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      rows[i] = null;
      yield this.decode(row);
    }
  }
  getCleanupEntries() {
    return this.cleanupRows.all().map(({id,status,kind,savePath,metadata}) => {
      const extra = parse(metadata, {});
      return {id,status,kind,savePath,resumable:extra?.resumable,errorCode:extra?.errorCode};
    });
  }
  byStatus(status) {
    if (typeof status !== "string") return [];
    return this.statusRows.all(status).map(row => this.decode(row));
  }
  remove(id) {
    return this.deleteOne.run(id).changes > 0;
  }
  clearCompleted() {
    return this.db
      .prepare("DELETE FROM downloads WHERE status='completed'")
      .run().changes;
  }
  stats() {
    return this.db
      .prepare(
        "SELECT COUNT(*) total, SUM(CASE WHEN status IN ('downloading','connecting','processing') THEN 1 ELSE 0 END) active, SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) completed, SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed, SUM(CASE WHEN status='downloading' THEN speed ELSE 0 END) speed FROM downloads",
      )
      .get();
  }
}
module.exports = { DownloadsRepo };
