const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { YtDlpWrapper } = require("./YtDlpWrapper");
const { StreamSniffer } = require("./StreamSniffer");
const { sanitizeFilename, validateUrl } = require("../engine/utils");
const { isMegaShare } = require("../engine/mega-links");
const { canonicalTikTokPost, fetchTikTokPreview } = require("./TikTokPreview");
const { PlaybackCapture } = require("./PlaybackCapture");
const { socialSite, postLink } = require("../../extension/social-links");
const {
  MediaProviderRegistry,
  YouTubeProvider,
} = require("./MediaProviderRegistry");

const { InternetArchiveProvider } = require("./InternetArchiveProvider");
const { PeerTubeProvider } = require("./PeerTubeProvider");
const { WikimediaCommonsProvider } = require("./WikimediaCommonsProvider");
const { RedditManifestProvider } = require("./RedditManifestProvider");
const { PublicMediaProvider } = require("./PublicMediaProvider");
const { UniversalMediaProvider } = require("./UniversalMediaProvider");
const { redditManifestIdentity } = require("../../shared/link-intake.mjs");
const {
  redditPostId,
  vimeoPageId,
  publicMediaSite,
} = require("../../extension/site-downloads");

const SOCIAL_CAPTURE_WAIT_MS = 1500;
const SOCIAL_PLATFORMS = new Set(["tiktok", "instagram", "facebook"]);

// Only explicit "could not extract here" outcomes may continue to the next
// eligible provider. Cancellation, invalid URLs, access/authentication,
// unavailable, DRM/protected media and security-policy rejections stop.
const FALLBACK_CODES = new Set([
  "PROVIDER_EXTRACTION_FAILED",
  "MEDIA_NOT_FOUND",
]);
function fallbackEligible(error) {
  if (!error || error.name === "AbortError" || error.code === "ABORT_ERR")
    return false;
  if (FALLBACK_CODES.has(error.code)) return true;
  return (
    !error.code &&
    /^yt-dlp is (?:not installed|missing)\b/.test(String(error.message || ""))
  );
}
function extractionFailure(failures) {
  if (failures.length === 1) return failures[0].error;
  const primary = failures[0].error;
  const last = failures[failures.length - 1].error;
  // A later provider's stop reason (access, DRM, unavailable) is the decisive
  // explanation; otherwise report every failed method, primary first.
  const decisive = !fallbackEligible(last) ? last : null;
  const message = decisive
    ? decisive.message
    : [
        ...new Set(
          failures
            .map(({ error }) => String(error?.message || "").trim())
            .filter(Boolean),
        ),
      ].join(" ");
  const error = new Error(message || "No supported media was found.", {
    cause: decisive || primary,
  });
  error.code = (decisive || primary)?.code || "MEDIA_EXTRACTION_FAILED";
  error.attempts = failures.map(({ providerId, error: cause }) => ({
    providerId,
    code: cause?.code || null,
  }));
  return error;
}

function captureKey(url) {
  if (!SOCIAL_PLATFORMS.has(socialSite(url))) return null;
  return postLink(url, url) || canonicalTikTokPost(url);
}

class MediaDetector {
  constructor({
    binPath,
    tempPath,
    onMedia,
    wrapper,
    toolsManager,
    captureWaitMs = SOCIAL_CAPTURE_WAIT_MS,
    providerUpdateManager = null,
    universalProvider = null,
    logger = console,
  } = {}) {
    this.ytdlp =
      wrapper ||
      new YtDlpWrapper({
        binPath,
        tempPath,
        executable: toolsManager ? () => toolsManager.executable() : undefined,
      });
    this.binPath = binPath || toolsManager?.binPath || wrapper?.binPath || "";
    this.sniffer = new StreamSniffer({ onMedia });
    this.analyses = new Map();
    this.activeAnalyses = new Map();
    this.captures = new PlaybackCapture();
    this.captureWaiters = new Map();
    this.captureWaitMs = captureWaitMs;
    this.providers = new MediaProviderRegistry({
      youtube: new YouTubeProvider(this.ytdlp),
      socialProviders: MediaProviderRegistry.browserSocialProviders(),
    });
    this.providers.register(new InternetArchiveProvider());
    this.providers.register(new PeerTubeProvider());
    this.providers.register(new WikimediaCommonsProvider());
    this.providers.register(
      new RedditManifestProvider({ binPath: this.binPath }),
    );
    this.providers.register(new PublicMediaProvider(this.ytdlp));
    this.providers.register(
      universalProvider ||
        new UniversalMediaProvider({ binPath: this.binPath }),
    );
    this.providerUpdateManager = providerUpdateManager;
    this.logger = logger;
  }
  capture(data) {
    const capture = this.captures.record(data);
    const key = capture && captureKey(capture.postUrl);
    for (const notify of this.captureWaiters.get(key) || []) notify(capture);
    return capture;
  }
  captured(url) {
    return this.captures.find(url);
  }
  capturedSelection(url, captureId, source) {
    return this.captures.resolve(url, captureId, source);
  }
  releaseIdleMetadata() {
    // Browser quality menus may outlive the window. Retain every valid
    // analysis ID and active capture until its original expiry, even in tray.
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [id, entry] of this.analyses)
      if (entry.createdAt < cutoff) this.analyses.delete(id);
    this.captures.sweep();
    this.ytdlp.releaseExpiredMediaInfo?.();
  }
  async detect(url) {
    return this.getFormats(url);
  }
  async preview(url) {
    return fetchTikTokPreview(url);
  }
  async getFormats(url, options) {
    url = validateUrl(url);
    // MEGA shares are encrypted file transfers handled by the download engine,
    // not media pages; the message never repeats the link or its key.
    if (isMegaShare(url)) {
      const error = new Error(
        "This is a MEGA file link. Use Add download to download it.",
      );
      error.code = "MEGA_SHARE_NOT_MEDIA";
      throw error;
    }
    const resolution = this.providers.candidatesDetailed(url);
    const provider = resolution.candidates[0];
    if (!provider) {
      this.logger?.warn?.(
        "Media provider resolution failed",
        resolution.diagnostics,
      );
      if (redditPostId(url))
        throw new Error(
          "Open this Reddit post in a connected browser, play the video, then use the extension's Use this page action or select its detected DASH/HLS playlist.",
        );
      if (vimeoPageId(url))
        throw new Error(
          "Open this Vimeo video in a connected browser. Open its Download menu, then choose an offered file in the Downbound extension.",
        );
      const error = new Error(
        "Downbound has no media provider for this URL. Use a supported media page.",
      );
      error.code = "MEDIA_PROVIDER_UNAVAILABLE";
      throw error;
    }
    try {
      await this.providers.initialize(provider);
      if (typeof provider.getPlayback === "function") {
        const result = await this.runAnalysis(options, async (request) => {
          const capture = await provider.getPlayback(url, {
            getCapture: (pageUrl) => this.captured(pageUrl),
            waitForCapture: (pageUrl, signal) =>
              this.waitForCapture(pageUrl, signal),
            signal: request.signal,
          });
          return this.capturedFormats(url, capture);
        });
        this.providers.recordSuccess(provider.id);
        return result;
      }
    } catch (error) {
      this.providers.recordFailure(provider.id, error);
      throw error;
    }
    // One cancellable analysis spans every candidate, so cancelling the
    // request also stops later fallbacks. Each candidate runs at most once.
    const { selected, result, tools } = await this.runAnalysis(
      options,
      async (request) => {
        const failures = [];
        for (const candidate of resolution.candidates) {
          try {
            if (candidate !== provider)
              await this.providers.initialize(candidate);
            const output = await candidate.getFormats(url, request);
            request.signal?.throwIfAborted();
            return { selected: candidate, ...output };
          } catch (error) {
            this.providers.recordFailure(candidate.id, error);
            failures.push({ providerId: candidate.id, error });
            if (request.signal?.aborted) throw error;
            if (!fallbackEligible(error)) break;
          }
        }
        throw extractionFailure(failures);
      },
    );
    const analysisId = randomUUID();
    for (const [key, value] of this.analyses)
      if (Date.now() - value.createdAt > 30 * 60 * 1000)
        this.analyses.delete(key);
    this.analyses.set(analysisId, {
      ...result,
      originalUrl: url,
      providerId: selected.id,
      createdAt: Date.now(),
    });
    while (this.analyses.size > 20)
      this.analyses.delete(this.analyses.keys().next().value);
    this.providers.recordSuccess(selected.id);
    if (selected !== provider)
      this.logger?.info?.("Media extraction used a fallback provider", {
        ...resolution.diagnostics,
        selectedProviderId: selected.id,
      });
    return {
      ...result,
      formats: result.formats.map(({ transfer, ...format }) => format),
      analysisId,
      tools,
    };
  }
  waitForCapture(url, signal) {
    const key = captureKey(url);
    if (!key)
      return Promise.reject(
        new Error("A canonical social-media post URL is required."),
      );
    if (signal?.aborted)
      return Promise.reject(
        signal.reason || new Error("Media analysis was cancelled."),
      );
    return new Promise((resolve, reject) => {
      const waiters = this.captureWaiters.get(key) || new Set();
      this.captureWaiters.set(key, waiters);
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiters.delete(notify);
        if (!waiters.size) this.captureWaiters.delete(key);
        signal?.removeEventListener("abort", onAbort);
        callback(value);
      };
      const notify = (capture) => finish(resolve, capture);
      const onAbort = () =>
        finish(
          reject,
          signal.reason || new Error("Media analysis was cancelled."),
        );
      const timer = setTimeout(
        () =>
          finish(
            reject,
            new Error(
              "No active browser capture is available for this post. Play it in a connected browser, then retry.",
            ),
          ),
        this.captureWaitMs,
      );
      waiters.add(notify);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  async capturedFormats(url, capture) {
    if (
      !capture ||
      !["progressive", "hls", "dash"].includes(capture.sourceType)
    )
      throw new Error("The active browser video format is not supported.");
    const adaptive = capture.sourceType !== "progressive";
    const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const ffmpeg = adaptive
      ? await fs.access(path.join(this.binPath, ffmpegName)).then(
          () => true,
          () => false,
        )
      : false;
    const analysisId = randomUUID();
    const result = {
      title: capture.title,
      duration: capture.duration,
      live: false,
      extractor: capture.site,
      thumbnail: capture.thumbnailUrl || null,
      thumbnails: capture.thumbnailUrl
        ? [
            {
              id: "browser-poster",
              url: capture.thumbnailUrl,
              label:
                capture.width && capture.height
                  ? `${capture.width} × ${capture.height}`
                  : "Post poster",
              ext:
                new URL(capture.thumbnailUrl).pathname
                  .match(/\.([a-z0-9]+)$/i)?.[1]
                  ?.toLowerCase() || "jpg",
              httpHeaders: { Referer: capture.postUrl || url },
            },
          ]
        : [],
      subtitles: [],
      tags: [],
      description: "",
      formats: [
        {
          formatId: adaptive
            ? `browser-${capture.sourceType}`
            : "browser-playback",
          group: "video",
          hasVideo: true,
          audioUnknown: true,
          mergeAudio: false,
          hasAudio: false,
          requiresFfmpeg: adaptive,
          available: !adaptive || ffmpeg,
          ext: adaptive
            ? "mp4"
            : capture.type === "video/webm"
              ? "webm"
              : "mp4",
          width: adaptive ? null : capture.width,
          height: adaptive ? null : capture.height,
          quality: adaptive
            ? `Best available · ${capture.sourceType.toUpperCase()}`
            : capture.height
              ? `${capture.height}p · browser playback`
              : "Current browser playback",
          protocol: adaptive ? capture.sourceType : "https",
          filesize: Number(capture.estimatedSize) || 0,
        },
      ],
    };
    this.analyses.set(analysisId, {
      ...result,
      originalUrl: url,
      captureId: capture.id,
      createdAt: Date.now(),
    });
    while (this.analyses.size > 20)
      this.analyses.delete(this.analyses.keys().next().value);
    return { ...result, analysisId, tools: { ytdlp: false, ffmpeg } };
  }
  async runAnalysis(options, extract) {
    const requestId = options?.requestId;
    const controller = requestId ? new AbortController() : null;
    if (requestId) {
      this.cancelAnalysis(requestId);
      this.activeAnalyses.set(requestId, controller);
    }
    try {
      const signal =
        controller && options?.signal
          ? AbortSignal.any([controller.signal, options.signal])
          : controller?.signal || options?.signal;
      signal?.throwIfAborted();
      const result = await extract({
        ...options,
        ...(signal ? { signal } : {}),
      });
      signal?.throwIfAborted();
      return result;
    } finally {
      if (requestId && this.activeAnalyses.get(requestId) === controller)
        this.activeAnalyses.delete(requestId);
    }
  }
  cancelAnalysis(requestId) {
    if (typeof requestId !== "string" || requestId.length > 64) return false;
    const controller = this.activeAnalyses.get(requestId);
    if (!controller) return false;
    this.activeAnalyses.delete(requestId);
    controller.abort();
    return true;
  }
  async getPlaylist(url, options) {
    url = validateUrl(url);
    const provider = this.providers.resolve(url);
    if (provider?.id !== "youtube")
      throw new Error("Playlist extraction is available for YouTube only.");
    try {
      await this.providers.initialize(provider);
      const result = await this.runAnalysis(options, (request) =>
        provider.getPlaylist(url, request),
      );
      this.providers.recordSuccess(provider.id);
      return result;
    } catch (error) {
      this.providers.recordFailure(provider.id, error);
      throw error;
    }
  }
  providerStatus() {
    return this.providers.status().map((provider) => ({
      ...provider,
      update: this.providerUpdateManager?.status(provider.id) || {
        providerId: provider.id,
        installedVersion: provider.version,
        state: "unconfigured",
        availableVersion: null,
        stagedVersion: null,
        code: "PROVIDER_UPDATES_UNCONFIGURED",
        lastCheckedAt: null,
      },
    }));
  }
  // Readiness is separate from historical extraction success or failure.
  async checkProviderStatus({ browserConnected = false } = {}) {
    const tools = await this.ytdlp.availability();
    const checkedAt = Date.now();
    return this.providerStatus().map((provider) => {
      const { id, health } = provider;
      let state = "checked-on-use";
      if (["youtube", "public-media"].includes(id))
        state = tools.ytdlp ? "tools-ready" : "tools-required";
      else if (["tiktok", "instagram", "facebook"].includes(id))
        state = browserConnected
          ? "browser-connected"
          : "browser-session-required";
      else if (id === "reddit" && !tools.ffmpeg) state = "tools-required";
      if (
        ["incompatible", "disabled"].includes(health.state) ||
        ["CORE_VERSION_INVALID", "CORE_VERSION_TOO_OLD"].includes(health.code)
      )
        state = health.state;
      return { ...provider, readiness: { state, checkedAt } };
    });
  }
  analysis(analysisId) {
    const analysis = this.analyses.get(analysisId);
    if (!analysis || Date.now() - analysis.createdAt > 30 * 60 * 1000)
      throw new Error("This format list has expired. Analyze the URL again.");
    return analysis;
  }
  selection({
    analysisId,
    formatId,
    segment,
    exportOptions = {},
    audioFormatId,
    liveRecordingSeconds,
  }) {
    const analysis = this.analysis(analysisId);
    const format = analysis.formats.find(
      (value) => value.formatId === formatId,
    );
    if (!format) throw new Error("Choose an available video or audio format.");
    if (format.requiresDirectAnalysis)
      throw new Error(
        format.unavailableReason
          ? `This source is unavailable (${format.unavailableReason}). Analyze the HLS manifest directly to retry.`
          : "Analyze the HLS manifest directly before selecting this format.",
      );
    if (format.available === false)
      throw new Error(
        "FFmpeg is required to combine this browser-captured adaptive stream.",
      );
    if (format.transfer) {
      if (
        !analysis.directDownloadOnly ||
        segment ||
        audioFormatId ||
        exportOptions.subtitles
      )
        throw new Error(
          "This provider downloads original public media files without conversion or trimming.",
        );
      if (format.transfer.type === "universal-public-adaptive") {
        const {
          validatePublicUrl,
        } = require("../engine/public-transfer-policy");
        const url = validatePublicUrl(format.transfer.url, "universal-public");
        if (!["hls", "dash"].includes(format.transfer.sourceType))
          throw Error("Invalid public manifest selection.");
        // Context comes only from this stored analysed format, never the renderer.
        const {
          validateSourceContext,
          markAnalysedPlayback: mark,
        } = require("./source-context");
        const ctx = validateSourceContext(format.transfer.sourceContext, url);
        const sourceContext = ctx ? { sourceContext: { ...ctx } } : {};
        if (format.liveRecording) {
          if (
            format.transfer.sourceType !== "hls" ||
            ![60, 300, 900, 1800, 3600].includes(liveRecordingSeconds)
          )
            throw Error("Choose a valid recording duration.");
          return {
            playback: mark({
              url,
              postUrl: url,
              site: "universal",
              sourceType: "hls",
              mimeType: "video/mp4",
              filename: sanitizeFilename(format.transfer.filename),
              headers: {},
              liveRecordingSeconds,
              requirePlaybackAudio: true,
              ...sourceContext,
            }),
          };
        }
        if (liveRecordingSeconds !== undefined)
          throw Error("The selected format is not a live recording.");
        return {
          playback: mark({
            url,
            postUrl: url,
            site: "universal",
            sourceType: format.transfer.sourceType,
            mimeType: "video/mp4",
            filename: sanitizeFilename(format.transfer.filename),
            headers: {},
            ...sourceContext,
          }),
        };
      }
      if (format.transfer.type === "reddit-public-adaptive") {
        const identity = redditManifestIdentity(analysis.originalUrl);
        if (
          !identity ||
          identity.url !== format.transfer.url ||
          identity.sourceType !== format.transfer.sourceType
        )
          throw Error("Invalid Reddit media selection.");
        return {
          playback: {
            url: identity.url,
            postUrl: identity.url,
            site: "reddit",
            sourceType: identity.sourceType,
            mimeType: "video/mp4",
            filename: sanitizeFilename(format.transfer.filename),
            headers: {},
            ...(Number.isInteger(format.transfer.height)
              ? { redditQualityHeight: format.transfer.height }
              : {}),
            requirePlaybackAudio: format.hasAudio !== false,
          },
        };
      }
      return {
        directTransfer: {
          ...format.transfer,
          filename: sanitizeFilename(format.transfer.filename),
          sourcePage: analysis.originalUrl,
        },
      };
    }
    if (analysis.captureId) {
      if (segment || audioFormatId)
        throw new Error(
          "Browser playback downloads the complete original video.",
        );
      return {
        playback: this.capturedSelection(
          analysis.originalUrl,
          analysis.captureId,
        ),
      };
    }
    const providerRecording = format.providerLiveRecording === true;
    if (providerRecording) {
      if (
        !analysis.live ||
        !["twitch", "kick", "bigo"].includes(
          publicMediaSite(analysis.originalUrl),
        ) ||
        ![60, 300, 900, 1800, 3600].includes(liveRecordingSeconds) ||
        segment != null ||
        audioFormatId ||
        format.group !== "video" ||
        !format.hasVideo ||
        !format.hasAudio ||
        format.mergeAudio
      )
        throw Error(
          "Choose a supported recording duration and a combined video/audio format.",
        );
    } else if (liveRecordingSeconds !== undefined)
      throw Error("The selected format is not a bounded live recording.");
    let validatedSegment = null;
    if (segment != null) {
      if (format.group !== "video" || format.hasVideo === false)
        throw new Error("Segments are available for video formats only.");
      if (analysis.live || !Number.isFinite(analysis.duration))
        throw new Error("A reliable duration is required to select a segment.");
      const start = Number(segment.start);
      const end = Number(segment.end);
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end > analysis.duration ||
        end - start < 0.001
      )
        throw new Error(
          "Choose a valid video segment with a positive duration.",
        );
      validatedSegment =
        start <= 0 && end >= analysis.duration ? null : { start, end };
    }
    const audio = audioFormatId
      ? analysis.formats.find(
          (value) =>
            value.formatId === audioFormatId && value.group === "audio",
        )
      : null;
    if (audioFormatId && !audio)
      throw new Error("Choose an available audio track.");
    const estimateFormatSize = (value) => {
      const known = Number(value?.filesize) || 0;
      if (known > 0)
        return { bytes: known, approximate: value.approximateSize === true };
      const bitrate = Number(value?.bitrate) || 0;
      const duration = Number(analysis.duration) || 0;
      if (bitrate <= 0 || duration <= 0) return { bytes: 0, approximate: true };
      const bytes = Math.round((bitrate * 1000 * duration) / 8);
      return {
        bytes: Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0,
        approximate: true,
      };
    };
    const formatEstimate = estimateFormatSize(format);
    const audioEstimate = estimateFormatSize(audio);
    let estimatedTotalSize = format.mergeAudio
      ? audio && formatEstimate.bytes && audioEstimate.bytes
        ? formatEstimate.bytes + audioEstimate.bytes
        : 0
      : formatEstimate.bytes;
    if (estimatedTotalSize && validatedSegment && analysis.duration > 0)
      estimatedTotalSize = Math.max(
        1,
        Math.round(
          (estimatedTotalSize *
            (validatedSegment.end - validatedSegment.start)) /
            analysis.duration,
        ),
      );
    const mode = exportOptions.mode || "precise";
    const container = exportOptions.container || "mkv";
    const quality = exportOptions.quality || "high";
    if (
      !["fast", "precise"].includes(mode) ||
      !["mkv", "mp4"].includes(container) ||
      !["high", "balanced", "small"].includes(quality)
    )
      throw new Error("Unsupported export options.");
    let requestedContainer = format.ext;
    if (
      format.mergeAudio &&
      !(
        (format.ext === "mp4" && audio?.ext === "m4a") ||
        (format.ext === "webm" && audio?.ext === "webm")
      )
    )
      requestedContainer = null;
    return {
      url: analysis.originalUrl,
      posterUrl: analysis.thumbnail,
      media: {
        type: "video",
        title: analysis.title,
        duration:
          Number.isFinite(Number(analysis.duration)) &&
          Number(analysis.duration) > 0
            ? Number(analysis.duration)
            : null,
        formatId: format.formatId,
        formatHeight: Number(format.height) || null,
        mergeAudio: format.mergeAudio,
        live: analysis.live,
        ...(providerRecording
          ? { recordingSeconds: liveRecordingSeconds }
          : {}),
        audioOnly: format.group === "audio",
        ext: format.ext,
        requestedContainer: validatedSegment ? container : requestedContainer,
        videoCodec: format.vcodec || null,
        audioCodec: audio?.acodec || format.acodec || null,
        quality: format.quality,
        estimatedTotalSize,
        estimatedSizeApproximate:
          formatEstimate.approximate ||
          (format.mergeAudio && audioEstimate.approximate) ||
          !!format.mergeAudio ||
          !!validatedSegment,
        audioUnknown: format.audioUnknown,
        segment: validatedSegment,
        seekableSection:
          String(analysis.extractor).toLowerCase() === "youtube" &&
          /^https?$/.test(format.protocol || "") &&
          (!audio || /^https?$/.test(audio.protocol || "")),
        audioFormatId: audio?.formatId,
        exportOptions: {
          mode,
          container,
          quality,
          audio: exportOptions.audio === "none" ? "none" : "all",
          subtitles: exportOptions.subtitles === true,
        },
      },
    };
  }
  subtitleSelection({ analysisId, languageId, format }) {
    const analysis = this.analysis(analysisId);
    const subtitle = analysis.subtitles.find((item) => item.id === languageId);
    if (!subtitle) throw new Error("Choose an available subtitle language.");
    if (!["srt", "vtt", "txt"].includes(format))
      throw new Error("Choose SRT, VTT or TXT subtitles.");
    return {
      url: analysis.originalUrl,
      media: {
        type: "subtitle",
        title: analysis.title,
        ext: format,
        requestedContainer: format,
        quality: `${subtitle.language} · ${format.toUpperCase()}`,
        subtitle: {
          language: subtitle.language,
          automatic: subtitle.automatic,
          format,
          sourceFormats: subtitle.formats,
          ...(Object.keys(subtitle.sources || {}).length
            ? { sources: subtitle.sources }
            : {}),
        },
      },
    };
  }
  thumbnailSelection({ analysisId, thumbnailId }) {
    const analysis = this.analysis(analysisId);
    const thumbnail = analysis.thumbnails.find(
      (item) => item.id === thumbnailId,
    );
    if (!thumbnail) throw new Error("Choose an available thumbnail image.");
    const hostname = new URL(analysis.originalUrl).hostname.toLowerCase();
    const isFacebook =
      hostname === "facebook.com" ||
      hostname.endsWith(".facebook.com") ||
      hostname === "fb.watch";
    const isSocialVideo =
      isFacebook ||
      ["instagram", "tiktok"].includes(socialSite(analysis.originalUrl));
    const sourceTitle = String(analysis.title || "video");
    const cleanedTitle = isFacebook
      ? sourceTitle.replace(
          /^\s*[\d,.]+\s*[KMB]?\s+views?\s*[·•]\s*[\d,.]+\s*[KMB]?\s+reactions?\s*\|\s*/i,
          "",
        )
      : sourceTitle;
    const characters = Array.from(sanitizeFilename(cleanedTitle));
    const titleLimit = isSocialVideo ? 24 : 48;
    let filenameTitle = characters.slice(0, titleLimit).join("");
    if (characters.length > titleLimit) {
      filenameTitle = filenameTitle
        .replace(/\s+\S*$/u, "")
        .replace(/[. ]+$/, "");
      if (filenameTitle) filenameTitle += "…";
    }
    if (!filenameTitle) filenameTitle = isFacebook ? "Facebook video" : "video";
    const label = Array.from(sanitizeFilename(thumbnail.label || "thumbnail"))
      .slice(0, 24)
      .join("");
    return {
      url: thumbnail.url,
      filename: `${filenameTitle} [${label}].${thumbnail.ext}`,
      headers: thumbnail.httpHeaders,
    };
  }
  inspect(details) {
    return this.sniffer.inspect(details);
  }
}
module.exports = { MediaDetector };
