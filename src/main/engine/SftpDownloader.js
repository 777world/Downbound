"use strict";
const { Readable, Transform } = require("node:stream");
const { DownloadEngine } = require("./DownloadEngine");
const { validateUrl, getFilenameFromURL } = require("./utils");
const { sftpSource, validateSftpAuth, withSftp } = require("./sftp-session");

function inspect(stats) {
  if (!stats?.isFile() || !Number.isSafeInteger(stats.size) || stats.size < 0 ||
      !Number.isSafeInteger(stats.mtime) || stats.mtime < 0)
    throw new Error("SFTP requires a regular file with valid size and modification metadata.");
  return { size: stats.size, modified: stats.mtime };
}

class SftpDownloader extends DownloadEngine {
  constructor(options) {
    super(options);
    this.source = sftpSource(this.url);
    validateSftpAuth(options.sftpAuth);
    const { username, password, hostFingerprint } = options.sftpAuth;
    this.auth = { username, password, hostFingerprint };
    this.connections = 1;
  }

  validateSourceUrl(url) { return validateUrl(url, ["sftp:"]); }

  withSession(work) {
    return withSftp(this.source, this.auth, {
      signal: this.controller.signal, timeout: this.timeout,
    }, work);
  }

  async probe() {
    const stats = await this.withSession(async (sftp, op) =>
      inspect((await op(done => sftp.stat(this.source.remote, done)))[0]));
    // Size and mtime are not cryptographic content identity. Until an
    // authenticated checksum is available, restart rather than append old bytes.
    const info = {
      url: this.url, totalSize: stats.size,
      filename: this.filenameExplicit ? this.filename : getFilenameFromURL(this.url),
      lastModified: String(stats.modified), etag: null, sha256: null,
      acceptRanges: false, resumable: false, dynamicArchive: false,
    };
    Object.assign(this, info);
    return info;
  }

  checkSource(stats) {
    const { size, modified } = inspect(stats);
    if (size !== this.totalSize || String(modified) !== this.lastModified)
      throw Object.assign(new Error("The SFTP source changed during transfer."), { code: "SOURCE_CHANGED" });
  }

  async transfer() {
    const signal = this.controller.signal;
    const engine = this;
    await this.withSession(async (sftp, op) => {
      const [handle] = await op(done => sftp.open(this.source.remote, "r", done));
      try {
        this.checkSource((await op(done => sftp.fstat(handle, done)))[0]);
        const source = Readable.from((async function* () {
          let offset = 0;
          while (offset < engine.totalSize) {
            signal.throwIfAborted();
            const buffer = Buffer.allocUnsafe(Math.min(65536, engine.totalSize - offset));
            const [count] = await op(done => sftp.read(handle, buffer, 0, buffer.length, offset, done));
            if (!Number.isInteger(count) || count <= 0 || count > buffer.length)
              throw new Error("The SFTP server returned an incomplete file.");
            offset += count;
            yield buffer.subarray(0, count);
          }
        })(), { objectMode: false, highWaterMark: 65536 });
        const meter = new Transform({
          transform(chunk, _encoding, done) {
            engine.limiter.consume(chunk.length, signal).then(() => {
              engine.downloadedSize += chunk.length;
              engine.tickBytes += chunk.length;
              done(null, chunk);
            }, done);
          },
        });
        await this.partials.write(this.partialPath, 0, 0, signal, source, meter);
        this.checkSource((await op(done => sftp.fstat(handle, done)))[0]);
      } finally {
        if (!signal.aborted) await op(done => sftp.close(handle, done));
      }
    });
  }

  async run() {
    try { await super.run(); }
    finally { this.auth.password = ""; }
  }
}

module.exports = { SftpDownloader };
