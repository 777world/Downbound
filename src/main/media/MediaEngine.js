const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { sanitizeFilename } = require("../engine/utils");
const {
  MAX_CAPTION_BYTES,
  captionRateLimit,
  checkCaptionCooldown,
  convertCaptions,
  fetchCaption,
  recordCaptionCooldown,
} = require("./subtitles");
const { validateMediaOutput } = require("./media-integrity");
const { publishFile, sameVolume } = require("../engine/transfer-integrity");
const { trimVideo } = require("./VideoTrimmer");
const { socialSite } = require("../../extension/social-links");

function segmentStamp(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  const whole = Math.floor(milliseconds / 1000);
  const fraction =
    milliseconds % 1000
      ? "." + String(milliseconds % 1000).padStart(3, "0")
      : "";
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remainder = whole % 60;
  return hours
    ? `${String(hours).padStart(2, "0")}h${String(minutes).padStart(2, "0")}m${String(remainder).padStart(2, "0")}${fraction}s`
    : `${String(minutes).padStart(2, "0")}m${String(remainder).padStart(2, "0")}${fraction}s`;
}

// Reserve space for yt-dlp sidecars, track identifiers, and fragment suffixes.
function mediaWorkStem(
  workPath,
  title,
  suffix,
  id,
  platform = process.platform,
) {
  const name = sanitizeFilename(title).slice(0, 140);
  const tail = `${suffix} [${id}]`;
  if (platform !== "win32") return name + tail;
  const budget =
    240 - path.win32.resolve(workPath).length - 1 - tail.length - 48;
  if (budget < 1)
    throw new Error(
      "The temporary download folder is too long. Choose a shorter temporary folder.",
    );
  let short = name
    .slice(0, budget)
    .replace(/[\uD800-\uDBFF]$/, "")
    .replace(/[. ]+$/, "");
  return (short || "_") + tail;
}

class MediaEngine extends EventEmitter {
  constructor(
    options,
    wrapper,
    { validateOutput = validateMediaOutput, trimOutput = trimVideo } = {},
  ) {
    super();
    Object.assign(this, options);
    this.wrapper = wrapper;
    this.validateOutput = validateOutput;
    this.trimOutput = trimOutput;
    this.controller = new AbortController();
    this.status = "queued";
    this.tracks = new Map();
    this.speed = 0;
    this.stage = null;
    this.stageStartedAt = 0;
    this.stageLastActivity = 0;
    this.mergeStartedAt = 0;
    const mediaDuration = Number(this.media?.duration);
    this.mergeDuration =
      Number.isFinite(mediaDuration) && mediaDuration > 0
        ? mediaDuration
        : null;
    this.mergeFinished = false;
    this.publishProgressAt = 0;
  }
  setStatus(status, data = {}) {
    this.status = status;
    this.emit("status", this.id, status, { speed: 0, eta: null, ...data });
  }
  // Stage transitions are persisted once; repeated ticks during the same
  // stage use the lighter progress channel. The started-at timestamp lets the
  // renderer show real elapsed processing time without inventing progress.
  stageInfo(stage, extra = {}) {
    const now = Date.now();
    if (this.stage !== stage) {
      this.stage = stage;
      this.stageStartedAt = now;
    }
    this.stageLastActivity = now;
    return {
      stage,
      stageStartedAt: this.stageStartedAt,
      stageElapsed: Math.max(0, (now - this.stageStartedAt) / 1000),
      ...extra,
    };
  }
  setStage(stage, extra = {}) {
    this.setStatus("processing", {
      stageProgress: null,
      phase: null,
      speed: 0,
      eta: null,
      ...this.stageInfo(stage, extra),
    });
  }
  updateStage(extra = {}) {
    if (!this.stage) return;
    this.emit("progress", this.id, {
      phase: null,
      speed: 0,
      eta: null,
      ...this.stageInfo(this.stage, extra),
    });
  }
  start() {
    if (!this.task) this.task = this.run();
    return this.task;
  }
  async run() {
    try {
      if (["tiktok", "instagram", "facebook"].includes(socialSite(this.url)))
        throw new Error(
          "Social media must use an active browser capture and the native transfer engine.",
        );
      const media = this.media;
      if (
        (media?.type === "subtitle" && !media.subtitle?.language) ||
        (media?.type !== "subtitle" && !media?.formatId)
      )
        throw new Error(
          "The media selection is missing. Analyze the page again.",
        );
      this.setStatus(
        media.segment ? "downloading" : "connecting",
        media.segment
          ? { phase: null, stageProgress: null, ...this.stageInfo("segment") }
          : {
              phase: null,
              stageProgress: null,
              ...this.stageInfo("analyzing"),
              totalSize: Number(media.estimatedTotalSize) || 0,
              approximateSize: media.estimatedSizeApproximate === true,
            },
      );
      await fs.mkdir(this.savePath, { recursive: true });
      // yt-dlp fragments and .part files stay in the private work folder. Only
      // the finished, verified file is published to the destination.
      this.workPath = this.tempPath || this.savePath;
      await fs.mkdir(this.workPath, { recursive: true });
      const segmentSuffix = media.segment
        ? `_${segmentStamp(media.segment.start)}-${segmentStamp(media.segment.end)}`
        : "";
      const stem = mediaWorkStem(
        this.workPath,
        media.title,
        segmentSuffix,
        this.id,
      );
      const outputTemplate =
        path.join(this.workPath, stem).replaceAll("%", "%%") + ".%(ext)s";
      let filePath;
      let downloadedSection = false;
      let warning = null;
      let captionRetryAt = null;
      const sourceKey = require("node:crypto")
        .createHash("sha256")
        .update(JSON.stringify([this.url, media.formatId, media.audioFormatId]))
        .digest("hex");
      const cacheFile = path.join(this.workPath, "source-cache.json");
      if (media.segment) {
        const cache = await fs
          .readFile(cacheFile, "utf8")
          .then(JSON.parse)
          .catch(() => null);
        if (
          cache?.key === sourceKey &&
          typeof cache.name === "string" &&
          path.basename(cache.name) === cache.name &&
          cache.name.startsWith(stem)
        ) {
          const cached = path.join(this.workPath, cache.name);
          const stat = await fs.stat(cached).catch(() => null);
          if (stat?.isFile() && stat.size > 0 && stat.size === cache.size)
            filePath = cached;
        }
      }
      if (filePath) {
        this.setStage("trimming", { stageProgress: 0 });
      } else if (media.type === "subtitle") {
        this.setStatus("downloading", {
          phase: null,
          stageProgress: null,
          ...this.stageInfo("subtitles"),
        });
        filePath = await this.downloadCaption(stem, media.subtitle);
      } else {
        const expectedTracks = media.mergeAudio && !media.audioOnly ? 2 : 1;
        let stageHint = media.segment ? "segment" : null;
        const roleFromFile = (value) => {
          if (["video", "audio", "media"].includes(value?.stream))
            return value.stream;
          if (!media.mergeAudio) return media.audioOnly ? "audio" : "media";
          const name = path
            .basename(String(value?.filename || ""))
            .toLowerCase();
          if (!name) return null;
          // Repeated progress records for an already-tracked file keep its
          // original role even when the filename has no format identifier.
          for (const track of this.tracks.values()) {
            if (
              track.filename &&
              path.basename(String(track.filename)).toLowerCase() === name &&
              track.role
            )
              return track.role;
          }
          const formatId = String(
            value?.info_dict?.format_id || "",
          ).toLowerCase();
          const audioId = media.audioFormatId
            ? String(media.audioFormatId).toLowerCase()
            : "";
          if (
            audioId &&
            (formatId === audioId || name.includes(`.f${audioId}.`))
          )
            return "audio";
          if (
            formatId === String(media.formatId).toLowerCase() ||
            name.includes(`.f${String(media.formatId).toLowerCase()}.`)
          )
            return "video";
          const ext = name.slice(name.lastIndexOf(".") + 1);
          if (
            ["m4a", "mp3", "opus", "ogg", "oga", "aac", "flac", "wav"].includes(
              ext,
            )
          )
            return "audio";
          if (!["mp4", "mkv", "mov", "webm"].includes(ext)) return null;
          // Adaptive containers can share an extension (for example VP9 video
          // and Opus audio in WebM). yt-dlp downloads the video stream first,
          // so a later distinct file is the audio track.
          const known = [...this.tracks.values()];
          if (
            known.length > 0 &&
            !known.some((track) => track.role === "audio") &&
            (!media.ext || ext === String(media.ext).toLowerCase())
          )
            return "audio";
          return "video";
        };
        const downloadSource = (template, section) =>
          this.wrapper.download({
            url: this.url,
            formatId: media.formatId,
            formatHeight: media.formatHeight,
            mergeAudio: media.mergeAudio,
            audioOnly: media.audioOnly,
            live: media.live,
            recordingSeconds: media.recordingSeconds,
            audioFormatId: media.audioFormatId,
            segment: media.segment,
            section,
            outputTemplate: template,
            speedLimit: this.speedLimit,
            timeout: this.timeout / 1000,
            signal: this.controller.signal,
            onFile: (value) => {
              filePath = value;
            },
            onPostprocess: (value) => {
              if (this.controller.signal.aborted) return;
              const name = String(value?.postprocessor || "").toLowerCase();
              const status = String(value?.status || "");
              if (/merger|merge/.test(name)) {
                if (status === "finished") {
                  this.updateStage({ stageProgress: 100 });
                  this.mergeFinished = true;
                  this.setStage("finalizing", { stageProgress: null });
                } else {
                  this.setStage("merging", { stageProgress: null });
                  this.mergeStartedAt = this.stageStartedAt;
                }
              } else if (/remux/.test(name)) {
                this.setStage("remuxing", {
                  stageProgress: status === "finished" ? 100 : null,
                });
              } else if (/movefiles|move_files/.test(name)) {
                if (status === "started" && this.stage !== "finalizing")
                  this.setStage("finalizing", { stageProgress: null });
              } else if (status === "started") {
                this.setStage("finalizing", { stageProgress: null });
              }
            },
            onMergeProgress: (value) => {
              const lateCompletion = this.mergeFinished && value?.done === true;
              if (
                this.controller.signal.aborted ||
                this.status !== "processing" ||
                (this.mergeFinished && !lateCompletion)
              )
                return;
              const outTimeUs = Number(value?.outTimeUs);
              let stageProgress = null;
              if (this.mergeDuration > 0 && Number.isFinite(outTimeUs))
                stageProgress = Math.min(
                  99,
                  Math.max(0, (outTimeUs / (this.mergeDuration * 1e6)) * 100),
                );
              if (value?.done) stageProgress = 100;
              this.stageLastActivity = Date.now();
              const mergeStartedAt = this.mergeStartedAt || this.stageStartedAt;
              this.emit("progress", this.id, {
                stage: "merging",
                stageProgress,
                stageStartedAt: mergeStartedAt,
                stageElapsed: Math.max(0, (Date.now() - mergeStartedAt) / 1000),
                processedSeconds: Number.isFinite(outTimeUs)
                  ? Math.max(0, outTimeUs / 1e6)
                  : null,
                outputBytes: Number(value?.totalSize) || null,
                speed: 0,
                eta: null,
                phase: null,
              });
              if (lateCompletion)
                this.setStage("finalizing", { stageProgress: null });
            },
            onProgress: (value) => {
              if (this.controller.signal.aborted) return;
              const role = roleFromFile(value);
              const key =
                role ||
                value.filename ||
                value.info_dict?.format_id ||
                "stream";
              const previous = this.tracks.get(key);
              const received = Number(value.downloaded_bytes) || 0;
              const receivedAt = Date.now();
              const finished = value.status === "finished";
              const reportedSpeed = Number(value.speed) || 0;
              const trackSpeed =
                value.status === "downloading" && reportedSpeed > 0
                  ? previous?.speed > 0
                    ? previous.speed * 0.72 + reportedSpeed * 0.28
                    : reportedSpeed
                  : 0;
              const bytes = Math.max(previous?.bytes || 0, received);
              const exactTotal = Number(value.total_bytes) || 0;
              const estimatedTotal = Number(value.total_bytes_estimate) || 0;
              // Never latch an early estimate: a finished stream reports its
              // final size, and a later exact total replaces the estimate.
              const total = finished
                ? Math.max(bytes, exactTotal)
                : exactTotal > 0
                  ? exactTotal
                  : estimatedTotal > 0
                    ? estimatedTotal
                    : previous?.total || 0;
              this.tracks.set(key, {
                // yt-dlp can restart a fragment after a retry. Keep displayed
                // transferred bytes monotonic; the final published size
                // replaces this estimate when the download completes.
                bytes,
                total,
                approximate:
                  previous?.approximate === true ||
                  (!exactTotal && estimatedTotal > 0),
                speed: trackSpeed,
                speedAt: receivedAt,
                finished,
                role: role || previous?.role || null,
                filename: value.filename || previous?.filename || null,
              });
              const tracks = [...this.tracks.values()];
              const downloadedSize = tracks.reduce(
                (sum, track) => sum + track.bytes,
                0,
              );
              // A finished video track is not the whole adaptive download.
              const reportedTotalSize =
                tracks.length >= expectedTracks &&
                tracks.every((track) => track.total > 0)
                  ? tracks.reduce((sum, track) => sum + track.total, 0)
                  : 0;
              const totalSize =
                reportedTotalSize || Number(media.estimatedTotalSize) || 0;
              const approximateSize =
                totalSize > 0 &&
                (reportedTotalSize
                  ? tracks.some((track) => track.approximate)
                  : media.estimatedSizeApproximate === true);
              const now = Date.now();
              const sampledSpeed = tracks.reduce(
                (sum, track) =>
                  sum +
                  (now - (track.speedAt || 0) <= 2500 ? track.speed || 0 : 0),
                0,
              );
              this.speed =
                sampledSpeed > 0
                  ? this.speed > 0
                    ? this.speed * 0.7 + sampledSpeed * 0.3
                    : sampledSpeed
                  : 0;
              const completedTracks = tracks.filter(
                (track) => track.finished,
              ).length;
              let stage;
              if (media.mergeAudio && !media.audioOnly) {
                if (completedTracks >= expectedTracks) stage = "preparing";
                else if (role === "audio" || this.stage === "audio")
                  stage = "audio";
                else stage = "video";
              } else stage = media.audioOnly ? "audio" : "media";
              if (stageHint) stage = stageHint;
              if (this.status !== "downloading" || this.stage !== stage)
                this.setStatus("downloading", {
                  phase: null,
                  stageProgress: null,
                  ...this.stageInfo(stage),
                  downloadedSize,
                  totalSize,
                  approximateSize,
                });
              this.emit("progress", this.id, {
                downloadedSize,
                totalSize,
                approximateSize,
                speed: this.speed,
                eta:
                  this.speed > 0 &&
                  totalSize > downloadedSize &&
                  Number.isFinite(totalSize - downloadedSize)
                    ? (totalSize - downloadedSize) / this.speed
                    : null,
                stage,
                stageStartedAt: this.stageStartedAt,
                stageElapsed: Math.max(
                  0,
                  (Date.now() - this.stageStartedAt) / 1000,
                ),
                phase: null,
              });
            },
          });
        if (media.segment && media.seekableSection) {
          const sectionTemplate = outputTemplate.replace(
            ".%(ext)s",
            ".interval.%(ext)s",
          );
          stageHint = "segment";
          this.setStatus("downloading", {
            phase: null,
            stageProgress: null,
            ...this.stageInfo("segment"),
          });
          try {
            await downloadSource(sectionTemplate, media.segment);
            if (
              !filePath ||
              path.dirname(path.resolve(filePath)) !==
                path.resolve(this.workPath) ||
              !path.basename(filePath).startsWith(stem + ".interval.")
            )
              throw new Error("Unexpected video interval output.");
            const result = await this.validateOutput(filePath, {
              binPath: this.wrapper.binPath,
              signal: this.controller.signal,
              mergeAudio: media.mergeAudio,
            });
            const length = media.segment.end - media.segment.start;
            if (!result?.hasVideo || Math.abs(result.duration - length) > 0.15)
              throw new Error(
                "The source could not return the selected video interval.",
              );
            downloadedSection = true;
          } catch {
            this.controller.signal.throwIfAborted();
            filePath = undefined;
            this.tracks.clear();
            stageHint = "segment";
            this.setStatus("downloading", {
              phase: null,
              stageProgress: null,
              ...this.stageInfo("segment"),
            });
          }
        }
        if (!downloadedSection) {
          stageHint = media.segment ? "segment" : null;
          await downloadSource(outputTemplate);
        }
      }
      this.controller.signal.throwIfAborted();
      if (!filePath)
        throw new Error(
          "yt-dlp exited without reporting a completed output file.",
        );
      filePath = path.resolve(filePath);
      if (
        path.dirname(filePath) !== path.resolve(this.workPath) ||
        !path.basename(filePath).startsWith(stem)
      )
        throw new Error("yt-dlp reported an unexpected output location.");
      if (media.segment) {
        if (!downloadedSection) {
          const sourceStat = await fs.stat(filePath);
          if (!sourceStat.isFile() || !sourceStat.size)
            throw new Error("The source download is incomplete.");
          await fs.writeFile(
            cacheFile + ".tmp",
            JSON.stringify({
              key: sourceKey,
              name: path.basename(filePath),
              size: sourceStat.size,
            }),
          );
          await fs.rename(cacheFile + ".tmp", cacheFile);
        }
        this.setStage("trimming", { stageProgress: 0 });
        let subtitleSource;
        if (media.segmentSubtitle) {
          this.setStage("subtitles", { stageProgress: null });
          try {
            subtitleSource = await this.downloadCaption(
              stem + ".captions",
              media.segmentSubtitle,
            );
          } catch (error) {
            this.controller.signal.throwIfAborted();
            if (!media.segmentSubtitle.allowWithoutCaptions) throw error;
            warning =
              "The clip was saved without the requested subtitle track.";
            captionRetryAt = error.retryAt || null;
          }
          this.setStage("trimming", { stageProgress: 0 });
        }
        filePath = await this.trimOutput({
          subtitleSource,
          source: filePath,
          segment: downloadedSection
            ? { start: 0, end: media.segment.end - media.segment.start }
            : media.segment,
          subtitleStart: media.segment.start,
          options: media.exportOptions,
          binPath: this.wrapper.binPath,
          signal: this.controller.signal,
          onProgress: (seconds) =>
            this.updateStage({
              stageProgress: Math.min(
                99,
                Math.max(
                  0,
                  (seconds / (media.segment.end - media.segment.start)) * 100,
                ),
              ),
              processedSeconds: Math.max(0, seconds),
              totalSeconds: media.segment.end - media.segment.start,
            }),
        });
        this.controller.signal.throwIfAborted();
      }
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size === 0 || /\.(part|ytdl)$/.test(filePath))
        throw new Error("The media output is missing or incomplete.");
      if (media.type !== "subtitle") {
        this.setStage("verifying", { stageProgress: null });
        const verified = await this.validateOutput(filePath, {
          binPath: this.wrapper.binPath,
          signal: this.controller.signal,
          audioOnly: media.audioOnly,
          mergeAudio: media.mergeAudio && media.exportOptions?.audio !== "none",
          ...(media.recordingSeconds ? { requireVideoAudio: true } : {}),
        });
        if (media.recordingSeconds) {
          if (
            !verified?.hasVideo ||
            !verified?.hasAudio ||
            !Number.isFinite(verified.duration) ||
            verified.duration > media.recordingSeconds + 2
          )
            throw Error(
              "The saved recording exceeded its selected duration or lacks verified video and audio.",
            );
          if (verified.duration < media.recordingSeconds - 2)
            warning =
              "The stream ended before the requested recording duration; the verified shorter recording was saved.";
        }
      }
      this.controller.signal.throwIfAborted();
      const cleanName = sanitizeFilename(
        path
          .basename(filePath)
          .replace(` [${this.id}]${downloadedSection ? ".interval" : ""}`, ""),
      );
      // Standalone engines have no reservation callback; still publish with the
      // clean media name instead of an undefined filename.
      this.filename = cleanName;
      if (this.reserveTarget)
        Object.assign(this, await this.reserveTarget({ filename: cleanName }));
      const target = path.join(this.savePath, this.filename);
      this.setStage("saving", { stageProgress: 0 });
      await this.publish(filePath, target);
      await this.cleanup().catch(() => {});
      const published = await fs.stat(target);
      this.setStatus("completed", {
        ...this.stageInfo("completed"),
        stageProgress: 100,
        phase: null,
      });
      this.emit("complete", this.id, {
        filePath: target,
        filename: this.filename,
        totalSize: published.size,
        downloadedSize: published.size,
        approximateSize: false,
        warning,
        captionRetryAt,
      });
    } catch (error) {
      if (this.wantedState) {
        if (this.wantedState === "cancelled") await this.cleanup();
        this.setStatus(this.wantedState);
      } else {
        this.setStatus("failed", {
          error: error.message,
          captionRetryAt: error.retryAt || null,
        });
        this.emit("error", this.id, error);
      }
    }
  }
  async downloadCaption(stem, subtitle) {
    const sources = subtitle.sources || {};
    const wanted = ["srt", "txt"].includes(subtitle.format)
      ? subtitle.format
      : "vtt";
    const preferred =
      wanted === "txt"
        ? subtitle.sourceFormats?.includes("vtt") ||
          !subtitle.sourceFormats?.includes("srt")
          ? "vtt"
          : "srt"
        : wanted;
    const source = [preferred, "vtt", "srt"].find((ext) => sources[ext]);
    const urls = [this.url, sources[source]];
    const signal = this.controller.signal;
    signal.throwIfAborted();
    checkCaptionCooldown(urls, this.captionRetryAt);
    let text;
    if (source) {
      // A current track URL avoids scraping the page again and converts locally.
      // The extractor is still useful after the analyzed URL expires.
      try {
        const raw = await fetchCaption(sources[source], {
          signal,
          timeout: this.timeout,
        });
        text = convertCaptions(raw, source, wanted);
      } catch (error) {
        signal.throwIfAborted();
        if (error.code === "CAPTION_RATE_LIMIT") {
          recordCaptionCooldown(urls, error);
          throw error;
        }
      }
    }
    const target = path.join(
      this.workPath,
      `${stem}.${sanitizeFilename(subtitle.language || "subtitle")}.${wanted}`,
    );
    if (text) {
      await fs.writeFile(target, text, "utf8");
      return target;
    }
    checkCaptionCooldown(urls);
    const captionFile = await this.wrapper
      .downloadSubtitles({
        url: this.url,
        ...subtitle,
        format: preferred,
        outputTemplate: path.join(
          this.workPath,
          stem.replaceAll("%", "%%") + ".%(ext)s",
        ),
        timeout: this.timeout / 1000,
        signal,
      })
      .catch((error) => {
        signal.throwIfAborted();
        if (
          !/\b(?:HTTP(?: Error)?\s+429|429 Too Many Requests)\b/i.test(
            error.message,
          )
        )
          throw error;
        const limited = captionRateLimit();
        recordCaptionCooldown(urls, limited);
        throw limited;
      });
    if (wanted !== "txt") return captionFile;
    signal.throwIfAborted();
    const handle = await fs.open(captionFile, "r");
    try {
      const buffer = Buffer.alloc(MAX_CAPTION_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(
          buffer,
          size,
          buffer.length - size,
          null,
        );
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > MAX_CAPTION_BYTES)
        throw new Error("The caption file is unexpectedly large.");
      const transcript = convertCaptions(
        buffer.subarray(0, size).toString("utf8"),
        preferred,
        "txt",
      );
      if (!transcript)
        throw new Error(
          "The caption track did not contain any transcript text.",
        );
      signal.throwIfAborted();
      await fs.writeFile(target, transcript, "utf8");
      return target;
    } finally {
      await handle.close();
    }
  }
  async publish(source, target) {
    await fs.mkdir(this.savePath, { recursive: true });
    // A same-volume publish becomes a hard link, so the verified source is
    // flushed first to keep the linked name durable. A cross-volume publish
    // copies the file and flushes the exclusive output handle itself; an extra
    // full-file flush of the source would only delay that copy.
    if (await sameVolume(source, target)) {
      const handle = await fs.open(source, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    const onProgress = (copied, size) => {
      if (
        this.status !== "processing" ||
        this.stage !== "saving" ||
        !(size > 0)
      )
        return;
      const now = Date.now();
      if (copied < size && now - (this.publishProgressAt || 0) < 200) return;
      this.publishProgressAt = now;
      this.stageLastActivity = now;
      this.emit("progress", this.id, {
        stage: "saving",
        stageProgress: Math.min(99, Math.max(0, (copied / size) * 100)),
        stageStartedAt: this.stageStartedAt,
        stageElapsed: Math.max(0, (now - this.stageStartedAt) / 1000),
        speed: 0,
        eta: null,
        phase: null,
      });
    };
    await publishFile(source, target, this.id, { onProgress });
    await fs.rm(source, { force: true });
  }
  async cleanup() {
    // Remove this transfer's work folder and any legacy in-place fragments.
    if (this.workPath && this.workPath !== this.savePath)
      await fs
        .rm(this.workPath, { recursive: true, force: true })
        .catch(() => {});
    const names = await fs.readdir(this.savePath).catch(() => []);
    await Promise.all(
      names
        .filter(
          (name) =>
            name.includes(`[${this.id}]`) ||
            name.startsWith(`.downbound-media-${this.id}`),
        )
        .map((name) => fs.rm(path.join(this.savePath, name), { force: true })),
    );
  }
  async stop(status) {
    if (["completed", "failed", "cancelled"].includes(this.status))
      return false;
    this.wantedState = status;
    this.controller.abort();
    await this.task;
    return true;
  }
  pause() {
    return this.stop("paused");
  }
  cancel() {
    return this.stop("cancelled");
  }
}
module.exports = { MediaEngine, segmentStamp, mediaWorkStem };
