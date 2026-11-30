const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const MAX_BYTES = 8 * 1024 * 1024 * 1024;
const MAX_ACTIVE_BYTES = 12 * 1024 * 1024 * 1024;
const MAX_CHUNK = 256 * 1024;
const MAX_UPLOADS = 2;

class BrowserPayloads {
  constructor(root, manager) {
    this.root = root;
    this.manager = manager;
    this.uploads = new Map();
    this.reservedBytes = 0;
    this.unknownBytes = 0;
  }

  async receive(message, sessionId) {
    if (message.action === "begin") {
      const length = message.length == null ? null : message.length;
      let page;
      try {
        page = new URL(message.page);
      } catch {
        throw new Error("Invalid browser payload metadata.");
      }
      const mimeType = typeof message.mimeType === "string"
        ? message.mimeType.trim().slice(0, 160)
        : "";
      if (
        !["http:", "https:"].includes(page.protocol) ||
        page.username ||
        page.password ||
        (length !== null &&
          (!Number.isSafeInteger(length) || length < 0 || length > MAX_BYTES)) ||
        typeof message.filename !== "string" ||
        !message.filename.length ||
        message.filename.length > 220 ||
        /[\r\n\0]/.test(mimeType) ||
        this.reservedBytes + this.unknownBytes + (length || 0) > MAX_ACTIVE_BYTES
      )
        throw new Error("Invalid browser payload metadata or transfer quota exceeded.");
      if (this.uploads.size >= MAX_UPLOADS)
        throw new Error("Too many browser uploads. Try again shortly.");

      const id = randomUUID();
      const file = path.join(this.root, ".browser-upload-" + id);
      const upload = {
        id,
        file,
        sessionId,
        url: page.href,
        length,
        mimeType,
        filename: message.filename,
        offset: 0,
        reservedBytes: length || 0,
        hash: createHash("sha256"),
        busy: true,
      };
      this.uploads.set(id, upload);
      this.reservedBytes += upload.reservedBytes;
      try {
        await fs.mkdir(this.root, { recursive: true });
        upload.handle = await fs.open(file, "wx", 0o600);
        upload.busy = false;
        this.extend(upload);
        return { uploadId: id };
      } catch (error) {
        await this.remove(upload);
        throw error;
      }
    }

    const upload = this.uploads.get(message.uploadId);
    if (!upload || upload.sessionId !== sessionId || upload.busy)
      throw new Error("This browser upload is unavailable.");
    upload.busy = true;
    clearTimeout(upload.timer);
    try {
      if (message.action === "abort") {
        await this.remove(upload);
        return {};
      }
      if (message.action === "chunk") {
        if (
          typeof message.data !== "string" ||
          message.data.length > Math.ceil(MAX_CHUNK / 3) * 4 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(message.data) ||
          message.offset !== upload.offset
        )
          throw new Error("Invalid browser upload chunk.");
        const bytes = Buffer.from(message.data, "base64");
        if (
          !bytes.length ||
          bytes.length > MAX_CHUNK ||
          upload.offset + bytes.length > MAX_BYTES ||
          (upload.length !== null && upload.offset + bytes.length > upload.length) ||
          bytes.toString("base64") !== message.data ||
          (upload.length === null &&
            this.reservedBytes + this.unknownBytes + bytes.length > MAX_ACTIVE_BYTES)
        )
          throw new Error("Invalid browser upload size or transfer quota exceeded.");
        const result = await upload.handle.write(
          bytes,
          0,
          bytes.length,
          upload.offset,
        );
        if (result.bytesWritten !== bytes.length)
          throw new Error("The browser upload write was incomplete.");
        upload.hash.update(bytes);
        upload.offset += bytes.length;
        if (upload.length === null) this.unknownBytes += bytes.length;
        this.extend(upload);
        return { offset: upload.offset };
      }
      if (
        message.action !== "finish" ||
        (upload.length !== null && upload.offset !== upload.length)
      )
        throw new Error("The browser upload is incomplete.");
      await upload.handle.sync();
      await upload.handle.close();
      upload.handle = null;
      const sha256 = upload.hash.digest("hex");
      const url = new URL(upload.url);
      url.hash = "downbound-browser-file-" + upload.id;
      const id = await this.manager.addDownload({
        url: url.href,
        filename: upload.filename,
        mimeType: upload.mimeType || undefined,
        browserPayloadSha256: sha256,
        browserPayloadFile: upload.file,
      });
      await this.remove(upload);
      return { action: "queued", id, sha256 };
    } catch (error) {
      await this.remove(upload);
      throw error;
    } finally {
      upload.busy = false;
    }
  }

  extend(upload) {
    upload.timer = setTimeout(() => this.remove(upload).catch(() => {}), 600000);
    upload.timer.unref();
  }

  async remove(upload) {
    clearTimeout(upload.timer);
    this.uploads.delete(upload.id);
    this.reservedBytes = Math.max(0, this.reservedBytes - upload.reservedBytes);
    if (upload.length === null)
      this.unknownBytes = Math.max(0, this.unknownBytes - upload.offset);
    await upload.handle?.close().catch(() => {});
    await fs.rm(upload.file, { force: true }).catch(() => {});
  }

  async close() {
    await Promise.all(
      [...this.uploads.values()].map((upload) => this.remove(upload)),
    );
  }
}

module.exports = {
  BrowserPayloads,
  MAX_BYTES,
  MAX_ACTIVE_BYTES,
  MAX_CHUNK,
  MAX_UPLOADS,
};
