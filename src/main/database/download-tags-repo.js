"use strict";

const { randomUUID } = require("node:crypto");

const FORMAT = "downbound-download-tags";
const VERSION = 1;
const MAX_TAGS = 1000;
const MAX_DOWNLOADS_PER_OPERATION = 2000;
const MAX_TAGS_PER_DOWNLOAD = 100;
const MAX_IMPORTED_ASSIGNMENTS = 100000;

function normalizeName(value) {
  if (typeof value !== "string") throw new Error("Enter a tag name.");
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || Array.from(name).length > 64 || /[\u0000-\u001f\u007f-\u009f]/u.test(name))
    throw new Error("Tag names must contain 1 to 64 visible characters.");
  return { name, nameKey: name.normalize("NFKC").toLowerCase() };
}

function normalizeIds(values, label, maximum) {
  if (!Array.isArray(values) || values.length > maximum)
    throw new Error(`Invalid ${label}.`);
  const ids = [...new Set(values)];
  if (ids.some((id) => typeof id !== "string" || !id || id.length > 128))
    throw new Error(`Invalid ${label}.`);
  return ids;
}

class DownloadTagsRepo {
  constructor(database) {
    this.db = database.db || database;
    this.listStatement = this.db.prepare(
      "SELECT id, name, createdAt, updatedAt FROM download_tags ORDER BY name COLLATE NOCASE, name",
    );
    this.nameStatement = this.db.prepare(
      "SELECT id, name, nameKey, createdAt, updatedAt FROM download_tags WHERE nameKey=?",
    );
    this.downloadExists = this.db.prepare(
      "SELECT 1 AS found FROM downloads WHERE id=?",
    );
    this.tagExists = this.db.prepare(
      "SELECT 1 AS found FROM download_tags WHERE id=?",
    );
    this.insertTag = this.db.prepare(
      "INSERT INTO download_tags (id, name, nameKey, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)",
    );
    this.insertAssignment = this.db.prepare(
      "INSERT OR IGNORE INTO download_tag_assignments (downloadId, tagId, assignedAt) VALUES (?, ?, ?)",
    );
    this.deleteAssignment = this.db.prepare(
      "DELETE FROM download_tag_assignments WHERE downloadId=? AND tagId=?",
    );
  }

  list() {
    return this.listStatement.all();
  }

  create(value) {
    const { name, nameKey } = normalizeName(value);
    if (this.list().length >= MAX_TAGS) throw new Error("The tag limit has been reached.");
    const now = new Date().toISOString();
    const id = randomUUID();
    try {
      this.insertTag.run(id, name, nameKey, now, now);
    } catch (error) {
      if (/unique constraint/i.test(error.message))
        throw new Error("A tag with this name already exists.");
      throw error;
    }
    return { id, name, createdAt: now, updatedAt: now };
  }

  rename(id, value) {
    if (typeof id !== "string" || !id || id.length > 128) throw new Error("Invalid tag.");
    const { name, nameKey } = normalizeName(value);
    try {
      const result = this.db.prepare(
        "UPDATE download_tags SET name=?, nameKey=?, updatedAt=? WHERE id=?",
      ).run(name, nameKey, new Date().toISOString(), id);
      if (!result.changes) throw new Error("This tag no longer exists.");
    } catch (error) {
      if (/unique constraint/i.test(error.message))
        throw new Error("A tag with this name already exists.");
      throw error;
    }
    return this.listStatement.all().find((tag) => tag.id === id);
  }

  delete(id) {
    if (typeof id !== "string" || !id || id.length > 128) throw new Error("Invalid tag.");
    return this.db.prepare("DELETE FROM download_tags WHERE id=?").run(id).changes > 0;
  }

  getAllAssignments() {
    const assignments = new Map();
    for (const { downloadId, tagId } of this.db.prepare(
      "SELECT downloadId, tagId FROM download_tag_assignments ORDER BY downloadId, tagId",
    ).all()) {
      const list = assignments.get(downloadId) || [];
      list.push(tagId);
      assignments.set(downloadId, list);
    }
    return assignments;
  }

  getAssignmentsForDownloads(downloadIds) {
    const downloads = normalizeIds(
      downloadIds,
      "download selection",
      MAX_DOWNLOADS_PER_OPERATION,
    );
    const assignments = new Map();
    const batchSize = 500;
    for (let start = 0; start < downloads.length; start += batchSize) {
      const batch = downloads.slice(start, start + batchSize);
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db.prepare(
        "SELECT downloadId, tagId FROM download_tag_assignments WHERE downloadId IN (" +
          placeholders +
          ") ORDER BY downloadId, tagId",
      ).all(...batch);
      for (const { downloadId, tagId } of rows) {
        const list = assignments.get(downloadId) || [];
        list.push(tagId);
        assignments.set(downloadId, list);
      }
    }
    return assignments;
  }

  getForDownload(downloadId) {
    return this.db.prepare(
      "SELECT t.id, t.name, t.createdAt, t.updatedAt FROM download_tags t JOIN download_tag_assignments a ON a.tagId=t.id WHERE a.downloadId=? ORDER BY t.name COLLATE NOCASE, t.name",
    ).all(downloadId);
  }

  validateAssignment(downloadIds, tagIds) {
    const downloads = normalizeIds(downloadIds, "download selection", MAX_DOWNLOADS_PER_OPERATION);
    const tags = normalizeIds(tagIds, "tag selection", MAX_TAGS_PER_DOWNLOAD);
    for (const id of downloads)
      if (!this.downloadExists.get(id)) throw new Error("One or more downloads no longer exist.");
    for (const id of tags)
      if (!this.tagExists.get(id)) throw new Error("One or more tags no longer exist.");
    return { downloads, tags };
  }

  assign(downloadIds, tagIds) {
    const { downloads, tags } = this.validateAssignment(downloadIds, tagIds);
    if (!downloads.length || !tags.length) return 0;
    const assignedAt = new Date().toISOString();
    return this.db.transaction(() => {
      let added = 0;
      for (const downloadId of downloads)
        for (const tagId of tags)
          added += this.insertAssignment.run(downloadId, tagId, assignedAt).changes;
      return added;
    })();
  }

  unassign(downloadIds, tagIds) {
    const { downloads, tags } = this.validateAssignment(downloadIds, tagIds);
    if (!downloads.length || !tags.length) return 0;
    return this.db.transaction(() => {
      let removed = 0;
      for (const downloadId of downloads)
        for (const tagId of tags)
          removed += this.deleteAssignment.run(downloadId, tagId).changes;
      return removed;
    })();
  }

  exportData() {
    return {
      format: FORMAT,
      version: VERSION,
      exportedAt: new Date().toISOString(),
      tags: this.list(),
      assignments: this.db.prepare(
        "SELECT downloadId, tagId FROM download_tag_assignments ORDER BY downloadId, tagId",
      ).all(),
    };
  }

  importData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data) || data.format !== FORMAT || data.version !== VERSION)
      throw new Error("This file is not a supported Downbound download-tags export.");
    if (!Array.isArray(data.tags) || data.tags.length > MAX_TAGS || !Array.isArray(data.assignments) || data.assignments.length > MAX_IMPORTED_ASSIGNMENTS)
      throw new Error("The download-tags export exceeds supported limits.");

    const sourceToTarget = new Map();
    const sourceIds = new Set();
    for (const entry of data.tags) {
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id || entry.id.length > 128 || sourceIds.has(entry.id))
        throw new Error("The download-tags export contains an invalid tag.");
      sourceIds.add(entry.id);
      const { name, nameKey } = normalizeName(entry.name);
      sourceToTarget.set(entry.id, { name, nameKey });
    }

    const normalizedAssignments = [];
    for (const assignment of data.assignments) {
      if (!assignment || typeof assignment !== "object" || typeof assignment.downloadId !== "string" || !assignment.downloadId || assignment.downloadId.length > 128 || typeof assignment.tagId !== "string" || !sourceToTarget.has(assignment.tagId))
        throw new Error("The download-tags export contains an invalid assignment.");
      normalizedAssignments.push(assignment);
    }

    return this.db.transaction(() => {
      let tagsCreated = 0;
      const targetIds = new Map();
      for (const [sourceId, tag] of sourceToTarget) {
        let target = this.nameStatement.get(tag.nameKey);
        if (!target) {
          const created = this.create(tag.name);
          target = { id: created.id };
          tagsCreated++;
        }
        targetIds.set(sourceId, target.id);
      }
      let assignmentsAdded = 0;
      let missingDownloads = 0;
      const assignedAt = new Date().toISOString();
      for (const assignment of normalizedAssignments) {
        if (!this.downloadExists.get(assignment.downloadId)) {
          missingDownloads++;
          continue;
        }
        assignmentsAdded += this.insertAssignment.run(
          assignment.downloadId,
          targetIds.get(assignment.tagId),
          assignedAt,
        ).changes;
      }
      return { tagsCreated, assignmentsAdded, missingDownloads };
    })();
  }
}

module.exports = { DownloadTagsRepo, normalizeName };