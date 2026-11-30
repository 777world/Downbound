"use strict";

const { randomUUID } = require("node:crypto");
const path = require("node:path");

const DEFAULT_QUEUE_ID = "default";
const MAX_QUEUES = 100;
const MAX_DOWNLOADS_PER_OPERATION = 2000;
const MAX_NAME_LENGTH = 64;
const DESTINATION_CATEGORIES = new Set([
  "Video",
  "Audio",
  "Images",
  "Documents",
  "Archives",
  "Applications",
  "Torrents",
  "Other",
]);
const QUEUE_SETTINGS_DEFAULTS = Object.freeze({
  priority: 0,
  maxConcurrentDownloads: 3,
  speedLimit: 0,
  scheduleEnabled: false,
  scheduleStartMinute: 0,
  scheduleEndMinute: 360,
  destinationRules: {},
  automaticProgression: true,
});

function normalizeName(value) {
  if (typeof value !== "string") throw new Error("Enter a queue name.");
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || Array.from(name).length > MAX_NAME_LENGTH ||
      /[\u0000-\u001f\u007f-\u009f]/u.test(name))
    throw new Error("Queue names must contain 1 to 64 visible characters.");
  return { name, nameKey: name.normalize("NFKC").toLowerCase() };
}

function validateQueueSettings(value, base = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid queue settings.");
  const settings = { ...base };
  for (const [key, entry] of Object.entries(value)) {
    if (key === "priority") {
      if (!Number.isSafeInteger(entry) || entry < -100 || entry > 100)
        throw new Error("Queue priority must be a whole number from -100 to 100.");
    } else if (key === "maxConcurrentDownloads") {
      if (!Number.isSafeInteger(entry) || entry < 1 || entry > 64)
        throw new Error("Queue concurrency must be a whole number from 1 to 64.");
    } else if (key === "speedLimit") {
      if (!Number.isSafeInteger(entry) || entry < 0 || entry > 1024 ** 4)
        throw new Error("Queue speed limit is out of range.");
    } else if (key === "scheduleEnabled" || key === "automaticProgression" || key === "organizeByType") {
      if (typeof entry !== "boolean")
        throw new Error("Queue settings must be enabled or disabled.");
    } else if (key === "scheduleStartMinute" || key === "scheduleEndMinute") {
      if (!Number.isSafeInteger(entry) || entry < 0 || entry > 1439)
        throw new Error("Queue schedule time is invalid.");
    } else if (key === "defaultDownloadPath") {
      if (typeof entry !== "string" || !path.isAbsolute(entry) || entry.includes("\0"))
        throw new Error("Choose an absolute default download folder.");
    } else if (key === "destinationRules") {
      if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
          Object.keys(entry).length > DESTINATION_CATEGORIES.size)
        throw new Error("Invalid queue destination rules.");
      for (const [category, folder] of Object.entries(entry)) {
        if (!DESTINATION_CATEGORIES.has(category) ||
            typeof folder !== "string" || !path.isAbsolute(folder) ||
            folder.includes("\0"))
          throw new Error("Choose absolute folders for supported categories.");
      }
    } else {
      throw new Error("Unknown queue setting: " + key);
    }
    settings[key] = entry;
  }
  return settings;
}

function normalizeIds(values) {
  if (!Array.isArray(values) || values.length > MAX_DOWNLOADS_PER_OPERATION)
    throw new Error("Invalid download selection.");
  const ids = [...new Set(values)];
  if (ids.some((id) => typeof id !== "string" || !id || id.length > 128))
    throw new Error("Invalid download selection.");
  return ids;
}

function parseSettings(value) {
  try {
    const parsed = JSON.parse(value);
    return validateQueueSettings(parsed);
  } catch {
    return {};
  }
}

class DownloadQueuesRepo {
  constructor(database) {
    this.db = database.db || database;
    this.listStatement = this.db.prepare(
      "SELECT id, name, nameKey, settings, paused, createdAt, updatedAt FROM download_queues",
    );
    this.oneStatement = this.db.prepare(
      "SELECT id, name, nameKey, settings, paused, createdAt, updatedAt FROM download_queues WHERE id=?",
    );
    this.insertStatement = this.db.prepare(
      "INSERT INTO download_queues (id, name, nameKey, settings, paused, createdAt, updatedAt) VALUES (?, ?, ?, ?, 0, ?, ?)",
    );
    this.updateNameStatement = this.db.prepare(
      "UPDATE download_queues SET name=?, nameKey=?, updatedAt=? WHERE id=?",
    );
    this.updateSettingsStatement = this.db.prepare(
      "UPDATE download_queues SET settings=?, updatedAt=? WHERE id=?",
    );
    this.updatePausedStatement = this.db.prepare(
      "UPDATE download_queues SET paused=?, updatedAt=? WHERE id=?",
    );
    this.deleteStatement = this.db.prepare(
      "DELETE FROM download_queues WHERE id=?",
    );
    this.downloadExists = this.db.prepare(
      "SELECT 1 AS found FROM downloads WHERE id=?",
    );
    this.updateDownloadQueue = this.db.prepare(
      "UPDATE downloads SET queueId=? WHERE id=?",
    );
    this.moveQueueDownloads = this.db.prepare(
      "UPDATE downloads SET queueId=? WHERE queueId=?",
    );
  }

  decode(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      settings: parseSettings(row.settings),
      paused: row.paused === 1,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  list() {
    return this.listStatement.all()
      .map((row) => this.decode(row))
      .sort((a, b) => a.id === DEFAULT_QUEUE_ID ? -1 :
        b.id === DEFAULT_QUEUE_ID ? 1 :
        (b.settings.priority || 0) - (a.settings.priority || 0) ||
        a.name.localeCompare(b.name));
  }

  get(id) {
    if (typeof id !== "string" || !id || id.length > 128) return null;
    return this.decode(this.oneStatement.get(id));
  }

  create(value, settings = QUEUE_SETTINGS_DEFAULTS) {
    const { name, nameKey } = normalizeName(value);
    if (this.list().length >= MAX_QUEUES)
      throw new Error("The queue limit has been reached.");
    const normalized = validateQueueSettings(settings, QUEUE_SETTINGS_DEFAULTS);
    const now = new Date().toISOString();
    try {
      this.insertStatement.run(
        randomUUID(), name, nameKey, JSON.stringify(normalized), now, now,
      );
    } catch (error) {
      if (/unique constraint/i.test(error.message))
        throw new Error("A queue with this name already exists.");
      throw error;
    }
    return this.list().find((queue) => queue.name === name);
  }

  rename(id, value) {
    if (typeof id !== "string" || !id || id.length > 128)
      throw new Error("Invalid queue.");
    const { name, nameKey } = normalizeName(value);
    try {
      const result = this.updateNameStatement.run(
        name, nameKey, new Date().toISOString(), id,
      );
      if (!result.changes) throw new Error("This queue no longer exists.");
    } catch (error) {
      if (/unique constraint/i.test(error.message))
        throw new Error("A queue with this name already exists.");
      throw error;
    }
    return this.get(id);
  }

  updateSettings(id, changes) {
    const queue = this.get(id);
    if (!queue) throw new Error("This queue no longer exists.");
    const settings = validateQueueSettings(changes, queue.settings);
    this.updateSettingsStatement.run(
      JSON.stringify(settings), new Date().toISOString(), id,
    );
    return this.get(id);
  }

  setPaused(id, paused) {
    if (typeof paused !== "boolean") throw new Error("Invalid queue state.");
    const result = this.updatePausedStatement.run(
      paused ? 1 : 0, new Date().toISOString(), id,
    );
    if (!result.changes) throw new Error("This queue no longer exists.");
    return this.get(id);
  }

  delete(id) {
    if (id === DEFAULT_QUEUE_ID)
      throw new Error("The default queue cannot be deleted.");
    if (typeof id !== "string" || !id || id.length > 128)
      throw new Error("Invalid queue.");
    return this.db.transaction(() => {
      if (!this.get(id)) return { deleted: false, moved: 0 };
      const moved = this.moveQueueDownloads.run(DEFAULT_QUEUE_ID, id).changes;
      const deleted = this.deleteStatement.run(id).changes > 0;
      return { deleted, moved };
    })();
  }

  moveDownloads(downloadIds, queueId) {
    const ids = normalizeIds(downloadIds);
    if (!this.get(queueId)) throw new Error("This queue no longer exists.");
    for (const id of ids)
      if (!this.downloadExists.get(id))
        throw new Error("One or more downloads no longer exist.");
    if (!ids.length) return 0;
    return this.db.transaction(() => {
      let moved = 0;
      for (const id of ids)
        moved += this.updateDownloadQueue.run(queueId, id).changes;
      return moved;
    })();
  }
}

module.exports = {
  DEFAULT_QUEUE_ID,
  QUEUE_SETTINGS_DEFAULTS,
  DownloadQueuesRepo,
  normalizeName,
  validateQueueSettings,
};