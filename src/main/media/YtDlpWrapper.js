const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { validateUrl } = require("../engine/utils");
const { canonicalTikTokPost } = require("./TikTokPreview");
const { socialSite, postLink } = require("../../extension/social-links");
const {
  publicMediaSite,
  publicMediaInput,
  publicExtractorArgs,
} = require("../../extension/site-downloads");
const {
  normalizeFormats,
  normalizeThumbnails,
  normalizeSubtitles,
} = require("./formats");

const YOUTUBE_INFO_TTL_MS = 60_000;
const TIKTOK_INFO_TTL_MS = 5 * 60_000;
const SOCIAL_INFO_TTL_MS = 10_000;
const MAX_CACHED_MEDIA_INFO = 12;
// Serialized input budget, not an exact JavaScript heap-size measurement.
const MAX_CACHED_MEDIA_BYTES = 16 * 1024 * 1024;

function mediaInfoCacheKey(rawUrl) {
  const url = validateUrl(rawUrl);
  const tiktokPost = canonicalTikTokPost(url);
  if (tiktokPost) return `tiktok:${tiktokPost}`;
  const site = socialSite(url);
  if (site === "instagram" || site === "facebook") {
    const post = postLink(url, url);
    if (post) return `${site}:${post}`;
  }
  const hostname = new URL(url).hostname.toLowerCase();
  if (
    hostname === "youtu.be" ||
    hostname === "youtube.com" ||
    hostname.endsWith(".youtube.com")
  ) {
    const parsed = new URL(url);
    const videoId =
      parsed.searchParams.get("v") ||
      (hostname === "youtu.be"
        ? parsed.pathname.split("/").filter(Boolean)[0]
        : parsed.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]);
    return `youtube:${videoId || url}`;
  }
  return null;
}

function mediaInfoCacheTtl(key) {
  if (key?.startsWith("tiktok:")) return TIKTOK_INFO_TTL_MS;
  if (key?.startsWith("youtube:")) return YOUTUBE_INFO_TTL_MS;
  if (key?.startsWith("instagram:") || key?.startsWith("facebook:"))
    return SOCIAL_INFO_TTL_MS;
  return 0;
}

function cleanMediaTitle(rawTitle, url) {
  const title = String(rawTitle || "Untitled media");
  if (socialSite(url) !== "facebook") return title;
  return (
    title.replace(
      /^\s*[\d,.]+\s*[KMB]?\s+views?\s*[·•]\s*[\d,.]+\s*[KMB]?\s+reactions?\s*\|\s*/i,
      "",
    ) || "Facebook video"
  );
}

function resilientFormatSelector({
  formatId,
  formatHeight,
  mergeAudio,
  audioFormatId,
  audioOnly,
}) {
  const height = Number.isInteger(Number(formatHeight))
    ? Number(formatHeight)
    : 0;
  const bound = height > 0 ? "[height<=" + height + "]" : "";
  if (audioOnly) return formatId + "/bestaudio";
  if (formatId === "b" && !mergeAudio) return "b" + bound;
  if (mergeAudio) {
    // PlaybackCapture supplies the active rendition's decoded height. Keep
    // the adaptive fast path at that verified bound instead of silently
    // selecting a higher representation from a master playlist.
    if (formatId === "bv" && audioFormatId === "ba")
      return `bestvideo${bound}+bestaudio/best${bound}`;
    const preferredAudio = audioFormatId || "bestaudio";
    return (
      formatId +
      "+" +
      preferredAudio +
      "/bestvideo" +
      bound +
      "+bestaudio/best" +
      bound
    );
  }
  return formatId + "/best" + bound;
}

class YtDlpWrapper {
  constructor({ binPath, executable, tempPath, spawnProcess = spawn } = {}) {
    this.binPath = binPath || "";
    this.executableOverride = executable;
    this.tempPath = tempPath || os.tmpdir();
    this.spawnProcess = spawnProcess;
    this.mediaInfo = new Map();
    this.mediaInfoRequests = new Map();
    this.mediaInfoSizes = new WeakMap();
  }
  executable() {
    if (typeof this.executableOverride === "function")
      return this.executableOverride();
    return (
      this.executableOverride ||
      path.join(
        this.binPath,
        process.platform === "win32"
          ? "yt-dlp.exe"
          : process.platform === "darwin"
            ? "yt-dlp_macos"
            : "yt-dlp",
      )
    );
  }
  async availability() {
    const name = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const executable = this.executable();
    const [ytdlp, ffmpeg] = await Promise.all([
      executable
        ? fs.access(executable).then(
            () => true,
            () => false,
          )
        : false,
      fs.access(path.join(this.binPath, name)).then(
        () => true,
        () => false,
      ),
    ]);
    return { ytdlp, ffmpeg };
  }
  async run(
    args,
    {
      onProgress = () => {},
      onPostprocess = () => {},
      onFile = () => {},
      onMergeProgress = () => {},
      mergeProgressFile = null,
      onLine,
      signal,
      timeoutMs = 0,
      timeoutMessage = "Media analysis timed out. Please try again.",
    } = {},
  ) {
    if (signal?.aborted) throw new Error("Media operation stopped.");
    const tempPath = this.tempPath;
    await fs.mkdir(tempPath, { recursive: true });
    if (signal?.aborted) throw new Error("Media operation stopped.");
    const childEnv = { ...process.env };
    for (const key of Object.keys(childEnv))
      if (["TEMP", "TMP", "TMPDIR"].includes(key.toUpperCase()))
        delete childEnv[key];
    return new Promise((resolve, reject) => {
      const executable = this.executable();
      if (!executable) {
        reject(
          new Error(
            "yt-dlp is not installed. Install it from Settings → Media / Tools.",
          ),
        );
        return;
      }
      const child = this.spawnProcess(executable, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
        cwd: tempPath,
        env: {
          ...childEnv,
          ELECTRON_RUN_AS_NODE: "1",
          TMP: tempPath,
          TEMP: tempPath,
          TMPDIR: tempPath,
        },
      });
      let stdout = "",
        stderr = "",
        stderrBuffer = "",
        buffer = "",
        killed = false,
        killTimer,
        metadataFailed = false,
        metadataTimer,
        timedOut = false,
        closeGraceTimer,
        finished = false;
      const maxRecord = onLine ? 2_000_000 : 25_000_000;
      const decoder = new StringDecoder("utf8");
      // FFmpeg's merger writes real progress records to this file while
      // yt-dlp waits for it. Polling keeps the merger output out of yt-dlp's
      // log stream and avoids parsing unrelated FFmpeg stderr.
      let mergeTimer = null;
      let mergeProgressReadPromise = null;
      let mergeProgressOffset = 0;
      let mergeProgressRemainder = "";
      let mergeProgressRecord = {};
      let settling = false;
      let readMergeProgress = async () => {};
      const stopMergeProgress = () => {
        if (mergeTimer) {
          clearInterval(mergeTimer);
          mergeTimer = null;
        }
        if (mergeProgressFile)
          fs.rm(mergeProgressFile, { force: true }).catch(() => {});
      };
      if (mergeProgressFile) {
        readMergeProgress = () => {
          if (finished) return Promise.resolve();
          if (mergeProgressReadPromise) return mergeProgressReadPromise;
          mergeProgressReadPromise = (async () => {
            try {
              const stat = await fs.stat(mergeProgressFile);
              if (stat.size < mergeProgressOffset) {
                mergeProgressOffset = 0;
                mergeProgressRemainder = "";
                mergeProgressRecord = {};
              }
              const remaining = stat.size - mergeProgressOffset;
              if (remaining <= 0) return;
              const buffer = Buffer.alloc(Math.min(remaining, 64 * 1024));
              const file = await fs.open(mergeProgressFile, "r");
              let bytesRead;
              try {
                ({ bytesRead } = await file.read(
                  buffer,
                  0,
                  buffer.length,
                  mergeProgressOffset,
                ));
              } finally {
                await file.close();
              }
              if (!bytesRead) return;
              mergeProgressOffset += bytesRead;
              const text =
                mergeProgressRemainder + buffer.toString("utf8", 0, bytesRead);
              const lines = text.split(/\r?\n/);
              mergeProgressRemainder = lines.pop() || "";
              let snapshot = null;
              for (const line of lines) {
                const at = line.indexOf("=");
                if (at <= 0) continue;
                const key = line.slice(0, at).trim();
                const value = line.slice(at + 1).trim();
                if (key !== "progress") {
                  mergeProgressRecord[key] = value;
                  continue;
                }
                const rawOutTime =
                  mergeProgressRecord.out_time_us ??
                  mergeProgressRecord.out_time_ms;
                let outTimeUs =
                  rawOutTime === undefined ? null : Number(rawOutTime);
                if (!Number.isFinite(outTimeUs) || outTimeUs < 0)
                  outTimeUs = null;
                const totalSize = Number(mergeProgressRecord.total_size) || 0;
                const speed =
                  mergeProgressRecord.speed === "N/A"
                    ? null
                    : mergeProgressRecord.speed || null;
                const done = value === "end";
                mergeProgressRecord = {};
                if (outTimeUs === null && !totalSize && !done) continue;
                snapshot = { outTimeUs, totalSize, speed, done };
              }
              if (!snapshot) return;
              try {
                onMergeProgress(snapshot);
              } catch {
                /* progress consumers cannot break the transfer */
              }
            } catch {
              /* Progress files can be absent briefly while FFmpeg starts. */
            }
          })().finally(() => {
            mergeProgressReadPromise = null;
          });
          return mergeProgressReadPromise;
        };
        mergeTimer = setInterval(readMergeProgress, 300);
        mergeTimer.unref?.();
        setTimeout(readMergeProgress, 120).unref?.();
      }
      const abort = () => {
        if (killed || finished) return;
        killed = true;
        if (!child.pid) return;
        if (process.platform === "win32") {
          const treeKiller = spawn(
            "taskkill",
            ["/pid", String(child.pid), "/T", "/F"],
            {
              windowsHide: true,
              stdio: "ignore",
            },
          );
          treeKiller.on("error", () => child.kill());
          treeKiller.on("close", (code) => {
            if (code !== 0) child.kill();
          });
          // Do not let a failed or blocked taskkill leave the transfer running
          // until it finishes naturally. The tree kill above gets first chance
          // to stop FFmpeg children; this closes yt-dlp promptly as fallback.
          killTimer = setTimeout(() => child.kill(), 500);
        } else {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill();
          }
          killTimer = setTimeout(() => {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              child.kill();
            }
          }, 3000);
        }
        killTimer.unref?.();
      };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        metadataTimer = setTimeout(() => {
          timedOut = true;
          abort();
        }, timeoutMs);
        metadataTimer.unref?.();
      }
      const handleTag = (value) => {
        if (!value.startsWith("DOWNBOUND_")) return false;
        if (value.startsWith("DOWNBOUND_PROGRESS:")) {
          try {
            onProgress(JSON.parse(value.slice("DOWNBOUND_PROGRESS:".length)));
          } catch {
            /* unrelated tool output */
          }
        } else if (value.startsWith("DOWNBOUND_POSTPROCESS:")) {
          try {
            onPostprocess(
              JSON.parse(value.slice("DOWNBOUND_POSTPROCESS:".length)),
            );
          } catch {}
        } else if (value.startsWith("DOWNBOUND_FILE:")) {
          try {
            onFile(JSON.parse(value.slice("DOWNBOUND_FILE:".length)));
          } catch {
            /* invalid output rejected by final verification */
          }
        } else return false;
        return true;
      };
      const line = (value) => {
        if (metadataFailed) return;
        if (handleTag(value)) return;
        if (onLine && value) {
          try {
            onLine(value);
          } catch (cause) {
            metadataFailed = true;
            child.kill();
            reject(
              new Error("yt-dlp returned invalid playlist metadata.", {
                cause,
              }),
            );
          }
        } else if (!onLine) stdout += value + "\n";
        if (stdout.length > 25_000_000) {
          child.kill();
          reject(
            new Error("Media metadata exceeds the supported response size."),
          );
        }
      };
      const stderrLine = (value) => {
        const trimmed = value.trim();
        if (trimmed.startsWith("DOWNBOUND_")) handleTag(trimmed);
      };
      child.stdout.on("data", (chunk) => {
        buffer += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
        let end;
        while ((end = buffer.indexOf("\n")) >= 0 && end <= maxRecord) {
          line(buffer.slice(0, end).trim());
          buffer = buffer.slice(end + 1);
        }
        if (buffer.length > maxRecord) {
          metadataFailed = true;
          child.kill();
          reject(
            new Error("A media metadata record exceeds the supported size."),
          );
        }
      });
      const stderrChunks = new StringDecoder("utf8");
      child.stderr.on("data", (chunk) => {
        const text = Buffer.isBuffer(chunk)
          ? stderrChunks.write(chunk)
          : String(chunk);
        stderr = (stderr + text).slice(-12000);
        // Post-processor progress templates are written to stderr by yt-dlp.
        // Parse only tagged records here; ordinary diagnostics stay buffered
        // for the error message.
        stderrBuffer += text;
        let end;
        while ((end = stderrBuffer.search(/\r\n|\n|\r/)) >= 0) {
          const line = stderrBuffer.slice(0, end);
          const skip =
            stderrBuffer[end] === "\r" && stderrBuffer[end + 1] === "\n"
              ? 2
              : 1;
          stderrBuffer = stderrBuffer.slice(end + skip);
          stderrLine(line);
        }
        if (stderrBuffer.length > 25000)
          stderrBuffer = stderrBuffer.slice(-25000);
      });
      child.once("error", (error) => {
        finished = true;
        settling = true;
        clearTimeout(metadataTimer);
        signal?.removeEventListener("abort", abort);
        stopMergeProgress();
        reject(
          new Error(
            error.code === "ENOENT"
              ? "yt-dlp is missing. Install it from Settings → Media / Tools."
              : `Could not start yt-dlp: ${error.message}`,
          ),
        );
      });
      const settle = async (code) => {
        if (finished || settling) return;
        settling = true;
        clearTimeout(closeGraceTimer);
        clearTimeout(killTimer);
        clearTimeout(metadataTimer);
        if (!killed && !signal?.aborted) await readMergeProgress();
        finished = true;
        stopMergeProgress();
        signal?.removeEventListener("abort", abort);
        buffer += decoder.end();
        if (buffer.trim()) line(buffer.trim());
        const trailingStderr = (stderrBuffer + stderrChunks.end()).trim();
        stderrBuffer = "";
        if (trailingStderr) stderrLine(trailingStderr);
        if (timedOut) reject(new Error(timeoutMessage));
        else if (killed || signal?.aborted)
          reject(new Error("Media operation stopped."));
        else if (code === 0) resolve(stdout.trim());
        else
          reject(
            new Error(
              stderr.trim() || `yt-dlp stopped with exit code ${code}.`,
            ),
          );
      };
      // A descendant may hold yt-dlp's inherited stdout/stderr pipe open even
      // after yt-dlp exits. Two seconds permits normal draining; then settle.
      child.once("exit", (code) => {
        closeGraceTimer = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          settle(code);
        }, 2000);
        // Keep the bounded grace timer referenced so the process promise settles
        // even if an orphaned pipe is the only remaining resource.
      });
      child.once("close", (code) => settle(code));
    });
  }
  async getInfo(url, { signal } = {}) {
    const validated = publicMediaInput(validateUrl(url));
    const tiktokPost = canonicalTikTokPost(validated);
    const site = socialSite(validated);
    const hostname = new URL(validated).hostname.toLowerCase();
    const isYouTube = site === "youtube" || hostname === "youtu.be";
    const boundedMetadataSite =
      ["tiktok", "instagram", "facebook"].includes(site) || isYouTube;
    // Vimeo can advertise a rendition which fails its own DRM/availability
    // checks at download time. Probe offered formats before displaying them.
    // Never enable this for live recorders or permit protected formats.
    const checkVimeoFormats = publicMediaSite(validated) === "vimeo";
    const out = await this.run(
      [
        "--ignore-config",
        "--js-runtimes",
        `node:${process.execPath}`,
        // New yt-dlp releases keep YouTube's challenge code in their official
        // EJS component. Other sites retain the offline, no-extra-code path.
        ...(isYouTube ? ["--remote-components", "ejs:github"] : []),
        ...publicExtractorArgs(validated),
        "--dump-single-json",
        "--no-warnings",
        "--no-playlist",
        ...(checkVimeoFormats
          ? [
              "--check-all-formats",
              "--skip-download",
              "--retries",
              "0",
              "--extractor-retries",
              "0",
            ]
          : []),
        // Keep the requested social/video analysis paths bounded. Other media
        // sites retain yt-dlp's regular network retry behavior.
        ...(boundedMetadataSite
          ? ["--retries", tiktokPost ? "3" : "2", "--extractor-retries", "2"]
          : []),
        "--socket-timeout",
        tiktokPost
          ? "15"
          : checkVimeoFormats
            ? "15"
            : boundedMetadataSite
              ? "20"
              : "30",
        // TikTok watch-page URLs are canonicalized, independent of the Explore
        // page. A TikTok referrer helps when its public CDN checks navigation
        // context; no browser cookies are collected or forwarded.
        ...(tiktokPost
          ? ["--add-header", "Referer: https://www.tiktok.com/"]
          : []),
        "--",
        tiktokPost || validated,
      ],
      {
        signal,
        timeoutMs: tiktokPost ? 25_000 : boundedMetadataSite ? 60_000 : 90_000,
      },
    );
    try {
      const info = JSON.parse(out);
      if (info && typeof info === "object")
        this.mediaInfoSizes.set(info, Buffer.byteLength(out));
      return info;
    } catch {
      throw new Error("yt-dlp returned invalid media metadata.");
    }
  }
  getSharedInfo(url, key, signal) {
    if (signal?.aborted)
      return Promise.reject(new Error("Media operation stopped."));
    let request = this.mediaInfoRequests.get(key);
    if (!request) {
      const controller = new AbortController();
      request = {
        controller,
        subscribers: 0,
        settled: false,
        promise: this.getInfo(url, { signal: controller.signal }),
      };
      this.mediaInfoRequests.set(key, request);
      const clear = (info) => {
        request.settled = true;
        // An abandoned extraction must not overwrite a newer request's cache.
        if (
          info &&
          !controller.signal.aborted &&
          this.mediaInfoRequests.get(key) === request
        )
          this.rememberMediaInfo(key, info);
        if (
          request.subscribers === 0 &&
          this.mediaInfoRequests.get(key) === request
        )
          this.mediaInfoRequests.delete(key);
      };
      request.promise.then(clear, () => clear());
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("Media operation stopped."));
        return;
      }
      request.subscribers++;
      let active = true;
      const release = () => {
        if (!active) return false;
        active = false;
        signal?.removeEventListener("abort", abort);
        request.subscribers = Math.max(0, request.subscribers - 1);
        if (request.subscribers === 0) {
          if (this.mediaInfoRequests.get(key) === request)
            this.mediaInfoRequests.delete(key);
          if (!request.settled) request.controller.abort();
        }
        return true;
      };
      const abort = () => {
        if (release()) reject(new Error("Media operation stopped."));
      };
      signal?.addEventListener("abort", abort, { once: true });
      request.promise.then(
        (info) => {
          if (release()) resolve(info);
        },
        (error) => {
          if (release()) reject(error);
        },
      );
      if (signal?.aborted) abort();
    });
  }
  releaseExpiredMediaInfo(now = Date.now()) {
    // No cancellation or eviction of pending subscribers. An expired entry
    // would already miss the cache on the next request.
    for (const [key, entry] of this.mediaInfo)
      if (now - entry.fetchedAt >= mediaInfoCacheTtl(key))
        this.mediaInfo.delete(key);
  }
  rememberMediaInfo(key, info) {
    if (!key || !info || typeof info !== "object") return;
    this.releaseExpiredMediaInfo();
    this.mediaInfo.delete(key);
    const bytes =
      this.mediaInfoSizes.get(info) ?? Buffer.byteLength(JSON.stringify(info));
    if (bytes > MAX_CACHED_MEDIA_BYTES) return;
    let total = bytes;
    for (const entry of this.mediaInfo.values()) total += entry.bytes || 0;
    while (
      this.mediaInfo.size >= MAX_CACHED_MEDIA_INFO ||
      total > MAX_CACHED_MEDIA_BYTES
    ) {
      const oldest = this.mediaInfo.keys().next().value;
      total -= this.mediaInfo.get(oldest).bytes || 0;
      this.mediaInfo.delete(oldest);
    }
    this.mediaInfo.set(key, { info, bytes, fetchedAt: Date.now() });
  }
  async getFormats(url, options) {
    if (options?.signal?.aborted) throw new Error("Media operation stopped.");
    const key = mediaInfoCacheKey(url);
    const ttlMs = mediaInfoCacheTtl(key);
    const now = Date.now();
    const cached = key ? this.mediaInfo.get(key) : null;
    let info = cached && now - cached.fetchedAt < ttlMs ? cached.info : null;
    if (!info) {
      info = key
        ? await this.getSharedInfo(url, key, options?.signal)
        : await this.getInfo(url, options);
    }
    if (options?.signal?.aborted) throw new Error("Media operation stopped.");
    // Cache age is measured from extraction, not the latest UI read. Repeated
    // analysis must not extend the lifetime of expiring CDN URLs indefinitely.
    if (cached && info === cached.info && this.mediaInfo.get(key) === cached) {
      this.mediaInfo.delete(key);
      this.mediaInfo.set(key, cached);
    }
    return {
      title: cleanMediaTitle(info.title, url),
      url: info.webpage_url || url,
      thumbnail: info.thumbnail || null,
      duration:
        Number.isFinite(Number(info.duration)) && Number(info.duration) > 0
          ? Number(info.duration)
          : null,
      live:
        info.is_live === true ||
        ["is_live", "is_upcoming"].includes(info.live_status),
      extractor: info.extractor_key || info.extractor || null,
      description: typeof info.description === "string" ? info.description : "",
      tags: Array.isArray(info.tags)
        ? info.tags.filter((tag) => typeof tag === "string" && tag.trim())
        : [],
      thumbnails: normalizeThumbnails(info),
      subtitles: normalizeSubtitles(info),
      formats: normalizeFormats(info),
    };
  }
  async getPlaylist(url, { onEntry = () => {}, signal } = {}) {
    url = validateUrl(url);
    const entries = [];
    const seen = new Set();
    let title;
    await this.run(
      [
        "--ignore-config",
        "--js-runtimes",
        `node:${process.execPath}`,
        "--flat-playlist",
        "--lazy-playlist",
        "--ignore-errors",
        "--dump-json",
        "--socket-timeout",
        "30",
        "--",
        url,
      ],
      {
        signal,
        onLine(line) {
          const entry = JSON.parse(line);
          title ||= entry.playlist_title || entry.playlist;
          let address = entry.webpage_url || entry.original_url || entry.url;
          if (
            !/^https?:\/\//i.test(String(address || "")) &&
            entry.id &&
            (/youtube/i.test(
              String(entry.ie_key || entry.extractor_key || ""),
            ) ||
              /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test(
                new URL(url).hostname,
              ))
          ) {
            address = `https://www.youtube.com/watch?v=${encodeURIComponent(entry.id)}`;
          }
          try {
            address = validateUrl(address);
          } catch {
            return;
          }
          if (seen.has(address)) return;
          seen.add(address);
          entries.push({
            url: address,
            title: String(entry.title || entry.id || "Untitled media").slice(
              0,
              300,
            ),
            duration: Number(entry.duration) || null,
          });
          onEntry(entries.length);
        },
      },
    );
    if (!entries.length)
      throw new Error("No downloadable playlist entries were found.");
    return { title: String(title || "Playlist").slice(0, 300), entries };
  }
  async downloadSubtitles({
    url,
    language,
    automatic = false,
    format = "vtt",
    sourceFormats = [],
    outputTemplate,
    timeout = 30,
    signal,
  }) {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/i.test(language))
      throw new Error("Choose an available subtitle language.");
    if (!["srt", "vtt"].includes(format))
      throw new Error("Subtitles can be downloaded as SRT or VTT.");
    await fs.mkdir(path.dirname(outputTemplate), { recursive: true });
    const tools = await this.availability();
    const direct = sourceFormats.includes(format);
    if (!direct && !tools.ffmpeg)
      throw new Error(
        `This caption is not directly available as ${format.toUpperCase()}. FFmpeg is required for subtitle conversion.`,
      );
    const args = [
      "--ignore-config",
      "--js-runtimes",
      `node:${process.execPath}`,
      "--no-playlist",
      "--skip-download",
      automatic ? "--write-auto-subs" : "--write-subs",
      "--sub-langs",
      language,
      "--sub-format",
      direct ? format : "vtt/srv3/ttml/srv2/srv1/json3/best",
      "--no-overwrites",
      "--no-mtime",
      "--windows-filenames",
      "--paths",
      `temp:${path.dirname(outputTemplate)}`,
      "--socket-timeout",
      String(timeout),
      "--retries",
      "0",
      "-o",
      outputTemplate,
    ];
    if (!direct) args.push("--convert-subs", format);
    if (tools.ffmpeg) args.push("--ffmpeg-location", this.binPath);
    args.push("--", validateUrl(url));
    await this.run(args, { signal });
    const folder = path.dirname(outputTemplate);
    const stem = path
      .basename(outputTemplate)
      .replace(/\.%\(ext\)s$/, "")
      .replaceAll("%%", "%");
    const candidates = (await fs.readdir(folder)).filter(
      (name) =>
        name.startsWith(`${stem}.`) &&
        name.endsWith(`.${format}`) &&
        !name.includes(".part"),
    );
    const stats = await Promise.all(
      candidates.map(async (name) => ({
        name,
        stat: await fs.stat(path.join(folder, name)).catch(() => null),
      })),
    );
    const file = stats
      .filter((entry) => entry.stat?.isFile() && entry.stat.size > 0)
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0];
    if (!file)
      throw new Error(
        "yt-dlp did not produce the requested subtitle file. The caption may no longer be available.",
      );
    return path.join(folder, file.name);
  }
  async download({
    url,
    formatId,
    formatHeight,
    mergeAudio,
    audioFormatId,
    audioOnly,
    outputTemplate,
    speedLimit,
    segment,
    section,
    live = false,
    recordingSeconds,
    timeout = 30,
    headers = {},
    onProgress,
    onPostprocess,
    onFile,
    onMergeProgress,
    signal,
  }) {
    if (!/^[\w.-]+$/.test(formatId))
      throw new Error("Choose an available media format.");
    if (audioFormatId && !/^[\w.-]+$/.test(audioFormatId))
      throw new Error("Invalid audio format.");
    const canonicalSource = publicMediaInput(validateUrl(url));
    const publicSite = publicMediaSite(canonicalSource);
    const boundedRecording = recordingSeconds !== undefined;
    if (
      boundedRecording &&
      (!live ||
        !["twitch", "kick", "bigo"].includes(publicSite) ||
        ![60, 300, 900, 1800, 3600].includes(recordingSeconds) ||
        mergeAudio ||
        audioOnly ||
        audioFormatId ||
        segment ||
        section)
    )
      throw Error("Invalid bounded provider recording.");
    const tiktokPost = canonicalTikTokPost(canonicalSource);
    const cacheKey = mediaInfoCacheKey(canonicalSource);
    const site = socialSite(canonicalSource);
    const isSocialMedia = ["tiktok", "instagram", "facebook"].includes(site);
    const canonicalHost = new URL(canonicalSource).hostname.toLowerCase();
    const isYouTube =
      canonicalHost === "youtu.be" ||
      canonicalHost === "youtube.com" ||
      canonicalHost.endsWith(".youtube.com");
    const cached = cacheKey ? this.mediaInfo.get(cacheKey) : null;
    const cacheTtlMs = mediaInfoCacheTtl(cacheKey);
    const cachedInfo =
      cached &&
      Date.now() - cached.fetchedAt < cacheTtlMs &&
      cached.info.formats?.some(
        (format) => String(format.format_id) === formatId,
      ) &&
      (!audioFormatId ||
        cached.info.formats?.some(
          (format) => String(format.format_id) === audioFormatId,
        ))
        ? cached.info
        : null;
    const tools = await this.availability();
    if (boundedRecording && !tools.ffmpeg)
      throw Error("FFmpeg is required to save live recordings.");
    if (mergeAudio && !tools.ffmpeg)
      throw new Error(
        "This video format needs FFmpeg to include audio. Reinstall the complete application, or choose a format that already includes sound.",
      );
    if (segment && !tools.ffmpeg)
      throw new Error(
        "FFmpeg is required to download a selected video segment. Reinstall the complete application to restore it.",
      );
    await fs.mkdir(path.dirname(outputTemplate), { recursive: true });
    const args = [
      "--ignore-config",
      "--js-runtimes",
      `node:${process.execPath}`,
      // yt-dlp keeps the YouTube JavaScript challenge solver in its official
      // remote component. Allow that component only for YouTube downloads;
      // other extractors continue to run without downloading extra code.
      ...(isYouTube ? ["--remote-components", "ejs:github"] : []),
      ...publicExtractorArgs(canonicalSource),
      "--no-playlist",
      "--newline",
      "--no-color",
      "--progress",
      boundedRecording ? "--no-continue" : "--continue",
      "--no-overwrites",
      "--no-mtime",
      "--windows-filenames",
      "--paths",
      `temp:${path.dirname(outputTemplate)}`,
      "--socket-timeout",
      String(tiktokPost ? Math.min(20, timeout) : timeout),
      "--retries",
      isYouTube ? "5" : tiktokPost ? "3" : "2",
      ...(!cachedInfo && !boundedRecording ? ["--check-formats"] : []),
      ...(boundedRecording
        ? [
            "--match-filter",
            "is_live",
            "--downloader",
            "ffmpeg",
            "--downloader-args",
            "ffmpeg_o:-t " + recordingSeconds,
          ]
        : []),
      "--fragment-retries",
      isYouTube ? "10" : tiktokPost ? "4" : "2",
      ...(tiktokPost ? ["--extractor-retries", "2"] : []),
      ...(isYouTube
        ? [
            "--extractor-retries",
            "5",
            "--retry-sleep",
            "http:exp=1:8",
            "--retry-sleep",
            "fragment:exp=1:8",
          ]
        : []),
      // Vimeo VOD also uses segmented HLS. Keep a small, bounded request
      // fan-out; live recording and progressive file behavior are unchanged.
      ...(isYouTube || isSocialMedia || (publicSite === "vimeo" && !live)
        ? ["--concurrent-fragments", "4"]
        : []),
      ...(!live ? ["--abort-on-unavailable-fragments"] : []),
      "--progress-template",
      "download:DOWNBOUND_PROGRESS:%(progress)j",
      "--progress-template",
      "postprocess:DOWNBOUND_POSTPROCESS:%(progress)j",
      "--print",
      "after_move:DOWNBOUND_FILE:%(filepath)j",
      "--no-simulate",
      "-o",
      outputTemplate,
      "-f",
      publicSite
        ? mergeAudio
          ? formatId + "+" + (audioFormatId || "bestaudio")
          : formatId
        : resilientFormatSelector({
            formatId,
            formatHeight,
            mergeAudio,
            audioFormatId,
            audioOnly,
          }),
    ];
    for (const [name, value] of Object.entries(headers || {})) {
      if (
        !["accept", "referer", "user-agent"].includes(name.toLowerCase()) ||
        typeof value !== "string" ||
        value.length > 16384 ||
        /[\r\n\0]/.test(value)
      )
        continue;
      args.push("--add-header", `${name}: ${value}`);
    }
    const infoFile = cachedInfo
      ? path.join(
          path.dirname(outputTemplate),
          `.downbound-${randomUUID()}.info.json`,
        )
      : null;
    if (section) {
      const { start, end } = section;
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end <= start
      )
        throw new Error(
          "Choose a valid video segment with a positive duration.",
        );
      args.push(
        "--download-sections",
        "*" + start.toFixed(3) + "-" + end.toFixed(3),
      );
      args.push("--force-keyframes-at-cuts");
    }
    if (tools.ffmpeg) args.push("--ffmpeg-location", this.binPath);
    // Keep the per-stream files after a successful merge and while recovering
    // from a failed one. The engine removes them with its private work folder.
    const mergeProgressFile =
      mergeAudio && tools.ffmpeg
        ? path.join(
            path.dirname(outputTemplate),
            `.downbound-${randomUUID()}.merge-progress`,
          )
        : null;
    if (mergeProgressFile) {
      args.push("--keep-video");
      // FFmpeg stream copies still take seconds on multi-gigabyte files. The
      // progress file lets the engine show measured merge progress without
      // inventing a percentage or an ETA.
      args.push(
        "--postprocessor-args",
        `Merger+ffmpeg_o:-progress ${JSON.stringify(mergeProgressFile.replaceAll("\\", "/"))} -stats_period 0.25`,
      );
    }
    if (speedLimit > 0) args.push("--limit-rate", String(speedLimit));
    if (tiktokPost)
      args.push("--add-header", "Referer: https://www.tiktok.com/");
    if (infoFile) args.push("--load-info-json", infoFile);
    else args.push("--", tiktokPost || canonicalSource);
    const streamRole = (filename) => {
      if (!mergeAudio) return audioOnly ? "audio" : "media";
      const base = path.basename(String(filename || "")).toLowerCase();
      if (!base) return null;
      const wantedAudio = audioFormatId
        ? String(audioFormatId).toLowerCase()
        : "";
      if (wantedAudio && base.includes(`.f${wantedAudio}.`)) return "audio";
      if (base.includes(`.f${String(formatId).toLowerCase()}.`)) return "video";
      const ext = base.slice(base.lastIndexOf(".") + 1);
      if (
        ["m4a", "mp3", "opus", "ogg", "oga", "aac", "flac", "wav"].includes(ext)
      )
        return "audio";
      return null;
    };
    const progressHook = onProgress
      ? (value) =>
          onProgress({
            ...value,
            stream: value?.stream || streamRole(value?.filename),
          })
      : undefined;
    const runOptions = {
      onProgress: progressHook,
      onPostprocess,
      onFile,
      onMergeProgress,
      mergeProgressFile,
      signal,
      ...(boundedRecording
        ? {
            timeoutMs: (recordingSeconds + 90) * 1000,
            timeoutMessage:
              "Live recording timed out before a complete output was saved.",
          }
        : {}),
    };
    let ownsInfoFile = false;
    try {
      if (infoFile) {
        const handle = await fs.open(infoFile, "wx", 0o600);
        ownsInfoFile = true;
        try {
          await handle.writeFile(JSON.stringify(cachedInfo));
        } finally {
          await handle.close();
        }
      }
      return await this.run(args, runOptions);
    } catch (error) {
      signal?.throwIfAborted();
      if (!ownsInfoFile) throw error;
      // Signed media URLs can expire while the user chooses a format. Drop the
      // cached record and retry from the canonical page URL once.
      if (this.mediaInfo.get(cacheKey) === cached)
        this.mediaInfo.delete(cacheKey);
      args.splice(args.indexOf("--load-info-json"), 2);
      if (!args.includes("--check-formats")) args.push("--check-formats");
      args.push("--", tiktokPost || canonicalSource);
      return this.run(args, runOptions);
    } finally {
      if (ownsInfoFile) await fs.rm(infoFile, { force: true }).catch(() => {});
    }
  }
}
module.exports = { YtDlpWrapper, resilientFormatSelector };
