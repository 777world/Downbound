"use strict";

const { ACTIVE } = require("./DownloadManagerShared");
const { DEFAULT_QUEUE_ID, QUEUE_SETTINGS_DEFAULTS } = require("../database/download-queues-repo");

class DownloadQueuesService {
  constructor({ manager, repository }) {
    this.manager = manager;
    this.repository = repository;
    this.transitioning = new Set();
    this.manager.updateQueueConfigurations?.(repository.list());
  }

  assertQueueIdle(id) {
    if (this.transitioning.has(id))
      throw new Error("Another queue operation is in progress. Try again when it finishes.");
  }

  list() {
    return this.repository.list();
  }

  create(name) {
    const global = this.manager.settings;
    const queue = this.repository.create(name, {
      ...QUEUE_SETTINGS_DEFAULTS,
      defaultDownloadPath: global.defaultDownloadPath,
      destinationRules: { ...(global.destinationRules || {}) },
      organizeByType: global.organizeByType === true,
    });
    this.manager.updateQueueConfigurations?.(this.repository.list());
    return queue;
  }

  rename(id, name) {
    return this.repository.rename(id, name);
  }

  updateSettings(id, changes) {
    const queue = this.repository.updateSettings(id, changes);
    const destinationChanged = [
      "defaultDownloadPath",
      "organizeByType",
      "destinationRules",
    ].some((key) => Object.hasOwn(changes || {}, key));
    if (destinationChanged) {
      const settings = { ...this.manager.settings, ...(queue.settings || {}) };
      if (id === DEFAULT_QUEUE_ID) settings.defaultDownloadPath = this.manager.settings.defaultDownloadPath;
      for (const item of this.manager.items.values()) {
        if (item.queueId !== id || !this.refreshDestination(item, settings)) continue;
        this.manager.persist?.(item);
      }
    }
    this.manager.updateQueueConfigurations?.(this.repository.list());
    if (destinationChanged) this.manager.snapshot();
    return queue;
  }

  refreshDestination(item, settings) {
    if (
      item.privateSession || item.destinationExplicit || item.targetReserved ||
      ACTIVE.has(item.status) || ["completed", "cancelled"].includes(item.status)
    ) return false;
    item.destinationPolicy = { queueManaged: true };
    const preview = this.manager.previewDestination?.(
      { kind: item.kind || "file", media: item.media, filename: item.filename, url: item.url },
      settings,
    );
    if (preview?.folder) item.savePath = preview.folder;
    return true;
  }

  moveDownloads(downloadIds, queueId) {
    if (!Array.isArray(downloadIds))
      throw new Error("Invalid download selection.");
    const items = [...new Set(downloadIds)].map((id) => this.manager.requireItem(id));
    if (items.some((item) => item.privateSession))
      throw new Error("Private-window downloads cannot be assigned to named queues.");
    if (items.some((item) => ACTIVE.has(item.status)))
      throw new Error("Pause active downloads before moving them to another queue.");
    this.assertQueueIdle(queueId);
    for (const item of items) this.assertQueueIdle(item.queueId || DEFAULT_QUEUE_ID);
    const moved = this.repository.moveDownloads(items.map((item) => item.id), queueId);
    for (const item of items) {
      // A pause belongs to the queue that initiated it, not its destination.
      if (item.queueId !== queueId) {
        delete item.pausedByQueue;
        delete item.manualQueueStart;
      }
      item.queueId = queueId;
      const queueSettings = this.manager.queueSettingsFor?.(queueId) || this.manager.settings;
      this.refreshDestination(item, queueSettings);
      this.manager.persist?.(item);
    }
    this.manager.snapshot();
    this.manager.pump?.();
    return moved;
  }

  delete(id) {
    this.assertQueueIdle(id);
    this.assertQueueIdle(DEFAULT_QUEUE_ID);
    const result = this.repository.delete(id);
    if (!result.deleted) return result;
    for (const item of this.manager.items.values()) {
      if (item.queueId !== id) continue;
      delete item.pausedByQueue;
      delete item.manualQueueStart;
      item.queueId = DEFAULT_QUEUE_ID;
      const queueSettings = this.manager.queueSettingsFor?.(DEFAULT_QUEUE_ID) || this.manager.settings;
      this.refreshDestination(item, queueSettings);
      this.manager.persist?.(item);
    }
    this.manager.updateQueueConfigurations?.(this.repository.list());
    this.manager.snapshot();
    return result;
  }

  async pause(id) {
    this.assertQueueIdle(id);
    this.transitioning.add(id);
    try {
      return await this.pauseQueue(id);
    } finally {
      this.transitioning.delete(id);
    }
  }

  async pauseQueue(id) {
    this.repository.setPaused(id, true);
    this.manager.updateQueueConfigurations?.(this.repository.list());
    let paused = 0;
    let failed = 0;
    const active = [...this.manager.items.values()].filter(
      (item) => item.queueId === id && ACTIVE.has(item.status),
    );
    for (const item of active) {
      item.pausedByQueue = true;
      try {
        if (await this.manager.pause(item.id)) paused++;
        else {
          delete item.pausedByQueue;
          failed++;
        }
      } catch {
        delete item.pausedByQueue;
        failed++;
      }
    }
    this.manager.snapshot();
    return { paused, total: active.length, failed };
  }

  async resume(id) {
    this.assertQueueIdle(id);
    this.repository.setPaused(id, false);
    this.manager.updateQueueConfigurations?.(this.repository.list());
    let resumed = 0;
    let failed = 0;
    const paused = [...this.manager.items.values()].filter(
      (item) => item.queueId === id && item.status === "paused" && item.pausedByQueue,
    );
    for (const item of paused) {
      delete item.pausedByQueue;
      try {
        if (this.manager.resume(item.id)) resumed++;
        else {
          item.pausedByQueue = true;
          failed++;
        }
      } catch {
        item.pausedByQueue = true;
        failed++;
      }
    }
    this.manager.snapshot();
    return { resumed, total: paused.length, failed };
  }

  startNext(id) {
    this.assertQueueIdle(id);
    const queue = this.repository.get(id);
    if (!queue) throw new Error("This queue no longer exists.");
    if (queue.paused) throw new Error("Resume this queue before starting a download.");
    return this.manager.startNext(id);
  }
}

module.exports = { DownloadQueuesService };