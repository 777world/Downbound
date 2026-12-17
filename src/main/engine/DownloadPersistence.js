"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isSensitiveHeader } = require("../utils/sensitive-headers");
const { ACTIVE, persistentHeaders } = require("./DownloadManagerShared");
const { DEFAULT_QUEUE_ID } = require("../database/download-queues-repo");
const { sanitizeFilename, categoryFor } = require("./utils");
const { isMegaHost, isMegaShare, splitMegaKey } = require("./mega-links");

const methods = {
  publicItem(item) {
    const { sessionHeaders, sftpAuth, browserPayloadPath, playbackUrl, playbackAudioUrl, playbackMetadata, liveVariantUrl, liveAudioUrl, preserveHttpProgress, ...safe } = item;
    if (/^sftp:/i.test(item.url)) safe.sftpNeedsAuth = !this.sftpAuths?.has(item.id);
    safe.headers = persistentHeaders(safe.headers);
    // A legacy keyed MEGA link awaiting protection is never shown with its key.
    if (isMegaHost(item.url)) {
      const megaShare = splitMegaKey(item.url);
      if (megaShare) safe.url = megaShare.publicUrl;
      if (isMegaShare(item.url) && this.megaNeedsKey) safe.megaNeedsKey = this.megaNeedsKey(item);
    }
    if(item.networkPolicy==="debrid-private"){safe.url="https://real-debrid.com/";delete safe.debridExpectedSize;delete safe.sourcePage;delete safe.browserPage;}
    return safe;
  },

  persist(item) {
    if (this.repo && !item.privateSession)
      Object.assign(item, this.repo.save(item, item));
    this.progressDirty.delete(item.id);
  },

  queueProgress(id, progress) {
    this.pendingProgress.set(id, progress);
    this.progressDirty.add(id);
    if (!this.progressTimer) {
      this.progressTimer = setTimeout(() => this.flushProgress(), 250);
      this.progressTimer.unref?.();
    }
    this.schedulePersistence();
  },

  schedulePersistence() {
    if (this.persistenceTimer) return;
    this.persistenceTimer = setTimeout(() => {
      try {
        this.flushPersistence();
      } catch {
        // Retain dirty entries after rollback and retry at the normal cadence.
        // Do not log raw database errors, which can contain private data.
        this.emit("persistence-error");
        if (!this.stopped && this.progressDirty.size) this.schedulePersistence();
      }
    }, 2000);
    this.persistenceTimer.unref?.();
  },

  flushProgress() {
    clearTimeout(this.progressTimer);
    this.progressTimer = null;
    const pending = [...this.pendingProgress];
    this.pendingProgress.clear();
    const batch = [];
    for (const [id, progress] of pending) {
      if (!this.items.has(id)) continue;
      this.onProgress(id, progress);
      const update = { id, ...progress };
      this.emit("progress", update);
      batch.push(update);
    }
    if (batch.length) this.emit("progress-batch", batch);
  },

  flushPersistence() {
    clearTimeout(this.persistenceTimer);
    this.persistenceTimer = null;
    if (typeof this.repo?.saveProgressBatch !== "function") {
      for (const id of this.progressDirty) {
        const item = this.items.get(id);
        if (item) this.persist(item);
      }
      this.progressDirty.clear();
      return;
    }
    const ids = [...this.progressDirty];
    const items = [];
    for (const id of ids) {
      const item = this.items.get(id);
      if (item && !item.privateSession) items.push(item);
    }
    // Never acknowledge a dirty entry or modify the in-memory item until
    // SQLite has committed the whole batch. Terminal saves remain immediate.
    if (items.length) {
      const saved = this.repo.saveProgressBatch(items);
      for (let i = 0; i < items.length; i++) Object.assign(items[i], saved[i]);
    }
    for (const id of ids) this.progressDirty.delete(id);
  },

  discardProgress(id) {
    this.pendingProgress.delete(id);
    this.progressDirty.delete(id);
    if (!this.pendingProgress.size) {
      clearTimeout(this.progressTimer);
      this.progressTimer = null;
    }
    if (!this.progressDirty.size) {
      clearTimeout(this.persistenceTimer);
      this.persistenceTimer = null;
    }
  },

  createTargetReservation(item, settings) {
    // Preserve routing for this engine attempt, including late filename discovery.
    const routing = {
      defaultDownloadPath: settings.defaultDownloadPath,
      organizeByType: settings.organizeByType,
      destinationRules: { ...settings.destinationRules },
    };
    return (info) => this.reserve(item, info, routing);
  },

  reserve(item, info, routing) {
    const next = this.reservationQueue.then(() =>
      this.reserveTarget(item, info, routing),
    );
    this.reservationQueue = next.catch(() => {});
    return next;
  },

  async reserveTarget(item, info, routing) {
    if (!item.targetReserved) {
      let filename = sanitizeFilename(info.filename);
      const category = categoryFor(filename);
      if (item.destinationPolicy && !item.destinationExplicit) {
        const queueSettings = routing || this.queueSettingsFor(
          item.queueId || DEFAULT_QUEUE_ID,
        );
        item.savePath = this.previewDestination(
          { filename, kind: item.kind || "file", media: item.media },
          queueSettings,
        ).folder;
      } else if (
        item.kind !== "file" &&
        (routing || this.settings).organizeByType &&
        !item.destinationExplicit
      ) {
        item.savePath = path.join(item.savePath, category);
      }
      await fs.mkdir(item.savePath, { recursive: true });
      await fs.access(item.savePath, fs.constants.W_OK);
      const extension = path.extname(filename);
      const basename = path.basename(filename, extension);
      let counter = 0;
      while (true) {
        const occupied = [...this.items.values()].some(
          (other) =>
            other.id !== item.id &&
            other.targetReserved &&
            other.savePath === item.savePath &&
            other.filename === filename,
        );
        const exists = await fs.access(path.join(item.savePath, filename)).then(
          () => true,
          () => false,
        );
        if (!occupied && !exists) break;
        filename = `${basename} (${++counter})${extension}`;
      }
      item.filename = filename;
      item.filenameExplicit = true;
      item.targetReserved = true;
      item.destinationPolicy = undefined;
      item.category = category;
      this.persist(item);
    }
    return { filename: item.filename, savePath: item.savePath };
  },

  workPath(item) {
    return this.tempPath ? path.join(this.tempPath, item.id) : null;
  },

  async cleanup(item) {
    // Work files live outside the destination now. The destination scan keeps
    // older interrupted transfers (from builds that used hidden in-place
    // partials) removable without exposing them to the user.
    const names = await fs.readdir(item.savePath).catch(() => []);
    const prefix = `.downbound-${item.id}`;
    await Promise.all(
      names
        .filter(
          (name) =>
            name.startsWith(`${prefix}.`) ||
            name.startsWith(`.downbound-media-${item.id}`),
        )
        .map((name) => fs.rm(path.join(item.savePath, name), { force: true })),
    );
    if (this.tempPath)
      await fs
        .rm(path.join(this.tempPath, item.id), {
          recursive: true,
          force: true,
        })
        .catch(() => {});
  },

  async clearHistory({ scope = "all", ids = [], stopUnfinished = false } = {}) {
    const selected = new Set(ids.map(String));
    const historical = (item) =>
      ["completed", "failed", "cancelled"].includes(item.status);
    const targets = [...this.items.values()].filter((item) => {
      if (scope === "selected")
        return selected.has(item.id) && (historical(item) || stopUnfinished);
      if (scope === "completed") return item.status === "completed";
      if (scope === "failed") return item.status === "failed";
      // "Clear all history" never cancels work that is still in progress or
      // paused; those entries remain until the user acts on them explicitly.
      return historical(item);
    });
    for (const item of targets) {
      if (["queued", "retrying"].includes(item.status)) {
        this.clearRetry(item.id);
        this.queue = this.queue.filter((value) => value !== item.id);
      }
      if (["completed", "cancelled", "failed"].includes(item.status))
        await this.cleanup(item);
      else await this.remove(item.id);
      this.forgetSession(item);
      this.forgetMegaKey?.(item);
      this.discardProgress(item.id);
      this.items.delete(item.id);
      this.repo?.remove(item.id);
    }
    this.snapshot();
    return targets.length;
  },

  async remove(id, deleteFile = false) {
    const item = this.requireItem(id);
    if (!["completed", "cancelled"].includes(item.status)) {
      const stopped = await this.cancel(id);
      if (!stopped && !["completed", "cancelled"].includes(item.status))
        throw new Error(
          "Wait for the transfer to finish saving before removing it.",
        );
    }
    await this.cleanup(item);
    this.forgetSession(item);
    this.forgetMegaKey?.(item);
    if (deleteFile && item.filePath && item.kind !== "torrent")
      await fs.rm(item.filePath, { force: true });
    this.discardProgress(id);
    this.items.delete(id);
    this.repo?.remove(id);
    this.snapshot();
    return true;
  },

  async clearCompleted() {
    const ids = [...this.items.values()]
      .filter((item) => item.status === "completed")
      .map((item) => item.id);
    for (const id of ids) {
      this.discardProgress(id);
      this.items.delete(id);
      this.repo?.remove(id);
    }
    this.snapshot();
    return ids.length;
  },

  async restoreDownloads() {
    const tagAssignments = this.downloadTagsRepo?.getAllAssignments() || new Map();
    // Only batch finished history. Active/recoverable jobs, including vault
    // migrations, keep their original immediate persistence boundaries.
    const history = [];
    const flushHistory = () => {
      if (!history.length) return;
      const items = history.splice(0).filter(item => this.items.get(item.id) === item && !item.privateSession);
      if (!items.length) return;
      const saved = typeof this.repo.saveRestoredHistoryBatch === "function"
        ? this.repo.saveRestoredHistoryBatch(items) : this.repo.saveProgressBatch(items);
      for (let i = 0; i < items.length; i++) Object.assign(items[i], saved[i]);
    };
    const restored = this.repo?.restoreEntries?.() ?? this.repo?.getAll() ?? [];
    for (const saved of restored) {
      const hadPersistedSession = Object.keys(saved.headers || {}).some((key) =>
        isSensitiveHeader(key),
      );
      const item = {
        ...saved,
        downloadTagIds: tagAssignments.get(saved.id) || [],
        headers: persistentHeaders(saved.headers),
        sessionRequired: !!saved.sessionRequired || hadPersistedSession,
        speed: 0,
        eta: null,
      };
      if (
        item.playbackRequired && !item.playbackUrl &&
        !["completed", "cancelled"].includes(item.status)
      ) {
        item.status = "failed";
        item.error = "The captured browser playback expired while Downbound was closed. Play the video again and retry from the overlay.";
        item.errorCode = "PLAYBACK_EXPIRED";
      }
      if (
        item.kind === "torrent" &&
        item.stage === "seeding" &&
        item.filePath
      ) {
        const output = await fs.lstat(item.filePath).catch(() => null);
        if (output?.isFile() || output?.isDirectory()) {
          item.status = "completed";
          item.completedAt ||= new Date().toISOString();
        } else {
          item.filePath = null;
        }
        item.stage = null;
        item.stageProgress = null;
        item.seedRemaining = null;
        item.uploadSpeed = 0;
      }
      if (
        this.sessionVault &&
        item.browserSource &&
        item.sessionRequired &&
        !["completed", "cancelled"].includes(item.status)
      ) {
        const headers = await this.sessionVault
          .restore(item.id, item.url)
          .catch(() => null);
        if (headers && Object.keys(headers).length) {
          item.sessionHeaders = headers;
          this.rememberedSessions.add(item.id);
        }
      }
      const queueConfig = this.queueConfigFor(item.queueId || DEFAULT_QUEUE_ID);
      const queueSettings = this.queueSettingsFor(item.queueId || DEFAULT_QUEUE_ID);
      if (item.destinationPolicy && !item.destinationExplicit && !item.targetReserved) {
        const preview = this.previewDestination(
          { kind: item.kind || "file", media: item.media, filename: item.filename, url: item.url },
          queueSettings,
        );
        if (preview?.folder) item.savePath = preview.folder;
      }
      // Retry timers do not survive process restarts; neither should their permit.
      if (item.status === "retrying") delete item.manualQueueStart;
      const scheduledQueue =
        queueSettings.scheduleEnabled && item.status === "queued";
      const heldByPausedQueue = queueConfig.paused && item.status === "queued";
      if (
        ACTIVE.has(item.status) ||
        (!scheduledQueue && !heldByPausedQueue &&
          ["queued", "pending", "retrying"].includes(item.status))
      )
        item.status = "paused";
      if (
        item.sessionRequired &&
        !item.sessionHeaders &&
        !item.playbackRequired &&
        !["completed", "failed", "cancelled"].includes(item.status)
      ) {
        item.status = "paused";
        item.error =
          "Session expired. Refresh this download from your browser to resume it.";
      }
      if (
        item.retainsBrowserCopy &&
        !["completed", "cancelled", "failed"].includes(item.status)
      ) {
        item.status = "paused";
        item.pendingBrowserReconciliation = true;
      }
      if (/^sftp:/i.test(item.url) && !["completed", "cancelled"].includes(item.status)) {
        item.status = "paused";
        item.error = "Enter SFTP credentials in download details before resuming.";
        delete item.manualQueueStart;
      }
      await this.restoreMegaKey?.(item);
      this.items.set(item.id, item);
      // Seed the order allocator from every persisted entry, including
      // completed history. Deleting an entry never lowers the high-water mark.
      if (Number.isFinite(item.queueOrder))
        this.queueSequence = Math.max(this.queueSequence || 0, item.queueOrder);
      if (typeof this.repo?.saveProgressBatch === "function" &&
          ["completed", "cancelled"].includes(item.status) && !item.privateSession) {
        history.push(item);
        if (history.length >= 128) flushHistory();
      } else this.persist(item);
      if (
        !/^sftp:/i.test(item.url) &&
        !this.megaNeedsKey?.(item) &&
        !item.awaitingBrowserConfirmation &&
        !item.pendingBrowserReconciliation &&
        !item.returnedToBrowser &&
        (!item.sessionRequired || item.sessionHeaders) &&
        (scheduledQueue || heldByPausedQueue ||
          (this.settings.resumeOnStartup && item.status === "paused"))
      )
        this.queue.push(item.id);
    }
    flushHistory();
    if (this.settings.resumeOnStartup) {
      for (const id of this.queue) {
        const item = this.items.get(id);
        if (!item) continue;
        item.status = "queued";
        this.persist(item);
      }
    }
    this.pump();
  },

  getTrayDownloads() {
    // The tray only displays active transfers. Avoid cloning and sorting
    // completed history once per second while a download is running.
    const active = [];
    for (const item of this.items.values()) {
      if (["connecting", "downloading", "processing"].includes(item.status))
        active.push(item);
    }
    return active.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(item => this.publicItem(item));
  },

  hasActiveTransfers() {
    for (const item of this.items.values()) {
      if (["connecting", "downloading", "processing", "seeding"].includes(item.status))
        return true;
    }
    return false;
  },

  // Keep the same descending creation-time ordering and stable tie behavior
  // as getAll(). Only the matching row crosses the public metadata boundary.
  findBrowserTransfer(source, transferId) {
    let newest;
    for (const item of this.items.values()) {
      if (item.browserSource !== source || item.browserTransferId !== transferId) continue;
      if (!newest || item.createdAt.localeCompare(newest.createdAt) > 0) newest = item;
    }
    return newest ? this.publicItem(newest) : undefined;
  },

  // The remote API exposes only the first 500 eligible rows. Sort references
  // rather than public copies; retain the original stable tie ordering.
  getRemoteDownloads() {
    return [...this.items.values()]
      .filter(item => !item.privateSession && !item.sessionRequired)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 500).map(item => this.publicItem(item));
  },

  findRemoteDownload(id) {
    const item = this.items.get(id);
    return item && !item.privateSession && !item.sessionRequired
      ? this.publicItem(item) : undefined;
  },

  getAll() {
    return [...this.items.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((item) => this.publicItem(item));
  }
};

module.exports = methods;
