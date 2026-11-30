"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isSensitiveHeader } = require("../utils/sensitive-headers");
const { persistentHeaders } = require("./DownloadManagerShared");
const { validatePublicUrl } = require("./public-transfer-policy");
const { sftpSource, validateSftpAuth } = require("./sftp-session");
const { validateUrl, validateDownloadUrl, validateHeaders } = require("./utils");

const methods = {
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
    await this.recover(id, { url: request.url });
    const headers = validateHeaders(request.headers);
    this.forgetSession(item);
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
      const next =
        item.kind === "file" ? validateDownloadUrl(url) : validateUrl(url);
      if (item.networkPolicy !== undefined) validatePublicUrl(next, item.networkPolicy);
      if ((/^sftp:/i.test(next) || /^sftp:/i.test(item.url)) && next !== item.url)
        throw new Error("Add a new SFTP download to change its source.");
      if (item.mirrorUrls && next !== item.url)
        throw new Error("Add a new download to change a checksum-bound mirror set.");
      if (next !== item.url) {
        // A replacement URL can mean different bytes; don't reuse old partials.
        const work = this.workPath(item);
        if (!work)
          throw new Error("Add the replacement source as a new download.");
        await fs.rm(work, { recursive: true, force: true });
        item.downloadedSize = 0;
        item.totalSize = 0;
        this.forgetSession(item);
        item.url = next;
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
