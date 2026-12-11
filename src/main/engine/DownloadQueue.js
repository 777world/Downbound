"use strict";

const { ACTIVE, DETACHED_SEED_LIMIT, isWithinSchedule } = require("./DownloadManagerShared");
const { DEFAULT_QUEUE_ID } = require("../database/download-queues-repo");
const { nextMirror } = require("./mirror-plan");

const methods = {
  allocateQueueOrder() {
    // Restored and reordered entries advance the high-water mark when they
    // enter the manager. No history scan is necessary for each new download.
    return ++this.queueSequence;
  },

  reorder(ids) {
    if (
      !Array.isArray(ids) ||
      ids.length > this.items.size ||
      new Set(ids).size !== ids.length
    )
      throw new Error("Invalid queue order.");
    const candidates = ids.map((id) => this.requireItem(id));
    if (candidates.some((item) => item.status !== "queued"))
      throw new Error("Only queued downloads can be reordered.");
    const selected = new Set(ids);
    const remaining = [...this.items.values()]
      .filter((item) => item.status === "queued" && !selected.has(item.id))
      .sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0));
    const ordered = [...candidates, ...remaining];
    // Avoid spreading an unbounded history into function arguments. Advance
    // before each persist so even a partial failure cannot reuse an order.
    for (const item of this.items.values()) {
      if (Number.isFinite(item.queueOrder))
        this.queueSequence = Math.max(this.queueSequence, item.queueOrder);
    }
    for (const item of ordered) {
      item.queueOrder = this.allocateQueueOrder();
      this.persist(item);
    }
    this.snapshot();
    this.pump();
    return true;
  },

  queueConfigFor(queueId = DEFAULT_QUEUE_ID) {
    return this.queueConfigs?.get(queueId) ||
      this.queueConfigs?.get(DEFAULT_QUEUE_ID) ||
      { id: DEFAULT_QUEUE_ID, settings: {}, paused: false };
  },

  queueSettingsFor(queueId = DEFAULT_QUEUE_ID) {
    const queue = this.queueConfigFor(queueId);
    const merged = { ...this.settings, ...(queue.settings || {}) };
    // The default queue follows the global folder; custom queues may override it.
    if (queue.id === DEFAULT_QUEUE_ID) merged.defaultDownloadPath = this.settings.defaultDownloadPath;
    return merged;
  },

  updateQueueConfigurations(queues) {
    const configurations = new Map(
      (Array.isArray(queues) ? queues : []).map((queue) => [queue.id, queue]),
    );
    if (!configurations.has(DEFAULT_QUEUE_ID))
      configurations.set(DEFAULT_QUEUE_ID, {
        id: DEFAULT_QUEUE_ID,
        settings: {},
        paused: false,
      });
    this.queueConfigs = configurations;
    for (const [id, engine] of this.running) {
      const item = this.items.get(id);
      if (item) engine.limiter?.setLimit(this.limitFor(item));
    }
    this.pump();
  },

  startNext(queueId) {
    const queue = this.queueConfigFor(queueId);
    if (queue.paused) return false;
    let item;
    for (const candidate of this.items.values()) {
      if (candidate.queueId !== queueId || candidate.status !== "queued" ||
          candidate.manualQueueStart === true || this.running.has(candidate.id))
        continue;
      if (!item || ((item.priority || 0) - (candidate.priority || 0) ||
          (candidate.queueOrder || 0) - (item.queueOrder || 0)) < 0)
        item = candidate;
    }
    if (!item) return false;
    item.manualQueueStart = true;
    if (!this.queue.includes(item.id)) this.queue.push(item.id);
    this.persist(item);
    this.snapshot();
    this.pump();
    return true;
  },

  pump() {
    // Do not replace a paused engine with a queued job mid-batch.
    if (this.stopped || this.bulkPauseInProgress) return;
    clearTimeout(this.scheduleTimer);
    this.scheduleTimer = null;
    const limit = Math.max(1, this.settings.maxConcurrentDownloads || 3);
    const occupiedSlots = () => {
      const seeding = [...this.running.keys()].filter((id) => {
        const item = this.items.get(id);
        return item?.status === "processing" && item.stage === "seeding";
      }).length;
      return this.running.size - Math.min(seeding, DETACHED_SEED_LIMIT);
    };
    const queueOccupiedSlots = (queueId) => {
      let occupied = 0;
      for (const id of this.running.keys()) {
        const item = this.items.get(id);
        if (!item || (item.queueId || DEFAULT_QUEUE_ID) !== queueId) continue;
        if (item.status === "processing" && item.stage === "seeding") continue;
        occupied++;
      }
      return occupied;
    };
    // Admission is the only consumer of sorted order. While all slots are
    // occupied, adding or updating queue entries must not sort the backlog.
    if (!this.queue.length || occupiedSlots() >= limit) return;
    this.queue.sort((a, b) => {
      const itemA = this.items.get(a);
      const itemB = this.items.get(b);
      const queuePriorityA = this.queueConfigFor(itemA?.queueId).settings?.priority || 0;
      const queuePriorityB = this.queueConfigFor(itemB?.queueId).settings?.priority || 0;
      return queuePriorityB - queuePriorityA ||
        (itemB?.priority || 0) - (itemA?.priority || 0) ||
        (itemA?.queueOrder || 0) - (itemB?.queueOrder || 0);
    });
    let scheduleBlocked = false;
    while (occupiedSlots() < limit) {
      // Cache each queue's policy only for this selection pass. Engine
      // startup can synchronously change settings/status before the next pass.
      const policies = new Map();
      const now = new Date();
      let selectedIndex = -1;
      for (let index = 0; index < this.queue.length; index++) {
        const item = this.items.get(this.queue[index]);
        if (!item || item.status !== "queued" || this.running.has(item.id))
          continue;
        const queueId = item.queueId || DEFAULT_QUEUE_ID;
        let policy = policies.get(queueId);
        if (!policy) {
          const queue = this.queueConfigFor(queueId);
          const settings = this.queueSettingsFor(queueId);
          const outsideSchedule = !queue.paused && !isWithinSchedule(settings, now);
          const queueLimit = Math.max(
            1,
            settings.maxConcurrentDownloads || this.settings.maxConcurrentDownloads || 3,
          );
          policy = {
            paused: queue.paused,
            outsideSchedule,
            full: !queue.paused && !outsideSchedule && queueOccupiedSlots(queueId) >= queueLimit,
            manual: settings.automaticProgression === false,
          };
          policies.set(queueId, policy);
        }
        if (policy.paused) continue;
        if (policy.outsideSchedule) {
          scheduleBlocked = true;
          continue;
        }
        if (policy.full) continue;
        if (policy.manual && item.manualQueueStart !== true)
          continue;
        selectedIndex = index;
        break;
      }
      if (selectedIndex < 0) break;
      const [id] = this.queue.splice(selectedIndex, 1);
      const item = this.items.get(id);
      delete item.manualQueueStart;
      this.persist(item);
      let engine, task;
      try {
        engine = this.pausedEngines.get(id) || this.createEngine(item);
        this.pausedEngines.delete(id);
        this.running.set(id, engine);
        if (engine.keepTorrentPaused) engine.resume();
        task = engine.start();
      } catch (error) {
        this.running.delete(id);
        this.pausedEngines.delete(id);
        this.failItem(item, error);
        continue;
      }
      Promise.resolve(task)
        .catch((error) => {
          if (engine.failure) return;
          engine.failure = error;
          this.failItem(item, error);
        })
        .finally(() => {
          if (this.running.get(id) !== engine) return;
          this.running.delete(id);
          const settings = this.queueSettingsFor(item.queueId || DEFAULT_QUEUE_ID);
          if (!this.stopped && item.status === "failed" && nextMirror(item, engine.failure)) {
            if (settings.automaticProgression === false) item.manualQueueStart = true;
            this.enqueue(item, true);
            return;
          }
          if (
            !this.stopped &&
            item.status === "failed" &&
            (!item.sessionRequired || item.sessionHeaders) &&
            (!/^sftp:/i.test(item.url) || this.sftpAuths?.has(id)) &&
            engine.failure?.retryable &&
            item.attempt < (settings.retryAttempts || 0)
          ) {
            item.attempt++;
            item.status = "retrying";
            // Grant retry permission now, while this attempt still belongs to
            // its original queue. Moving the item can revoke that permission.
            if (settings.automaticProgression === false)
              item.manualQueueStart = true;
            item.retryAt =
              Date.now() +
              Math.max(
                Number(engine.failure?.retryAfterMs) || 0,
                Math.min(
                  120000,
                  (settings.retryDelaySeconds || 3) *
                    1000 *
                    2 ** (item.attempt - 1),
                ),
              );
            this.persist(item);
            const timer = setTimeout(() => {
              this.retryTimers.delete(id);
              if (item.status === "retrying") {
                this.enqueue(item);
              }
            }, item.retryAt - Date.now());
            this.retryTimers.set(id, timer);
            this.snapshot();
          }
          this.pump();
        });
    }
    if (scheduleBlocked && !this.scheduleTimer) {
      this.scheduleTimer = setTimeout(() => this.pump(), 30000);
      this.scheduleTimer.unref?.();
    }
  },
  requireItem(id) {
    const item = this.items.get(id);
    if (!item) throw new Error("This download no longer exists.");
    return item;
  },

  clearRetry(id) {
    clearTimeout(this.retryTimers.get(id));
    this.retryTimers.delete(id);
  },

  enqueue(item, front = false) {
    this.clearRetry(item.id);
    item.status = "queued";
    item.error = null;
    item.retryAt = null;
    item.speed = 0;
    if (!this.queue.includes(item.id))
      front ? this.queue.unshift(item.id) : this.queue.push(item.id);
    this.persist(item);
    this.snapshot();
    this.pump();
    return true;
  },

  async pause(id) {
    const item = this.requireItem(id);
    if (ACTIVE.has(item.status)) {
      const engine = this.running.get(id);
      if (!engine) return false;
      if ((await engine.pause()) === false) return false;
      // The engine has stopped at this point. Remove its queue slot before
      // returning so an immediate Resume cannot race the start promise's
      // later finally callback and lose the newly queued job.
      if (this.running.get(id) === engine) {
        this.running.delete(id);
        if (engine.keepTorrentPaused) this.pausedEngines.set(id, engine);
        this.pump();
      }
    } else if (["queued", "retrying"].includes(item.status)) {
      delete item.manualQueueStart;
      this.clearRetry(id);
      this.queue = this.queue.filter((value) => value !== id);
      item.status = "paused";
      item.speed = 0;
      item.eta = null;
      this.persist(item);
      this.snapshot();
    } else return false;
    return true;
  },

  resume(id) {
    const item = this.requireItem(id);
    if (item.returnedToBrowser)
      throw new Error("This transfer was returned to your browser.");
    if (/^sftp:/i.test(item.url) && !this.sftpAuths?.has(id))
      throw new Error("Enter SFTP credentials in download details before resuming.");
    if (this.megaNeedsKey?.(item))
      throw new Error("To resume this MEGA download, paste its original MEGA link again in Add download.");
    if (item.sessionRequired && !item.sessionHeaders)
      throw new Error(
        "Session expired. Refresh this download from your browser to resume it.",
      );
    if (
      !["paused", "failed", "cancelled"].includes(item.status) ||
      this.running.has(id)
    )
      return false;
    item.attempt = 0;
    item.pendingBrowserReconciliation = false;
    // An explicit resume consumes any previous queue-owned pause.
    delete item.pausedByQueue;
    if (this.queueSettingsFor(item.queueId || DEFAULT_QUEUE_ID).automaticProgression === false)
      item.manualQueueStart = true;
    return this.enqueue(item, this.pausedEngines.has(id));
  },

  retry(id) {
    return this.resume(id);
  },

  async pauseAll({ ids, kind = "all" } = {}) {
    if (this.bulkPauseInProgress)
      throw new Error("Pause all is already running.");
    const selected = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    const targets = [...this.items.values()].filter(
      (item) =>
        (!selected || selected.has(item.id)) &&
        (kind !== "torrent" || item.kind === "torrent") &&
        (ACTIVE.has(item.status) ||
          ["queued", "retrying"].includes(item.status)),
    );
    let count = 0,
      failed = 0;
    this.bulkPauseInProgress = true;
    try {
      // Disarm the queue and retry timers before awaiting active engines.
      // During the batch pump() cannot start an unintended replacement.
      const ordered = [
        ...targets.filter((item) => !ACTIVE.has(item.status)),
        ...targets.filter((item) => ACTIVE.has(item.status)),
      ];
      for (const item of ordered) {
        try {
          if (await this.pause(item.id)) count++;
          else failed++;
        } catch {
          failed++;
        }
      }
    } finally {
      this.bulkPauseInProgress = false;
      this.pump();
    }
    return { count, total: targets.length, failed };
  },

  resumeAll({ ids, kind = "all" } = {}) {
    if (this.bulkPauseInProgress)
      throw new Error("Cannot resume during Pause all.");
    const selected = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    const targets = [...this.items.values()].filter(
      (item) =>
        item.status === "paused" &&
        (!selected || selected.has(item.id)) &&
        (kind !== "torrent" || item.kind === "torrent"),
    );
    let count = 0,
      failed = 0;
    for (const item of targets) {
      try {
        if (this.resume(item.id)) count++;
        else failed++;
      } catch {
        failed++;
      }
    }
    return { count, total: targets.length, failed };
  },

  async cancel(id) {
    const item = this.requireItem(id);
    if (["completed", "cancelled"].includes(item.status)) return false;
    this.clearRetry(id);
    this.queue = this.queue.filter((value) => value !== id);
    const engine = this.running.get(id) || this.pausedEngines.get(id);
    if (engine) {
      if ((await engine.cancel()) === false) return false;
      this.pausedEngines.delete(id);
    } else {
      item.status = "cancelled";
      delete item.preserveHttpProgress;
      item.speed = 0;
      item.eta = null;
      this.forgetSession(item);
      await this.cleanup(item);
      this.persist(item);
      this.snapshot();
    }
    return true;
  },

  limitFor(item) {
    const queueSpeedLimit =
      this.queueSettingsFor(item.queueId || DEFAULT_QUEUE_ID).speedLimit || Infinity;
    const limit = Math.min(
      item.downloadSpeedLimit || Infinity,
      this.globalSpeedLimit || Infinity,
      queueSpeedLimit,
    );
    return Number.isFinite(limit) ? limit : 0;
  },

  setGlobalSpeedLimit(limit) {
    if (this.globalSpeedLimit === limit) return;
    this.globalSpeedLimit = limit;
    for (const [id, engine] of this.running) {
      const item = this.items.get(id);
      if (item) engine.limiter?.setLimit(this.limitFor(item));
    }
  },

  updateSettings(settings, { applySpeed = true } = {}) {
    this.settings = { ...this.settings, ...settings };
    if (applySpeed) this.setGlobalSpeedLimit(this.settings.speedLimit || 0);
    this.pump();
  },

  async shutdown() {
    this.stopped = true;
    await Promise.all(
      [...this.items.values()]
        .filter((item) => item.privateSession)
        .map((item) => this.remove(item.id)),
    );
    this.flushProgress();
    this.flushPersistence();
    clearTimeout(this.scheduleTimer);
    this.scheduleTimer = null;
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    const engines = new Set([
      ...this.running.values(),
      ...this.pausedEngines.values(),
    ]);
    await Promise.all(
      [...engines].map((engine) =>
        typeof engine.shutdown === "function"
          ? engine.shutdown()
          : engine.pause(),
      ),
    );
    this.pausedEngines.clear();
    for (const item of this.items.values())
      if (["queued", "retrying"].includes(item.status)) {
        // Preserve scheduled queue entries across clean restarts. Retry timers
        // are not durable and remain paused rather than being silently reset.
        if (item.status === "queued" && (this.queueSettingsFor(item.queueId || DEFAULT_QUEUE_ID).scheduleEnabled || this.queueConfigFor(item.queueId || DEFAULT_QUEUE_ID).paused)) {
          this.persist(item);
          continue;
        }
        item.status = "paused";
        item.speed = 0;
        this.persist(item);
      }
    for (const item of this.items.values()) this.burnSession(item);
    this.running.clear();
    // Sealed MEGA keys stay in the vault for restart; memory copies are dropped.
    this.megaKeys?.clear();
    await this.sessionVault?.flush();
    await this.megaKeyVault?.flush();
  }
};

module.exports = methods;
