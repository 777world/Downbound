const { EventEmitter } = require("node:events");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Transform } = require("node:stream");
const { DurablePartials, STATE_VERSION } = require("./durable-partials");
const { matchesResumeIdentity } = require("./http-resume-identity");
const { request, httpError, parseRange, validateRange } = require("./http");
const { isSensitiveHeader } = require("../utils/sensitive-headers");
const { validateMediaOutput } = require("../media/media-integrity");
const { RateLimiter } = require("./RateLimiter");
const { discoverSidecar } = require("./checksum-sidecar");
const {
  MAX_FILE_SEGMENTS,
  strongETag,
  representationChecksum,
  validateRepresentation,
  verifyChecksum,
  publishFile,
} = require("./transfer-integrity");
const {
  sanitizeFilename,
  getFilenameFromURL,
  getFilenameFromHeaders,
  withMimeExtension,
  isHtmlContentType,
  isHtmlFilename,
  isAuthenticationPage,
  isDynamicArchive,
  authenticationRequiredError,
  validateHeaders,
  validateUrl,
} = require("./utils");

function createSegmentRanges(totalSize, segments) {
  if (totalSize <= 0) return [];
  const chunkSize = Math.ceil(totalSize / segments);
  return Array.from({ length: segments }, (_, index) => ({
    start: index * chunkSize,
    end: Math.min(totalSize - 1, (index + 1) * chunkSize - 1),
  }));
}

function validSegmentRanges(ranges, segments, totalSize) {
  if (!Array.isArray(ranges)) return false;
  if (totalSize <= 0) return segments === 1 && ranges.length === 0;
  if (ranges.length !== segments) return false;
  if (ranges.some((range) => !range || !Number.isSafeInteger(range.start))) return false;
  const ordered = ranges
    .slice()
    .sort((left, right) => left.start - right.start);
  let nextStart = 0;
  for (const range of ordered) {
    if (
      !Number.isSafeInteger(range?.start) ||
      !Number.isSafeInteger(range?.end) ||
      range.start !== nextStart ||
      range.end < range.start ||
      range.end >= totalSize
    )
      return false;
    nextStart = range.end + 1;
  }
  return nextStart === totalSize;
}

async function readResponseHead(response, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= limit) break;
    }
  } catch {
    // The classification only needs the prefix; a truncated or reset body is
    // still enough to distinguish an HTML challenge from binary content.
  }
  return Buffer.concat(chunks).subarray(0, limit).toString("utf8");
}

function directMediaType(mimeType, filename) {
  const ext = path.extname(filename).toLowerCase();
  if (/^\.(?:mp3|m4a|aac|flac|wav|opus|oga|wma)$/.test(ext)) return "audio";
  if (/^\.(?:mp4|m4v|mov|mkv|webm|avi|wmv|mpg|mpeg)$/.test(ext)) return "media";
  // A MIME type alone is sufficient for extensionless audio or video. Leave
  // playlists, subtitle tracks and loose transport-stream fragments untouched.
  if (!ext && /^audio\//i.test(mimeType || "")) return "audio";
  if (!ext && /^video\//i.test(mimeType || "")) return "media";
  return null;
}

class DownloadEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.id = options.id || randomUUID();
    this.url = this.validateSourceUrl(options.url);
    this.originalSourceUrl = this.url;
    this.expectedSha256 = options.expectedSha256;
    this.preserveHttpProgress = options.preserveHttpProgress === true;
    if (this.expectedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(this.expectedSha256))
      throw new Error("Invalid expected SHA-256 checksum.");
    this.savePath = options.savePath;
    // Partial data and resume state live in a private work folder outside the
    // destination so users never see chunks appear next to their files.
    this.tempPath = options.tempPath || null;
    this.filename = options.filename || null;
    this.filenameExplicit = options.filenameExplicit ?? !!options.filename;
    this.mimeType = options.mimeType || null;
    this.playbackMetadata = options.playbackMetadata || null;
    this.headers = validateHeaders(options.headers);
    this.timeout = options.timeout || 30000;
    this.requestOptions = options.requestOptions || {};
    this.requestIdentity = options.requestIdentity;
    this.trustSystemCertificates = options.trustSystemCertificates !== false;
    this.cookieJar = options.cookieJar;
    this.networkPolicy = options.networkPolicy;
    this.debridExpectedSize=options.debridExpectedSize;
    if(this.networkPolicy==="debrid-private"&&(!Number.isSafeInteger(this.debridExpectedSize)||this.debridExpectedSize<=0))throw Error("Invalid private Debrid size.");
    this.requestBudget = options.requestBudget;
    this.binPath = options.binPath;
    this.requirePlaybackAudio = options.requirePlaybackAudio === true;
    this.reserveTarget = options.reserveTarget;
    this.connections = options.connections || 1;
    this.limiter = new RateLimiter(options.speedLimit);
    this.status = "queued";
    this.downloadedSize = 0;
    this.totalSize = 0;
    this.speed = 0;
    this.controller = new AbortController();
    this.wantedState = null;
  }

  validateSourceUrl(url) {
    return validateUrl(url);
  }

  async probe({ reuseFullResponse = false } = {}) {
    const playback = this.playbackProbeInfo();
    if (playback) {
      Object.assign(this, playback);
      return playback;
    }
    // One real range response provides redirect, filename, validators, size
    // and resume capability. A separate HEAD doubled connection initialization.
    let rangeProbe = await request(this.url, {
      headers: { ...this.headers, Range: "bytes=0-0" },
      timeout: this.timeout,
      signal: this.controller.signal,
      requestOptions: this.requestOptions,
      requestIdentity: this.requestIdentity,
      trustSystemCertificates: this.trustSystemCertificates,
      cookieJar: this.cookieJar,
      networkPolicy: this.networkPolicy,
      budget: this.requestBudget,
    });
    if ([400, 403, 405, 501].includes(rangeProbe.response.statusCode)) {
      rangeProbe.response.destroy();
      rangeProbe = await request(this.url, {
        headers: this.headers,
        timeout: this.timeout,
        signal: this.controller.signal,
        requestOptions: this.requestOptions,
        requestIdentity: this.requestIdentity,
        trustSystemCertificates: this.trustSystemCertificates,
        cookieJar: this.cookieJar,
        networkPolicy: this.networkPolicy,
        budget: this.requestBudget,
      });
    }
    const response = rangeProbe.response;
    const finalUrl = rangeProbe.url;
    this.headers = rangeProbe.headers;
    delete this.headers.Range;
    const headers = response.headers;
    const status = response.statusCode;
    const contentType = headers["content-type"];
    const htmlResponse = isHtmlContentType(contentType);
    const htmlHead = htmlResponse ? await readResponseHead(response) : "";
    // Only ordinary, strongly validated binary files can reuse a full
    // response to a Range probe. Media, provider and unvalidated responses
    // still use a separate GET: a probe alone is not proof of authorization.
    // Keep the selected body paused; run() owns its eventual cleanup.
    if (reuseFullResponse && status === 200 && !this.networkPolicy &&
        !new URL(finalUrl).search && !Object.keys(this.headers).some(isSensitiveHeader) &&
        /^application\/octet-stream(?:;|$)/i.test(contentType || "") &&
        strongETag(headers.etag))
      this.initialFullResponse = response;
    else response.destroy();
    if (![200, 204, 206, 416].includes(status)) {
      // Cloud storage commonly returns a sign-in or quota page with 401/403
      // instead of a machine-readable error. Surface the actionable message.
      if (status === 401) throw authenticationRequiredError();
      if (status === 403) {
        const error = httpError(
          status,
          "The site blocked this request. Download again from the original browser page so its referrer, browser identity and permitted site cookies are included. If browser verification is required, complete the download in your browser.",
        );
        error.code = "SITE_BLOCKED";
        throw error;
      }
      const failure = httpError(
        status,
        "Unable to access this file. A page URL may need the media extractor instead.",
      );
      failure.retryAfterMs = response.retryAfterMs;
      throw failure;
    }
    const range = parseRange(headers["content-range"]);
    if (status === 206 && (!range || range.start !== 0 || range.end !== 0))
      throw new Error(
        "The server returned an invalid range capability response.",
      );
    if (status === 416 && !/^bytes \*\/0$/.test(headers["content-range"] || ""))
      throw httpError(status, "The file range could not be determined.");
    const totalSize =
      range?.total ??
      (status === 416 ? 0 : Number(headers["content-length"]) || 0);
    if (!Number.isSafeInteger(totalSize) || totalSize < 0)
      throw new Error("The server reported an unsupported file size.");
    let filename =
      this.filenameExplicit && this.filename
        ? this.filename
        : getFilenameFromHeaders(headers["content-disposition"]) ||
          getFilenameFromURL(finalUrl) ||
          "download";
    // A binary download that resolves to an HTML document is an authentication
    // or virus-warning page, not the requested file. Never save it as .zip,
    // .bin or an extensionless "identifier". Check before the Content-Type
    // fallback so text/html cannot legitimize the challenge page itself.
    if (
      status === 200 &&
      htmlResponse &&
      !isHtmlFilename(filename) &&
      (isAuthenticationPage(htmlHead) ||
        /<(?:!doctype\s+html|html|head|body|form)\b/i.test(htmlHead))
    ) {
      if (
        /sign\s*in|log\s*in|authentication required|accounts\.google\.com/i.test(
          htmlHead,
        )
      )
        throw authenticationRequiredError();
      const error = new Error(
        "The source returned a web page instead of the file. Open the original page and send its actual download link from your browser.",
      );
      error.code = "SOURCE_PAGE";
      throw error;
    }
    filename = withMimeExtension(filename, contentType);
    const acceptRanges = /(?:^|,)\s*bytes\s*(?:,|$)/i.test(
      headers["accept-ranges"] || "",
    );
    const dynamicArchive = isDynamicArchive(finalUrl, headers);
    if (this.initialFullResponse && (dynamicArchive || directMediaType(contentType, filename))) {
      this.initialFullResponse.destroy();
      this.initialFullResponse = null;
    }
    const etag = strongETag(headers.etag);
    const responseSha256 = representationChecksum(headers, status);
    const sha256 =
      responseSha256 ||
      (!dynamicArchive &&
        this.networkPolicy !== "commons-public" && this.networkPolicy !== "debrid-private" &&
        !htmlResponse &&
        (await discoverSidecar(finalUrl, headers.link, {
          filename,
          signal: this.controller.signal,
          timeout: this.timeout,
          requestOptions: this.requestOptions,
          requestIdentity: this.requestIdentity,
          trustSystemCertificates: this.trustSystemCertificates,
          cookieJar: this.cookieJar,
          networkPolicy: this.networkPolicy,
          allowGuess: !(typeof this.expectedSha256 === "string" &&
            /^[a-f0-9]{64}$/i.test(this.expectedSha256)),
        }))) ||
      null;
    const info = {
      url: finalUrl,
      totalSize,
      // A 206 proves ranges work, but the advertised capability and dynamic
      // archive checks keep Google Drive folder ZIPs on one connection.
      resumable:
        status === 206 &&
        totalSize > 0 &&
        acceptRanges &&
        !dynamicArchive &&
        Boolean(etag || responseSha256),
      acceptRanges,
      dynamicArchive,
      filename: sanitizeFilename(filename),
      mimeType: headers["content-type"]?.split(";")[0] || null,
      etag,
      sha256,
      responseChecksum: Boolean(responseSha256),
      lastModified: headers["last-modified"] || null,
    };
    Object.assign(this, info);
    return info;
  }

  playbackProbeInfo() {
    const metadata = this.playbackMetadata;
    if (
      !metadata ||
      Date.now() - metadata.capturedAt > 3 * 60 * 1000 ||
      metadata.capturedAt > Date.now() + 5000
    )
      return null;
    const resourceHash = createHash("sha256").update(this.url).digest("hex");
    if (metadata.resourceHash !== resourceHash) return null;
    const totalSize = Number(metadata.totalSize) || 0;
    if (!Number.isSafeInteger(totalSize) || totalSize < 0) return null;
    if (metadata.statusCode === 206 && metadata.rangeObserved !== true)
      return null;
    const etag = strongETag(metadata.etag);
    const sha256 = /^[a-f0-9]{64}$/i.test(metadata.sha256 || "")
      ? metadata.sha256.toLowerCase()
      : null;
    const rangeSupported =
      metadata.statusCode === 206 &&
      metadata.rangeObserved === true &&
      metadata.acceptRanges === true &&
      totalSize > 0;
    const filename = this.filenameExplicit && this.filename
      ? this.filename
      : getFilenameFromURL(this.url) || "download";
    const mimeType = String(this.mimeType || "").split(";")[0];
    if (
      isHtmlContentType(mimeType) ||
      (rangeSupported && !etag && !sha256)
    ) return null;
    return {
      url: this.url,
      totalSize,
      resumable: rangeSupported && Boolean(etag || sha256),
      acceptRanges: rangeSupported,
      dynamicArchive: false,
      filename: sanitizeFilename(withMimeExtension(filename, mimeType)),
      mimeType: mimeType || null,
      etag,
      sha256,
      responseChecksum: Boolean(sha256),
      lastModified: String(metadata.lastModified || ""),
    };
  }

  start() {
    if (!this.task) this.task = this.run();
    return this.task;
  }
  verifyTransferChecksum() {
    return this.transferChecksum ??= verifyChecksum(
      this.partialPath,
      this.expectedSha256 || this.sha256,
      this.controller.signal,
    );
  }
  desiredSegments() {
    return 1;
  }
  partialStorageFor() {
    return "parts";
  }
  workPath() {
    return this.tempPath || this.savePath;
  }
  async prepare(info) {
    const partialName = `.downbound-${this.id}`;
    // Older callers without private work folders can change the destination
    // during reservation, so only refreshed jobs with private work can check first.
    const verifyBeforeReservation = this.preserveHttpProgress && this.tempPath;
    if (this.reserveTarget && !verifyBeforeReservation)
      Object.assign(this, await this.reserveTarget(info));
    const stateFile = path.join(this.workPath(), `${partialName}.json`);
    const state = await DurablePartials.read(stateFile);
    const resource = createHash("sha256").update(this.expectedSha256 ? this.originalSourceUrl + "\n" + info.url : info.url).digest("hex");
    const identity = {
      resource,
      totalSize: info.totalSize,
      etag: info.etag,
      sha256: info.sha256,
      lastModified: info.lastModified,
    };
    const valid =
      state?.version === STATE_VERSION &&
      (info.etag || info.responseChecksum) &&
      info.resumable &&
      matchesResumeIdentity(state, identity, this.preserveHttpProgress && info.responseChecksum === true) &&
      Number.isInteger(state.segments) &&
      state.segments >= 1 &&
      state.segments <= MAX_FILE_SEGMENTS &&
      (state.storage === undefined ||
        state.storage === "parts" ||
        state.storage === "positioned") &&
      (state.ranges === undefined ||
        validSegmentRanges(state.ranges, state.segments, info.totalSize));
    if (
      this.preserveHttpProgress && !valid &&
      Array.isArray(state?.offsets) &&
      state.offsets.some((offset) => Number.isSafeInteger(offset) && offset > 0)
    ) {
      throw Object.assign(new Error(
        "Downbound could not verify this link against the saved bytes. Try another link for the same file, or add the link as a new download.",
      ), { code: "RECOVERY_FILE_UNVERIFIED" });
    }
    this.controller.signal.throwIfAborted();
    if (this.reserveTarget && verifyBeforeReservation)
      Object.assign(this, await this.reserveTarget(info));
    await fsp.mkdir(this.savePath, { recursive: true });
    await fsp.mkdir(this.workPath(), { recursive: true });
    this.partialPath = path.join(this.workPath(), `${partialName}.part`);
    this.stateFile = stateFile;
    if (!valid) await this.cleanupPartials();
    this.segmentCount = valid ? state.segments : this.desiredSegments();
    this.segmentRanges = valid
      ? state.ranges || createSegmentRanges(info.totalSize, this.segmentCount)
      : createSegmentRanges(info.totalSize, this.segmentCount);
    this.partialStorage = valid
      ? state.storage || "parts"
      : this.partialStorageFor(info, this.segmentCount);
    this.partials = new DurablePartials(
      this.stateFile,
      identity,
      this.segmentCount,
      valid ? state : null,
      this.segmentRanges,
      this.partialStorage,
    );
    await this.partials.initialize();
    await this.partials.preparePositioned(this.partialPath, info.totalSize);
  }
  async run() {
    let ticker;
    try {
      this.setStatus("connecting");
      const info = await this.probe({ reuseFullResponse: true });
      if(this.networkPolicy==="debrid-private"&&info.totalSize!==this.debridExpectedSize)throw Error("Debrid source size changed.");
      this.controller.signal.throwIfAborted();
      await this.prepare(info);
      this.controller.signal.throwIfAborted();
      this.setStatus("downloading", {
        filename: this.filename,
        savePath: this.savePath,
        totalSize: this.totalSize,
        resumable: this.resumable,
        mimeType: this.mimeType,
        connections: Math.min(this.connections, this.segmentCount),
      });
      this.tickBytes = 0;
      this.lastTick = performance.now();
      let lastDataTick = this.lastTick;
      ticker = setInterval(() => {
        const now = performance.now();
        const sample =
          (this.tickBytes * 1000) / Math.max(1, now - this.lastTick);
        // Smooth short bursts from parallel ranges into a stable live rate so
        // ETA does not jump on every 400 ms reporting tick.
        if (this.tickBytes > 0) {
          lastDataTick = now;
          this.speed =
            this.speed > 0 ? this.speed * 0.68 + sample * 0.32 : sample;
        } else if (now - lastDataTick > 1800) this.speed = 0;
        else this.speed *= 0.78;
        this.tickBytes = 0;
        this.lastTick = now;
        this.emit("progress", this.id, this.progress());
      }, 400);
      await this.transfer();
      this.controller.signal.throwIfAborted();
      const size = (await fsp.stat(this.partialPath)).size;
      if(this.networkPolicy==="debrid-private"&&size!==this.debridExpectedSize)throw Error("Debrid file size mismatch.");
      if (this.totalSize && size !== this.totalSize)
        throw new Error(
          `Incomplete file: received ${size} of ${this.totalSize} bytes.`,
        );
      await this.verifyTransferChecksum();
      if (this.expectedSha256 && this.sha256 && this.expectedSha256 !== this.sha256)
        throw Object.assign(new Error("The server checksum disagrees with the trusted SHA-256."), { code: "CHECKSUM_MISMATCH" });
      this.controller.signal.throwIfAborted();
      const mediaType = directMediaType(this.mimeType, this.filename);
      if (this.requirePlaybackAudio && !this.binPath)
        throw Object.assign(new Error("Media tools are required to verify the selected video audio."), { code: "INVALID_MEDIA" });
      if (this.binPath && (mediaType || this.requirePlaybackAudio)) {
        this.setStatus("processing", {
          stage: "verifying",
          stageProgress: null,
        });
        try {
          await validateMediaOutput(this.partialPath, {
            binPath: this.binPath,
            signal: this.controller.signal,
            audioOnly: mediaType === "audio",
            requireVideoAudio: this.requirePlaybackAudio,
          });
        } catch (error) {
          this.controller.signal.throwIfAborted();
          error.code = "INVALID_MEDIA";
          throw error;
        }
      }
      await this.partials.finishPositioned(this.partialPath);
      const target = path.join(this.savePath, this.filename);
      await this.publish(target);
      await this.cleanupPartials({ removeWorkDir: true });
      this.downloadedSize = size;
      this.totalSize = size;
      this.speed = 0;
      this.setStatus("completed", { filePath: target });
      this.emit("progress", this.id, this.progress());
      this.emit("complete", this.id, {
        filePath: target,
        filename: this.filename,
        totalSize: size,
        downloadedSize: size,
      });
    } catch (error) {
      if (this.wantedState) {
        if (this.wantedState === "cancelled")
          await this.cleanupPartials({ removeWorkDir: true }).catch(() => {});
        if (this.wantedState === "paused") {
          // Abort/pause has settled every writer and worker. The 400 ms UI
          // sample and in-flight meter can both differ from durable partials.
          try {
            this.downloadedSize = await this.partialBytes();
          } catch (error) {
            this.speed = 0;
            if(this.networkPolicy==="debrid-private")error=new Error("Private Debrid transfer failed. Analyze the authorized link again if it expired.");
          this.setStatus("failed", { error: error.message });
            this.emit("error", this.id, error);
            return;
          }
        }
        this.speed = 0;
        this.tickBytes = 0;
        this.setStatus(this.wantedState, this.progress());
      } else {
        if (
          [
            "CHECKSUM_MISMATCH",
            "INVALID_MEDIA",
            "FTP_SOURCE_CHANGED",
            "SOURCE_CHANGED",
          ].includes(
            error.code,
          )
        )
          await this.cleanupPartials({ removeWorkDir: true }).catch(() => {});
        if (
          ["ECONNRESET", "ETIMEDOUT", "ERR_STREAM_PREMATURE_CLOSE"].includes(
            error.code,
          )
        )
          error.retryable = true;
        this.speed = 0;
        if(this.networkPolicy==="debrid-private")error=new Error("Private Debrid transfer failed. Analyze the authorized link again if it expired.");
          this.setStatus("failed", { error: error.message });
        this.emit("error", this.id, error);
      }
    } finally {
      this.initialFullResponse?.destroy();
      this.initialFullResponse = null;
      clearInterval(ticker);
    }
  }
  async transfer() {
    let existing = await this.partials.restore(
      this.partialPath,
      0,
      this.totalSize,
    );
    this.downloadedSize = existing;
    if (this.totalSize && existing === this.totalSize) return;
    const headers = { ...this.headers };
    if (existing) {
      headers.Range = `bytes=${existing}-`;
      if (this.etag) headers["If-Range"] = this.etag;
    }
    const initial = this.initialFullResponse;
    const reuse = !existing && initial && !initial.destroyed && !initial.errored;
    if (!reuse) {
      initial?.destroy();
      this.initialFullResponse = null;
    }
    const { response } = reuse ? { response: initial } : await request(this.url, {
      headers,
      timeout: this.timeout,
      signal: this.controller.signal,
      requestOptions: this.requestOptions,
      requestIdentity: this.requestIdentity,
      trustSystemCertificates: this.trustSystemCertificates,
      cookieJar: this.cookieJar,
      networkPolicy: this.networkPolicy,
      budget: this.requestBudget,
    });
    if (![200, 204, 206].includes(response.statusCode)) {
      response.destroy();
      throw httpError(
        response.statusCode,
        "The download request was rejected.",
        response.retryAfterMs,
      );
    }
    await this.checkDownloadResponse(response);
    if (existing && response.statusCode === 200) {
      // The server ignored Range. Invalidate the committed offset before
      // opening the file for truncation, so a crash cannot reuse that offset.
      try {
        await this.partials.checkpoint(0, 0);
      } catch (error) {
        response.destroy();
        throw error;
      }
      existing = 0;
      this.downloadedSize = 0;
    } else if (existing || response.statusCode === 206) {
      validateRange(response, existing, this.totalSize - 1, this.totalSize);
    }
    if (
      response.headers["content-encoding"] &&
      response.headers["content-encoding"] !== "identity"
    ) {
      response.destroy();
      throw new Error(
        "The server returned compressed transfer bytes despite requesting identity encoding.",
      );
    }
    if (!this.totalSize)
      this.totalSize = Number(response.headers["content-length"]) || 0;
    const meter = new Transform({
      transform: (chunk, _encoding, callback) => {
        const acceptChunk = () => {
          try {
            this.controller.signal.throwIfAborted();
            this.downloadedSize += chunk.length;
            this.tickBytes += chunk.length;
            if (this.totalSize && this.downloadedSize > this.totalSize)
              throw new Error(
                "The server sent more bytes than the declared file size.",
              );
            callback(null, chunk);
          } catch (error) {
            callback(error);
          }
        };
        if (this.limiter.limit)
          this.limiter
            .consume(chunk.length, this.controller.signal)
            .then(acceptChunk, callback);
        else acceptChunk();
      },
    });
    await this.partials.write(
      this.partialPath,
      0,
      existing,
      this.controller.signal,
      response,
      meter,
      { checkpointDuringTransfer: !(reuse && !this.resumable &&
          !this.acceptRanges && this.totalSize > 0 &&
          response.statusCode === 200 &&
          /^none$/i.test(String(response.headers["accept-ranges"] || "").trim())) },
    );
  }
  async checkDownloadResponse(response) {
    if (response.statusCode >= 400) return;
    if (
      isHtmlContentType(response.headers["content-type"]) &&
      !isHtmlFilename(this.filename)
    ) {
      const prefix = await readResponseHead(response);
      response.destroy();
      if (isAuthenticationPage(prefix)) throw authenticationRequiredError();
      const error = new Error(
        "The server returned a web page instead of the download.",
      );
      error.code = "SOURCE_PAGE";
      throw error;
    }
    validateRepresentation(response, this);
    this.sha256 ||= representationChecksum(
      response.headers,
      response.statusCode,
    );
  }
  progress() {
    return {
      filename: this.filename,
      savePath: this.savePath,
      downloadedSize: this.downloadedSize,
      totalSize: this.totalSize,
      speed: this.speed,
      eta:
        this.speed > 0 && this.totalSize >= this.downloadedSize
          ? (this.totalSize - this.downloadedSize) / this.speed
          : null,
      resumable: this.resumable,
      connections: Math.min(this.connections, this.segmentCount || 1),
    };
  }
  setStatus(status, data = {}) {
    this.status = status;
    this.emit("status", this.id, status, { speed: 0, ...data });
  }
  async pause() {
    return this.stop("paused");
  }
  async cancel() {
    return this.stop("cancelled");
  }
  async stop(status) {
    if (["completed", "failed", "cancelled"].includes(this.status))
      return false;
    this.wantedState = status;
    this.controller.abort(
      new Error(
        status === "paused" ? "Download paused." : "Download cancelled.",
      ),
    );
    await this.task;
    return true;
  }
  async partialBytes(file = this.partialPath) {
    if (!file) return 0;
    try {
      return (await fsp.stat(file)).size;
    } catch (error) {
      if (error.code === "ENOENT") return 0;
      throw error;
    }
  }
  async publish(target) {
    await fsp.mkdir(this.savePath, { recursive: true });
    await publishFile(this.partialPath, target, this.id);
  }
  async cleanupPartials({ removeWorkDir = false } = {}) {
    const work = this.workPath();
    if (!work) return;
    const files = await fsp.readdir(work).catch(() => []);
    await Promise.all(
      files
        .filter(
          (name) =>
            name === `.downbound-${this.id}.part` ||
            name === `.downbound-${this.id}.json` ||
            name === `.downbound-${this.id}.json.tmp` ||
            name.startsWith(`.downbound-${this.id}.part-`),
        )
        .map((name) => fsp.rm(path.join(work, name), { force: true })),
    );
    // Preparation calls this to discard stale state; removing the work folder
    // there would delete the directory that is about to receive new state.
    if (removeWorkDir && this.tempPath)
      await fsp.rmdir(this.tempPath).catch(() => {});
  }
}
module.exports = { DownloadEngine };
