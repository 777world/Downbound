const { createHash, randomUUID } = require("node:crypto");
const { isIP } = require("node:net");
const { canonicalTikTokPost } = require("./TikTokPreview");
const {
  matchesTikTokPlayback,
  postLink,
  socialSite,
  validatePlaybackSelection,
} = require("../../extension/social-links");
const { representationChecksum } = require("../engine/transfer-integrity");

// Playback URLs are signed and short lived. Keep them only in a bounded
// in-memory cache; the renderer receives identifiers and descriptive metadata.
const CAPTURE_AGE_MS = 3 * 60 * 1000;
const MAX_POSTS = 40;

function safeStream(raw) {
  if (typeof raw !== "string" || raw.length > 8192) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      isIP(host) ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.indexOf(".") === -1
    )
      return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function resourceExtension(url, sourceType) {
  if (sourceType === "hls" || sourceType === "dash") return "mp4";
  const ext = new URL(url).pathname
    .match(/\.([a-z0-9]+)$/i)?.[1]
    ?.toLowerCase();
  return ["mp4", "m4v", "webm", "mov"].includes(ext) ? ext : "mp4";
}

function safeResponseMetadata(value, streamUrl, capturedAt) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const statusCode = Number(value.statusCode);
  const totalSize = Number(value.totalSize);
  const observedAt = Number(value.observedAt);
  if (
    Number.isSafeInteger(observedAt) &&
    (observedAt > capturedAt + 5000 || capturedAt - observedAt > CAPTURE_AGE_MS)
  )
    return null;
  if (
    ![200, 206].includes(statusCode) ||
    !Number.isSafeInteger(totalSize) ||
    totalSize < 0
  )
    return null;
  const rangeObserved = value.rangeObserved === true;
  const acceptRanges = value.acceptRanges === true;
  if (
    (statusCode === 206 && (!rangeObserved || totalSize <= 0)) ||
    (rangeObserved && statusCode !== 206)
  )
    return null;
  const etag =
    typeof value.etag === "string" && /^"[^"\x00-\x20\x7f]*"$/.test(value.etag)
      ? value.etag
      : null;
  const safeHeader = (raw, max) =>
    typeof raw === "string" && raw.length <= max && !/[\r\n\0]/.test(raw)
      ? raw
      : "";
  const integrityHeaders = {
    "repr-digest": safeHeader(value.representationDigest, 512),
    "content-digest": safeHeader(value.contentDigest, 512),
    digest: safeHeader(value.digest, 512),
    "x-checksum-sha256": safeHeader(value.checksum, 128),
  };
  const sha256 = representationChecksum(integrityHeaders, statusCode);
  return {
    resourceHash: createHash("sha256").update(streamUrl).digest("hex"),
    capturedAt: Number.isSafeInteger(observedAt) ? observedAt : capturedAt,
    statusCode,
    totalSize,
    acceptRanges,
    rangeObserved,
    rangeSupported: rangeObserved && acceptRanges,
    etag,
    sha256,
    lastModified: safeHeader(value.lastModified, 128),
  };
}

class PlaybackCapture {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.posts = new Map();
  }
  sweep() {
    const cutoff = this.now() - CAPTURE_AGE_MS;
    for (const [post, entry] of this.posts)
      if (entry.time <= cutoff) this.posts.delete(post);
    while (this.posts.size > MAX_POSTS)
      this.posts.delete(this.posts.keys().next().value);
  }
  record(input = {}) {
    const { captureBinding, source } = input;
    let selection;
    const legacy = captureBinding === "tiktok-post-v1";

    // Keep the already-authenticated v1 TikTok event working for an installed
    // extension that has not yet updated. New social captures use the stricter
    // cross-platform selection contract below.
    if (captureBinding === "tiktok-post-v1") {
      const postUrl = canonicalTikTokPost(input.pageUrl);
      const url = safeStream(input.url);
      const type = String(input.mimeType || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (
        !postUrl ||
        !url ||
        matchesTikTokPlayback(url, postUrl) === false ||
        !["video/mp4", "video/webm", "video/quicktime"].includes(type) ||
        typeof source !== "string" ||
        source.length > 32
      )
        return null;
      selection = {
        captureBinding,
        captureId: input.captureId || randomUUID(),
        site: "tiktok",
        postUrl,
        streamUrl: url,
        sourceType: "progressive",
        mimeType: type,
        width: null,
        height: null,
        duration: null,
        title: input.title,
        active: true,
      };
    } else {
      selection = validatePlaybackSelection(
        { ...input, active: true },
        input.pageUrl || input.postUrl,
      );
      if (!selection || typeof source !== "string" || source.length > 32)
        return null;
    }

    this.sweep();
    const current = this.posts.get(selection.postUrl);
    if (
      legacy &&
      !input.captureId &&
      current?.url === selection.streamUrl &&
      current.source === source
    )
      selection.captureId = current.captureId;
    const headers = {};
    for (const [rawName, rawValue] of Object.entries(input.headers || {})) {
      const name = rawName.toLowerCase();
      if (!["accept", "cookie", "referer", "user-agent"].includes(name))
        continue;
      if (
        typeof rawValue !== "string" ||
        rawValue.length > 16384 ||
        /[\r\n\0]/.test(rawValue)
      )
        continue;
      headers[
        {
          accept: "Accept",
          cookie: "Cookie",
          referer: "Referer",
          "user-agent": "User-Agent",
        }[name]
      ] = rawValue;
    }
    const priorResponseMetadata =
      current?.url === selection.streamUrl && current.responseMetadata
        ? {
            ...current.responseMetadata,
            observedAt: current.responseMetadata.capturedAt,
          }
        : undefined;
    const responseMetadata = safeResponseMetadata(
      input.responseMetadata ?? priorResponseMetadata,
      selection.streamUrl,
      this.now(),
    );
    const entry = {
      id: selection.captureId,
      captureId: selection.captureId,
      postUrl: selection.postUrl,
      site: selection.site,
      url: selection.streamUrl,
      audioStreamUrl: selection.audioStreamUrl,
      requirePlaybackAudio: selection.requirePlaybackAudio,
      sourceType: selection.sourceType,
      type: selection.mimeType,
      width: selection.width,
      height: selection.height,
      duration: selection.duration,
      thumbnailUrl: selection.thumbnailUrl || null,
      source,
      browserTabId: Number.isInteger(input.tabId) ? input.tabId : null,
      frameId: Number.isInteger(input.frameId) ? input.frameId : 0,
      extensionProtocol: Number.isInteger(input.extensionProtocol)
        ? input.extensionProtocol
        : 2,
      legacy,
      headers,
      responseMetadata,
      title: String(
        selection.title || current?.title || `${selection.site} video`,
      ).slice(0, 160),
      time: this.now(),
    };
    this.posts.delete(entry.postUrl);
    this.posts.set(entry.postUrl, entry);
    this.sweep();
    return this.public(entry);
  }
  public(entry) {
    return {
      id: entry.id,
      captureId: entry.captureId,
      postUrl: entry.postUrl,
      site: entry.site,
      sourceType: entry.sourceType,
      type: entry.type,
      width: entry.width,
      height: entry.height,
      duration: entry.duration,
      thumbnailUrl: entry.thumbnailUrl,
      estimatedSize: entry.responseMetadata?.totalSize || 0,
      rangeSupported: entry.responseMetadata?.rangeSupported === true,
      extensionProtocol: entry.extensionProtocol,
      title: entry.title,
      observedAt: entry.time,
      label: "Current browser playback",
    };
  }
  find(pageUrl) {
    this.sweep();
    const postUrl = postLink(pageUrl, pageUrl) || canonicalTikTokPost(pageUrl);
    const entry = postUrl && this.posts.get(postUrl);
    return entry ? this.public(entry) : null;
  }
  resolve(pageUrl, id, source) {
    this.sweep();
    const postUrl = postLink(pageUrl, pageUrl) || canonicalTikTokPost(pageUrl);
    const entry = postUrl && this.posts.get(postUrl);
    if (!entry || entry.id !== id || (source && entry.source !== source))
      throw new Error(
        "The browser playback capture expired or changed. Play the video again or use Media Studio.",
      );
    const videoId =
      entry.postUrl.match(/\/video\/(\d+)$/)?.[1] ||
      new URL(entry.postUrl).searchParams.get("v") ||
      entry.postUrl.match(/\/(?:reel|reels?|p|tv)\/([\w-]+)\/?$/)?.[1] ||
      "video";
    const ext = resourceExtension(entry.url, entry.sourceType);
    const siteLabel = {
      tiktok: "TikTok",
      instagram: "Instagram",
      facebook: "Facebook",
    }[entry.site];
    return {
      captureId: entry.captureId,
      postUrl: entry.postUrl,
      site: entry.site,
      sourceType: entry.sourceType,
      mimeType: entry.type,
      width: entry.width,
      height: entry.height,
      duration: entry.duration,
      responseMetadata: entry.responseMetadata,
      url: entry.url,
      audioStreamUrl: entry.audioStreamUrl,
      ...(typeof entry.requirePlaybackAudio === "boolean" ? { requirePlaybackAudio: entry.requirePlaybackAudio } : {}),
      title: entry.title,
      filename: `${siteLabel}-${videoId}.${ext}`,
      headers: {
        Accept: "*/*",
        ...(entry.headers || {}),
        Referer:
          entry.headers?.Referer ||
          (entry.legacy ? "https://www.tiktok.com/" : entry.postUrl),
      },
    };
  }
  close() {
    this.posts.clear();
  }
}

module.exports = {
  PlaybackCapture,
  safeStream,
  safeResponseMetadata,
  CAPTURE_AGE_MS,
};
