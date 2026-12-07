"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isSensitiveHeader } = require("../utils/sensitive-headers");
const { persistentHeaders } = require("./DownloadManagerShared");
const { validatePublicUrl } = require("./public-transfer-policy");
const { sftpSource, validateSftpAuth } = require("./sftp-session");
const { validateUrl, validateDownloadUrl, validateHeaders } = require("./utils");
const { normalizeCookieJar } = require("./cookie-jar");
const { isMegaShare, splitMegaKey, joinMegaKey, isKeylessMegaShare } = require("./mega-links");

const MEGA_KEY_REQUIRED =
  "To resume this MEGA download, paste its original MEGA link again in Add download.";
const MEGA_KEY_UNPROTECTED =
  "Downbound could not protect this MEGA download's key with Windows encryption, so its saved link was left unchanged. Finish or remove this download.";

const methods = {
  // MEGA decryption keys never enter item.url, the database, the UI or logs.
  // They live in memory for the session and, when the OS key store works, in
  // the sealed MegaKeyVault so unfinished downloads survive a restart.
  async rememberMegaKey(item, key) {
    this.megaKeys.set(item.id, key);
    if (
      !item.privateSession &&
      this.megaKeyVault &&
      (await this.megaKeyVault.store(item.id, item.url, key).catch(() => false))
    )
      this.megaVaulted.add(item.id);
  },

  forgetMegaKey(item) {
    if (!isMegaShare(item.url)) return;
    this.megaKeys.delete(item.id);
    this.megaVaulted.delete(item.id);
    this.megaKeyVault?.remove(item.id).catch(() => {});
    // A legacy keyed link kept only because its key could not be sealed is
    // scrubbed as soon as the download no longer needs it.
    const legacy = splitMegaKey(item.url);
    if (legacy) item.url = legacy.publicUrl;
  },

  megaNeedsKey(item) {
    return isKeylessMegaShare(item.url) && !this.megaKeys.has(item.id);
  },

  // The keyed link exists only in memory, for the engine about to run.
  megaSourceUrl(item) {
    if (!isKeylessMegaShare(item.url)) return item.url;
    const key = this.megaKeys.get(item.id);
    if (!key)
      throw Object.assign(new Error(MEGA_KEY_REQUIRED), { code: "MEGA_KEY_REQUIRED" });
    return joinMegaKey(item.url, key);
  },

  // A re-pasted keyed link restores the key of a waiting download.
  async attachMegaKey(publicUrl, key) {
    const waiting = [...this.items.values()].find(
      (item) =>
        item.url === publicUrl &&
        !this.megaKeys.has(item.id) &&
        !["completed", "cancelled"].includes(item.status) &&
        !this.running.has(item.id),
    );
    if (!waiting) return null;
    await this.rememberMegaKey(waiting, key);
    if (waiting.errorCode === "MEGA_KEY_REQUIRED" || waiting.error === MEGA_KEY_REQUIRED) {
      waiting.error = null;
      waiting.errorCode = null;
    }
    this.persist(waiting);
    this.snapshot();
    return waiting.id;
  },

  // Startup: release sealed keys for unfinished downloads and migrate history
  // rows written by builds that stored the keyed link.
  async restoreMegaKey(item) {
    if (!isMegaShare(item.url)) return;
    const finished = ["completed", "failed", "cancelled"].includes(item.status);
    const legacy = splitMegaKey(item.url);
    if (legacy) {
      if (finished) {
        item.url = legacy.publicUrl;
        return;
      }
      // Rewrite the row only after the sealed key has been read back intact.
      let verified = false;
      if (this.megaKeyVault && !item.privateSession) {
        try {
          verified =
            (await this.megaKeyVault.store(item.id, legacy.publicUrl, legacy.key)) &&
            (await this.megaKeyVault.restore(item.id, legacy.publicUrl)) === legacy.key;
        } catch {
          verified = false;
        }
      }
      if (verified) {
        item.url = legacy.publicUrl;
        this.megaKeys.set(item.id, legacy.key);
        this.megaVaulted.add(item.id);
      } else {
        item.error = MEGA_KEY_UNPROTECTED;
        item.errorCode = "MEGA_KEY_UNPROTECTED";
      }
      return;
    }
    if (!isKeylessMegaShare(item.url) || ["completed", "cancelled"].includes(item.status)) return;
    const key = this.megaKeyVault
      ? await this.megaKeyVault.restore(item.id, item.url).catch(() => null)
      : null;
    if (key) {
      this.megaKeys.set(item.id, key);
      this.megaVaulted.add(item.id);
    } else if (!finished) {
      item.status = "paused";
      item.error = MEGA_KEY_REQUIRED;
      item.errorCode = "MEGA_KEY_REQUIRED";
      delete item.manualQueueStart;
    }
  },


  authenticateSftp(id, auth) {
    const item = this.requireItem(id);
    if (!/^sftp:/i.test(item.url) || !["paused", "failed", "cancelled"].includes(item.status) ||
        this.running.has(id))
      throw new Error("Pause the SFTP download before entering credentials.");
    sftpSource(item.url);
    validateSftpAuth(auth);
    const { username, password, hostFingerprint } = auth;
    this.forgetSftpAuth(item);
    this.sftpAuths.set(id, { username, password, hostFingerprint });
    return this.resume(id);
  },

  forgetSftpAuth(item) {
    const auth = this.sftpAuths?.get(item.id);
    if (auth) auth.password = "";
    this.sftpAuths?.delete(item.id);
  },

  async refreshBrowserDownload(id, request) {
    const item = this.requireItem(id);
    if (item.networkPolicy !== undefined || item.mirrorUrls || /^sftp:/i.test(item.url))
      throw new Error("This download cannot attach a browser session.");
    if (!item.awaitingBrowserConfirmation || this.running.has(id))
      throw new Error(
        "The download is no longer waiting for browser confirmation.",
      );
    const headers = validateHeaders(request.headers);
    const cookieJar = normalizeCookieJar(request.cookieJar);
    await this.recover(id, { url: request.url });
    this.forgetSession(item);
    if (cookieJar) this.cookieJars.set(id, cookieJar);
    else this.cookieJars.delete(id);
    item.headers = persistentHeaders(headers);
    item.sessionHeaders = Object.fromEntries(
      Object.entries(headers).filter(([key]) => isSensitiveHeader(key)),
    );
    item.sessionRequired = Object.keys(item.sessionHeaders).length > 0;
    if (!item.sessionRequired) delete item.sessionHeaders;
    else if (
      this.sessionVault &&
      !item.privateSession &&
      (await this.sessionVault
        .store(id, item.url, item.sessionHeaders)
        .catch(() => false))
    )
      this.rememberedSessions.add(id);
    item.awaitingBrowserConfirmation = false;
    item.browserTransferId = request.transferId || item.browserTransferId;
    item.retainsBrowserCopy = request.retainsBrowserCopy === true;
    item.pendingBrowserReconciliation = false;
    item.error = null;
    item.errorCode = null;
    this.persist(item);
    this.resume(id);
    return id;
  },

  async recover(id, { url, savePath } = {}) {
    const item = this.requireItem(id);
    if (
      !["paused", "failed", "cancelled"].includes(item.status) ||
      this.running.has(id)
    )
      throw new Error("Pause the download before repairing it.");
    if (this.pausedEngines.has(id))
      throw new Error(
        "Resume this torrent or add it again to change its source or destination.",
      );
    if (url !== undefined) {
      if(item.networkPolicy==="debrid-private")throw Error("Analyze a fresh Debrid link rather than replacing a private source.");
      if (item.kind === "torrent")
        throw new Error("Torrent sources cannot be replaced.");
      if (typeof url !== "string" || url.length > 16_384)
        throw new Error("Enter a valid replacement URL.");
      const next =
        item.kind === "file" ? validateDownloadUrl(url) : validateUrl(url);
      if (item.networkPolicy !== undefined) validatePublicUrl(next, item.networkPolicy);
      if ((/^sftp:/i.test(next) || /^sftp:/i.test(item.url)) && next !== item.url)
        throw new Error("Add a new SFTP download to change its source.");
      if (item.mirrorUrls && next !== item.url)
        throw new Error("Add a new download to change a checksum-bound mirror set.");
      const megaShare = item.kind === "file" ? splitMegaKey(next) : null;
      if (megaShare && megaShare.publicUrl === item.url) {
        // Same MEGA file: only its key is supplied again; partial state stays.
        await this.rememberMegaKey(item, megaShare.key);
      } else if (megaShare || next !== item.url) {
        const work = this.workPath(item);
        if (!work)
          throw new Error("Add the replacement source as a new download.");
        const preserve = item.kind === "file" && !megaShare &&
          !isMegaShare(item.url) && /^https?:/i.test(item.url) && /^https?:/i.test(next) &&
          !item.playbackRequired && !item.playbackUrl && !item.browserPayloadPath &&
          !item.playbackSourceType && item.networkPolicy === undefined;
        if (!preserve) {
          await fs.rm(work, { recursive: true, force: true });
          item.downloadedSize = 0;
          item.totalSize = 0;
        }
        this.forgetSession(item);
        this.forgetMegaKey(item);
        this.cookieJars.delete(item.id);
        item.url = megaShare ? megaShare.publicUrl : next;
        item.preserveHttpProgress = preserve || undefined;
        if (megaShare) await this.rememberMegaKey(item, megaShare.key);
        item.sessionRequired = false;
        item.headers = {};
      }
    }
    if (savePath !== undefined) {
      if (typeof savePath !== "string" || !path.isAbsolute(savePath))
        throw new Error("Choose a valid destination.");
      await fs.mkdir(savePath, { recursive: true });
      await fs.access(savePath, fs.constants.W_OK);
      if (!this.workPath(item))
        throw new Error(
          "Add this download again to choose another destination.",
        );
      item.savePath = savePath;
      item.destinationExplicit = true;
    }
    item.targetReserved = false;
    item.error = null;
    item.errorCode = null;
    item.status = "paused";
    this.persist(item);
    this.snapshot();
    return this.publicItem(item);
  },

  forgetSession(item) {
    this.burnSession(item);
    if (this.rememberedSessions.delete(item.id))
      this.sessionVault.remove(item.id).catch(() => {});
  },

  burnSession(item) {
    if (item) this.forgetSftpAuth?.(item);
    if (!item?.sessionHeaders) return;
    for (const key of Object.keys(item.sessionHeaders))
      item.sessionHeaders[key] = "";
    delete item.sessionHeaders;
    item.sessionRequired = true;
    this.persist(item);
  }
};

module.exports = methods;
