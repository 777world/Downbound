const { isSensitiveHeader } = require("../utils/sensitive-headers");
const { validatePublicUrl, validatePublicHeaders } = require("./public-transfer-policy");
const { ACTIVE, isWithinSchedule } = require("./DownloadManagerShared");
const persistenceMethods = require("./DownloadPersistence");
const sessionMethods = require("./DownloadSessions");
const queueMethods = require("./DownloadQueue");
const { EventEmitter } = require("node:events");
const { DEFAULT_QUEUE_ID } = require("../database/download-queues-repo");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs/promises");
const { sftpSource, validateSftpAuth } = require("./sftp-session");
const { mirrorPlan } = require("./mirror-plan");
const { isMegaShare, canonicalMegaUrl, splitMegaKey, redactMegaKey } = require("./mega-links");
const { createRequestIdentity } = require("./request-identity");
const { normalizeCookieJar } = require("./cookie-jar");
const loadMegaShare = (...args) => require("./MegaDownloader").loadMegaShare(...args);
const {
  validateUrl,
  validateDownloadUrl,
  validateHeaders,
  sanitizeFilename,
  getFilenameFromURL,
  categoryFor,
} = require("./utils");

const PRIORITIES = new Map([
  ["low", -1],
  ["normal", 0],
  ["high", 1],
]);
const MAX_TORRENT_METADATA_BYTES = 16 * 1024 * 1024;
const MAX_TORRENT_BASE64_CHARS = Math.ceil(MAX_TORRENT_METADATA_BYTES / 3) * 4;

function mediaDuplicateKey(media) {
  if (!media) return null;
  const { requestedContainer, videoCodec, audioCodec, ...selection } = media;
  if (selection.type === "subtitle") delete selection.ext;
  for (const flag of [
    "mergeAudio",
    "live",
    "audioOnly",
    "audioUnknown",
    "seekableSection",
  ]) {
    if (selection[flag] === false) delete selection[flag];
  }
  return JSON.stringify(selection);
}
function safePlaybackMetadata(value, playbackUrl) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const resourceHash = createHash("sha256").update(playbackUrl).digest("hex");
  const capturedAt = Number(value.capturedAt);
  const statusCode = Number(value.statusCode);
  const totalSize = Number(value.totalSize);
  if (
    value.resourceHash !== resourceHash ||
    !Number.isSafeInteger(capturedAt) ||
    capturedAt > Date.now() + 5000 ||
    ![200, 206].includes(statusCode) ||
    !Number.isSafeInteger(totalSize) ||
    totalSize < 0
  ) return undefined;
  const etag = typeof value.etag === "string" &&
    /^"[^"\x00-\x20\x7f]*"$/.test(value.etag)
    ? value.etag
    : null;
  const sha256 = typeof value.sha256 === "string" &&
    /^[a-f0-9]{64}$/i.test(value.sha256)
    ? value.sha256.toLowerCase()
    : null;
  const acceptRanges = value.acceptRanges === true;
  const rangeObserved = statusCode === 206 && value.rangeObserved === true && totalSize > 0;
  if (statusCode === 206 && !rangeObserved) return undefined;
  const lastModified = typeof value.lastModified === "string" &&
    value.lastModified.length <= 128 && !/[\r\n\0]/.test(value.lastModified)
    ? value.lastModified
    : "";
  return {
    resourceHash,
    capturedAt,
    statusCode,
    totalSize,
    acceptRanges,
    rangeObserved,
    rangeSupported: rangeObserved && acceptRanges,
    etag,
    sha256,
    lastModified,
  };
}
// External posters are only visual hints; never pass cookies or privileged
// headers to renderer images. The completed file gets its own local preview.
function safePoster(raw) {
  if (typeof raw !== "string" || raw.length > 2048) return undefined;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hostname === "localhost" ||
      url.hostname.endsWith(".local")
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
class DownloadManager extends EventEmitter {
  constructor({
    settings = {},
    downloadsRepo,
    downloadTagsRepo = null,
    downloadQueuesRepo = null,
    tempPath = null,
    engineFactory,
    sessionVault = null,
    megaKeyVault = null,
    loadMega = loadMegaShare,
    onProgress = () => {},
    onStatusChange = () => {},
    onComplete = () => {},
    onError = () => {},
  } = {}) {
    super();
    Object.assign(this, {
      settings,
      repo: downloadsRepo,
      downloadTagsRepo,
      downloadQueuesRepo,
      tempPath,
      engineFactory,
      sessionVault,
      megaKeyVault,
      loadMega,
      onProgress,
      onStatusChange,
      onComplete,
      onError,
    });
    this.globalSpeedLimit = settings.speedLimit || 0;
    this.items = new Map();
    this.queueConfigs = new Map((downloadQueuesRepo?.list() || []).map((queue) => [queue.id, queue]));
    if (!this.queueConfigs.has(DEFAULT_QUEUE_ID)) this.queueConfigs.set(DEFAULT_QUEUE_ID, { id: DEFAULT_QUEUE_ID, settings: {}, paused: false });
    this.rememberedSessions = new Set();
    this.sftpAuths = new Map();
    this.megaKeys = new Map();
    // Browser cookies for a live job only; never persisted or logged.
    this.cookieJars = new Map();
    this.megaVaulted = new Set();
    this.running = new Map();
    this.pausedEngines = new Map();
    this.queue = [];
    this.queueSequence = 0;
    this.retryTimers = new Map();
    this.pendingProgress = new Map();
    this.progressDirty = new Set();
    this.progressTimer = null;
    this.persistenceTimer = null;
    this.scheduleTimer = null;
    this.stopped = false;
    this.bulkPauseInProgress = false;
    this.reservationQueue = Promise.resolve();
  }
  snapshot() {
    // Activity consumers do not need a fully materialized public history.
    this.emit("activity");
    if (this.listenerCount("changed")) this.emit("changed", this.getAll());
  }
  async addDownload(input) {
    if (!input?.url) throw new Error("A download URL is required.");
    const url = canonicalMegaUrl(validateDownloadUrl(input.url));
    if (input.networkPolicy !== undefined) validatePublicUrl(url, input.networkPolicy);
    if (isMegaShare(url) && (input.mirrorUrls !== undefined || input.expectedSha256 !== undefined))
      throw new Error("MEGA shares do not support checksum-bound mirrors.");
    if (!isMegaShare(url))
      return this.add({ ...input, url, kind: "file" });
    const { isMegaFolderShare, listMegaFiles, megaChildLink } = require("./MegaDownloader");
    if (!isMegaFolderShare(url)) {
      const share = splitMegaKey(url);
      const waiting = share && !input.privateSession
        ? await this.attachMegaKey(share.publicUrl, share.key)
        : null;
      return waiting || this.add({ ...input, url, kind: "file" });
    }
    if (input.browserTransferId || input.privateSession)
      throw new Error("Open the MEGA folder in Downbound to queue its files.");
    const queueId = input.queueId || DEFAULT_QUEUE_ID;
    if (!this.queueConfigs.has(queueId))
      throw new Error("Choose an available download queue.");
    const queueSettings = this.queueSettingsFor(queueId);
    const timeout = (queueSettings.requestTimeoutSeconds || 30) * 1000;
    const root = await this.loadMega(
      url,
      AbortSignal.timeout(timeout),
      timeout,
    );
    const files = listMegaFiles(root);
    if (!files.length)
      throw new Error("The MEGA folder contains no downloadable files.");
    const byUrl = new Map(
      [...this.items.values()]
        .filter((item) => !["failed", "cancelled"].includes(item.status))
        .map((item) => [splitMegaKey(item.url)?.publicUrl || item.url, item.id]),
    );
    let firstId;
    for (const { node, folders } of files) {
      const keyedChild = megaChildLink(url, node);
      const childShare = splitMegaKey(keyedChild);
      const child = childShare?.publicUrl || keyedChild;
      if (childShare && byUrl.has(child))
        await this.attachMegaKey(child, childShare.key);
      const parent = path.join(
        input.savePath || queueSettings.defaultDownloadPath,
        ...folders,
      );
      const id =
        byUrl.get(child) ||
        (await this.add({
          url: keyedChild,
          savePath: parent,
          filename: node.name,
          startImmediately: input.startImmediately,
          queueId,
          kind: "file",
        }));
      firstId ??= id;
    }
    return firstId;
  }
  async addMedia(input) {
    return this.add({ ...input, kind: "media" });
  }
  async addTorrent(input) {
    return this.add({ ...input, url: input.torrent, kind: "torrent" });
  }
  async add(input) {
    if (!input?.url) throw new Error("A download URL is required.");
    const playbackUrl = input.playbackUrl
      ? validateUrl(input.playbackUrl, ["http:", "https:", "ftp:", "ftps:"])
      : undefined;
    const playbackMetadata = playbackUrl
      ? safePlaybackMetadata(input.playbackMetadata, playbackUrl)
      : undefined;
    if (input.playbackRequired && !playbackUrl)
      throw new Error("The captured browser playback is unavailable. Play the video again and retry from the overlay.");

    if (input.requirePlaybackAudio !== undefined && (typeof input.requirePlaybackAudio !== "boolean" || !playbackUrl || input.playbackRequired !== true))
      throw new Error("Audio verification requires a resolved browser playback.");
    const playbackSourceType = input.playbackSourceType;
    if(input.liveRecordingSeconds!==undefined&&(![60,300,900,1800,3600].includes(input.liveRecordingSeconds)||input.playbackSite!=="universal"||playbackSourceType!=="hls"||input.expectedPlanHash||!input.playbackRequired||input.requirePlaybackAudio!==true))throw Error("Invalid bounded live recording selection.");
    const liveVariantUrl = input.liveVariantUrl
      ? validatePublicUrl(input.liveVariantUrl, "universal-public")
      : undefined;
    const liveAudioUrl = input.liveAudioUrl
      ? validatePublicUrl(input.liveAudioUrl, "universal-public")
      : undefined;
    if (
      ((liveVariantUrl || liveAudioUrl) && input.liveRecordingSeconds === undefined) ||
      (liveAudioUrl && !liveVariantUrl) ||
      [liveVariantUrl, liveAudioUrl].filter(Boolean).some(
        (value) => new URL(value).origin !== new URL(playbackUrl).origin,
      )
    )
      throw Error("The selected live rendition must belong to the bounded public HLS manifest.");
    if(input.expectedPlanHash!==undefined&&(input.playbackSite!=="universal"||typeof input.expectedPlanHash!=="string"||!/^[a-f0-9]{64}$/.test(input.expectedPlanHash)))throw Error("Invalid player plan binding.");
    if(input.redditQualityHeight!==undefined){const identity=require("../../shared/link-intake.mjs").redditManifestIdentity(playbackUrl);if(input.playbackSite!=="reddit"||!identity||identity.sourceType!==playbackSourceType||!Number.isInteger(input.redditQualityHeight)||input.redditQualityHeight<1||input.redditQualityHeight>8192)throw Error("Invalid Reddit quality selection.");}
    if(input.playbackSite==="universal"){
      if(!playbackUrl||input.playbackRequired!==true||!["hls","dash"].includes(playbackSourceType)||input.privateSession||input.playbackAudioUrl||input.playbackMetadata)throw Error("Invalid public adaptive selection.");
      if(validatePublicUrl(input.url,"universal-public")!==validatePublicUrl(playbackUrl,"universal-public"))throw Error("Public manifest identity changed.");
      validatePublicHeaders(validateHeaders(input.headers));
    }
    // Only an in-process context produced from a stored analysis is accepted;
    // anything arriving via IPC, remote control or the browser is rejected.
    let sourceContext;
    if(input.sourceContext!==undefined){
      const {isAnalysedContext,validateSourceContext}=require("../media/source-context");
      if(input.playbackSite!=="universal"||!isAnalysedContext(input.sourceContext))throw Error("Invalid media source context.");
      sourceContext={...validateSourceContext(input.sourceContext,playbackUrl)};
    }
    const playbackAudioUrl = input.playbackAudioUrl
      ? validateUrl(input.playbackAudioUrl, ["http:", "https:", "ftp:", "ftps:"])
      : undefined;
    if (playbackAudioUrl && (playbackSourceType !== "dash" ||
        !["facebook", "instagram"].includes(input.playbackSite)))
      throw new Error("The separate audio capture is invalid.");
    if (
      playbackSourceType !== undefined &&
      (!playbackUrl || !["hls", "dash"].includes(playbackSourceType))
    )
      throw new Error("The adaptive browser playback selection is invalid.");
    const priority =
      input.priority === undefined ? 0 : PRIORITIES.get(input.priority);
    if (priority === undefined) throw new Error("Invalid queue priority.");
    let url =
      input.kind === "torrent"
        ? String(input.url).trim()
        : input.kind === "file"
          ? validateDownloadUrl(input.url)
          : validateUrl(input.url);
    // Only the keyless MEGA link is kept on the item; the key stays in memory.
    const megaShare = input.kind === "file" ? splitMegaKey(url) : null;
    if (megaShare) url = megaShare.publicUrl;
    const mirrors = mirrorPlan(url, input);
    const isSftp = /^sftp:/i.test(url);
    let sftpAuth;
    if (isSftp) {
      if (input.kind !== "file" || playbackUrl || input.browserPayloadFile ||
          input.browserTransferId || input.browserSource || input.networkPolicy !== undefined ||
          Object.keys(input.headers || {}).length)
        throw new Error("SFTP requires a direct authenticated file download.");
      sftpSource(url);
      validateSftpAuth(input.sftpAuth);
      const { username, password, hostFingerprint } = input.sftpAuth;
      sftpAuth = { username, password, hostFingerprint };
    } else if (input.sftpAuth !== undefined) throw new Error("SFTP credentials require an SFTP file URL.");
    if (input.kind === "torrent" && !url.startsWith("magnet:?")) {
      const remoteTorrent =
        /^https?:\/\//i.test(url) && /\.torrent(?:$|[?#])/i.test(url);
      if (!remoteTorrent && !path.isAbsolute(url))
        throw new Error(
          "Choose a .torrent file, a .torrent link, or paste a magnet link.",
        );
      if (remoteTorrent) validateUrl(url);
    }
    const mediaKey = mediaDuplicateKey(input.media);
    const duplicate = [...this.items.values()].find(
      (other) =>
        !["cancelled", "failed"].includes(other.status) &&
        other.url === url &&
        Boolean(other.privateSession) === (input.privateSession === true) &&
        other.kind === (input.kind || "file") &&
        mediaDuplicateKey(other.media) === mediaKey,
    );
    if (duplicate && !input.allowDuplicate)
      throw new Error(
        "This download is already in your library. Open its details to resume or retry it.",
      );
    const queueId = input.queueId || DEFAULT_QUEUE_ID;
    if (!this.queueConfigs.has(queueId))
      throw new Error("Choose an available download queue.");
    const queueSettings = this.queueSettingsFor(queueId);
    const destinationExplicit = Boolean(input.savePath);
    const routeByFinalFilename =
      (input.kind === "file" || !input.kind) && !destinationExplicit;
    const destination = this.previewDestination(input, queueSettings);
    const savePath = destination.folder;
    if (
      !routeByFinalFilename &&
      !input.savePath &&
      (destination.rule || queueSettings.organizeByType)
    )
      input.savePath = savePath;
    if (!savePath || !path.isAbsolute(savePath))
      throw new Error("Choose a valid absolute destination folder.");
    if (!routeByFinalFilename) {
      await fs.mkdir(savePath, { recursive: true });
      await fs.access(savePath, fs.constants.W_OK);
    }
    if (
      input.kind === "media" &&
      queueSettings.organizeByType &&
      !input.savePath
    ) {
      input.savePath = path.join(
        savePath,
        input.media.type === "subtitle"
          ? "Subtitles"
          : input.media.audioOnly
            ? "Audio"
            : "Video",
      );
      await fs.mkdir(input.savePath, { recursive: true });
    }
    if (
      input.browserPayloadSha256 !== undefined &&
      (typeof input.browserPayloadSha256 !== "string" ||
        !/^[a-f0-9]{64}$/i.test(input.browserPayloadSha256))
    )
      throw new Error("The browser payload checksum is invalid.");
    if (
      input.mimeType !== undefined &&
      (typeof input.mimeType !== "string" ||
        input.mimeType.length > 160 ||
        /[\r\n\0]/.test(input.mimeType))
    )
      throw new Error("The browser payload MIME type is invalid.");
    const requestHeaders = validateHeaders(input.headers);
    if(input.networkPolicy==="debrid-private" && (input.privateSession!==true || !Number.isSafeInteger(input.debridExpectedSize)||input.debridExpectedSize<=0 || input.mirrorUrls!==undefined || input.expectedSha256!==undefined))throw Error("Debrid requires a private, size-checked transfer.");
    if(input.networkPolicy!=="debrid-private"&&input.debridExpectedSize!==undefined)throw Error("Unexpected Debrid file size.");
    if (input.networkPolicy !== undefined) {
      if (input.kind !== "file" || playbackUrl || input.browserPayloadFile ||
          input.playbackSourceType || (input.privateSession&&input.networkPolicy!=="debrid-private"))
        throw new Error("Public provider policy requires an ordinary direct file download.");
      validatePublicUrl(url, input.networkPolicy);
      validatePublicHeaders(requestHeaders);
    }
    const sessionHeaders = Object.fromEntries(
      Object.entries(requestHeaders).filter(([key]) => isSensitiveHeader(key)),
    );
    const safeHeaders = Object.fromEntries(
      Object.entries(requestHeaders).filter(([key]) => !isSensitiveHeader(key)),
    );
    const id = randomUUID();
    let browserPayloadPath;
    if (input.browserPayloadFile) {
      const dir = path.join(this.tempPath, id);
      await fs.mkdir(dir, { recursive: true });
      browserPayloadPath = path.join(dir, "browser-payload");
      await fs.rename(input.browserPayloadFile, browserPayloadPath);
    }
    let torrentMetadataPath;
    if (input.kind === "torrent" && input.torrentFileBase64) {
      if (
        typeof input.torrentFileBase64 !== "string" ||
        input.torrentFileBase64.length > MAX_TORRENT_BASE64_CHARS ||
        input.torrentFileBase64.length % 4 !== 0
      )
        throw new Error(
          "Torrent metadata is invalid or exceeds the 16 MB limit.",
        );
      const data = Buffer.from(input.torrentFileBase64, "base64");
      if (
        !data.length ||
        data.length > MAX_TORRENT_METADATA_BYTES ||
        data.toString("base64") !== input.torrentFileBase64
      )
        throw new Error(
          "Torrent metadata is invalid or exceeds the 16 MB limit.",
        );
      const parseTorrent = (await import("parse-torrent")).default;
      const parsed = await parseTorrent(data);
      if (
        input.infoHash &&
        parsed.infoHash?.toLowerCase() !== String(input.infoHash).toLowerCase()
      )
        throw new Error(
          "Torrent metadata does not match the selected torrent.",
        );
      const workPath = this.tempPath
        ? path.join(this.tempPath, id)
        : path.join(savePath, ".downbound-torrent", id);
      await fs.mkdir(workPath, { recursive: true });
      torrentMetadataPath = path.join(workPath, "source.torrent");
      await fs.writeFile(torrentMetadataPath, data, { flag: "wx" });
    }
    const item = {
      id,
      url,
      filename: input.filename
        ? sanitizeFilename(input.filename)
        : input.kind === "torrent"
          ? input.torrentName
            ? sanitizeFilename(input.torrentName)
            : "Waiting for torrent metadata"
          : getFilenameFromURL(url) || "download",
      filenameExplicit: !!input.filename,
      savePath: input.savePath || savePath,
      destinationExplicit,
      destinationPolicy: destinationExplicit ? undefined : { queueManaged: true },
      status:
        input.startImmediately === undefined
          ? this.settings.autoStartDownloads === false
            ? "paused"
            : "queued"
          : input.startImmediately
            ? "queued"
            : "paused",
      totalSize: 0,
      downloadedSize: 0,
      speed: 0,
      eta: null,
      priority,
      queueOrder: this.allocateQueueOrder(),
      downloadSpeedLimit: 0,
      attempt: 0,
      createdAt: new Date().toISOString(),
      kind: input.kind || "file",
      networkPolicy: input.networkPolicy,
      ...(input.networkPolicy==="debrid-private"?{debridExpectedSize:input.debridExpectedSize}:{}),
      ...(mirrors || {}),
      queueId,
      manualQueueStart: input.startImmediately === true,
      downloadTagIds: [],
      ...(playbackUrl
        ? {
            playbackUrl,
            playbackRequired: true,
            ...(input.requirePlaybackAudio === true ? { requirePlaybackAudio: true } : {}),
            ...(playbackSourceType
              ? {
                  playbackSourceType,
                    playbackSite: input.playbackSite,
                    ...(input.liveRecordingSeconds!==undefined?{liveRecordingSeconds:input.liveRecordingSeconds}:{}),
                    ...(liveVariantUrl?{liveVariantUrl}:{}),
                    ...(liveAudioUrl?{liveAudioUrl}:{}),
                    ...(input.expectedPlanHash?{expectedPlanHash:input.expectedPlanHash}:{}),
                    ...(input.redditQualityHeight!==undefined?{redditQualityHeight:input.redditQualityHeight}:{}),
                    ...(sourceContext?{sourceContext}:{}),
                  ...(playbackAudioUrl ? { playbackAudioUrl } : {}),
                }
              : {}),
            ...(playbackMetadata ? { playbackMetadata } : {}),
          }
        : {}),
      ...(input.kind === "torrent"
        ? {
            selectedFiles: Array.isArray(input.selectedFiles)
              ? input.selectedFiles.filter(
                  (index) => Number.isInteger(index) && index > 0,
                )
              : undefined,
            prioritizeFirstLast: input.prioritizeFirstLast === true,
            torrentOrder:
              input.torrentOrder === "sequential" ? "sequential" : "rarest",
            seedMinutes: [0, 5, 15, 60].includes(input.seedMinutes)
              ? input.seedMinutes
              : 0,
            torrentPriorities: Object.fromEntries(
              Object.entries(input.torrentPriorities || {})
                .filter(
                  ([index, priority]) =>
                    /^\d{1,6}$/.test(index) &&
                    Number(index) > 0 &&
                    [0, 1, 2].includes(priority),
                )
                .slice(0, 100000),
            ),
            torrentName: input.torrentName || undefined,
            infoHash: input.infoHash || undefined,
            torrentMetadataPath,
            torrentTrackers: Array.isArray(input.torrentTrackers)
              ? input.torrentTrackers.filter(
                  (tracker) =>
                    typeof tracker === "string" &&
                    /^(?:udp|https?|wss?):\/\//i.test(tracker),
                )
              : undefined,
          }
        : {}),
      headers: safeHeaders,
      ...(Object.keys(sessionHeaders).length
        ? { sessionHeaders, sessionRequired: true }
        : {}),
      privateSession: input.privateSession === true || undefined,
      browserTransferId: input.browserTransferId || undefined,
      browserSource: input.browserSource || undefined,
      browserPage: input.browserPage || undefined,
      // The originating webpage is distinct from a magnet link or CDN/file URL.
      // Keep it only for ordinary non-private downloads and validate it before persistence.
      sourcePage:
        !input.privateSession && input.sourcePage
          ? validateUrl(input.sourcePage)
          : undefined,
      posterUrl: input.privateSession ? undefined : safePoster(input.posterUrl),
      browserPayloadPath,
      browserPayloadSha256: input.browserPayloadSha256 || undefined,
      mimeType: input.mimeType || undefined,
      retainsBrowserCopy: input.retainsBrowserCopy === true || undefined,
      ...(input.kind === "media"
        ? {
            media: input.media,
            filename: input.media.title,
            category:
              input.media.type === "subtitle"
                ? "Documents"
                : input.media.audioOnly
                  ? "Audio"
                  : "Video",
          }
        : {}),
    };
    if (
      item.browserSource &&
      item.sessionHeaders &&
      !item.privateSession &&
      this.sessionVault
    ) {
      const remembered = await this.sessionVault
        .store(item.id, item.url, item.sessionHeaders)
        .catch(() => false);
      if (remembered) this.rememberedSessions.add(item.id);
    }
    if (megaShare) await this.rememberMegaKey(item, megaShare.key);
    const cookieJar = normalizeCookieJar(input.cookieJar);
    if (cookieJar) this.cookieJars.set(item.id, cookieJar);
    this.items.set(item.id, item);
    if (sftpAuth) this.sftpAuths.set(item.id, sftpAuth);
    this.persist(item);
    this.emit("added", this.publicItem(item));
    this.snapshot();
    if (item.status === "queued") this.queue.push(item.id);
    this.pump();
    return item.id;
  }
  previewDestination(input = {}, settings = this.settings) {
    const category =
      input.kind === "torrent"
        ? "Torrents"
        : input.media
          ? input.media.audioOnly
            ? "Audio"
            : input.media.type === "subtitle"
              ? "Documents"
              : "Video"
          : categoryFor(
              input.filename ||
                getFilenameFromURL(input.url || "") ||
                "download",
            );
    const rule = !input.savePath && settings.destinationRules?.[category];
    const base = input.savePath || rule || settings.defaultDownloadPath;
    return {
      category,
      rule: !!rule,
      folder:
        !input.savePath && !rule && settings.organizeByType
          ? path.join(base, category)
          : base,
    };
  }
  async configure(id, changes = {}) {
    const item = this.requireItem(id);
    if (changes.priority !== undefined) {
      if (![-1, 0, 1].includes(changes.priority))
        throw new Error("Invalid priority.");
      item.priority = changes.priority;
    }
    if (changes.downloadSpeedLimit !== undefined) {
      if (
        !Number.isSafeInteger(changes.downloadSpeedLimit) ||
        changes.downloadSpeedLimit < 0 ||
        changes.downloadSpeedLimit > 1024 ** 4
      )
        throw new Error("Invalid speed limit.");
      // HTTP supports live changes. External media tools require a safe pause
      // and resume; the UI labels this explicitly rather than pretending live.
      if (ACTIVE.has(item.status) && item.kind !== "file")
        throw new Error("Pause this download before changing its speed limit.");
      item.downloadSpeedLimit = changes.downloadSpeedLimit;
      this.running.get(id)?.limiter?.setLimit(this.limitFor(item));
      const paused = this.pausedEngines.get(id);
      if (paused) {
        await paused.shutdown();
        this.pausedEngines.delete(id);
      }
    }
    this.persist(item);
    this.snapshot();
    this.pump();
    return this.publicItem(item);
  }
  createEngine(item) {
    const sftpAuth = /^sftp:/i.test(item.url) ? this.sftpAuths.get(item.id) : undefined;
    if (/^sftp:/i.test(item.url) && (!sftpAuth || item.kind !== "file" || item.playbackUrl || item.browserPayloadPath))
      throw new Error("Enter SFTP credentials in download details before starting.");
    if(item.networkPolicy==="debrid-private"&&(item.privateSession!==true||!Number.isSafeInteger(item.debridExpectedSize)||item.debridExpectedSize<=0))throw Error("Invalid private Debrid transfer.");
    if (item.networkPolicy !== undefined) {
      if (item.kind !== "file" || item.playbackUrl || item.browserPayloadPath || item.playbackSourceType || item.sessionRequired)
        throw new Error("Public provider policy requires an ordinary direct file download.");
      validatePublicUrl(item.url, item.networkPolicy);
      validatePublicHeaders({ ...(item.headers || {}), ...(item.sessionHeaders || {}) });
    }
    if (item.playbackRequired && !item.playbackUrl) {
      const error = new Error(
        "The captured browser playback expired. Play the video again and retry from the overlay.",
      );
      error.code = "PLAYBACK_EXPIRED";
      throw error;
    }
    if (item.mirrorUrls || item.expectedSha256 !== undefined) {
      mirrorPlan(item.url, item);
      if (!Number.isInteger(item.mirrorIndex) || item.mirrorIndex < 0 || item.mirrorIndex > item.mirrorUrls.length)
        throw new Error("Invalid mirror position.");
    }
    const queueSettings = this.queueSettingsFor(item.queueId || DEFAULT_QUEUE_ID);
    const options = {
      ...item,
      ...(sftpAuth ? { sftpAuth: { ...sftpAuth } } : {}),
      // The policy is trusted app configuration, never a renderer-provided per-job option.
      customDnsServers: item.kind==="file" && /^https?:/i.test(item.url) && !item.networkPolicy && !item.playbackUrl && !item.browserPayloadPath && !isMegaShare(item.url) && Array.isArray(this.settings.customDnsServers) && this.settings.customDnsServers.length ? [...this.settings.customDnsServers] : undefined,
      url: item.mirrorIndex > 0 ? item.mirrorUrls[item.mirrorIndex - 1] : item.playbackUrl || this.megaSourceUrl(item),
      ...(item.mirrorUrls ? { filenameExplicit: true } : {}),
      headers: { ...(item.headers || {}), ...(item.sessionHeaders || {}) },
      timeout: (queueSettings.requestTimeoutSeconds || 30) * 1000,
      connections: item.networkPolicy === "commons-public" ? 1 : queueSettings.maxConnectionsPerDownload || 8,
      maxConcurrentDownloads: Math.min(
        this.settings.maxConcurrentDownloads || 3,
        queueSettings.maxConcurrentDownloads || this.settings.maxConcurrentDownloads || 3,
      ),
      speedLimit: this.limitFor(item),
      // The identity preference is trusted app configuration, not a per-job
      // renderer option. Browser hand-offs still forward their own headers.
      requestIdentity: createRequestIdentity({
        identifyAsDownbound: this.settings.identifyAsDownbound === true,
        language: this.settings.language,
        chromeVersion: process.versions.chrome,
      }),
      trustSystemCertificates:
        this.settings.trustSystemCertificates !== false,
      cookieJar: this.cookieJars.get(item.id),
      tempPath: this.workPath(item),
      reserveTarget: this.createTargetReservation(item, queueSettings),
    };
    const engine =
      this.engineFactory?.(item, options) ||
      (item.browserPayloadPath
        ? new (require("./BrowserPayloadDownloader").BrowserPayloadDownloader)(options)
        : /^sftp:/i.test(item.url)
          ? new (require("./SftpDownloader").SftpDownloader)(options)
        : /^ftps?:/i.test(item.url)
          ? new (require("./FtpDownloader").FtpDownloader)(options)
          : isMegaShare(item.url)
            ? new (require("./MegaDownloader").MegaDownloader)(options)
            : new (require("./ChunkDownloader").ChunkDownloader)(options));
    engine.on("progress", (_id, progress) => {
      if (this.running.get(item.id) !== engine) return;
      Object.assign(item, progress);
      this.queueProgress(item.id, progress);
    });
    engine.on("status", (_id, status, data = {}) => {
      this.flushProgress();
      if (status === "cancelled") {
        delete item.preserveHttpProgress;
        this.forgetSession(item);
        this.forgetMegaKey(item);
        this.cookieJars.delete(item.id);
      }
      if (status === "cancelled" && item.playbackRequired) {
        delete item.playbackUrl;
        delete item.playbackAudioUrl;
      }
      Object.assign(item, data, { status, speed: 0, eta: null });
      // Keep lifecycle details while a transfer is active so the renderer can
      // describe the current stage. Terminal and paused states clear them so a
      // resumed transfer cannot display a stale stage.
      if (!["connecting", "downloading", "processing"].includes(status)) {
        item.stage = null;
        item.stageProgress = null;
        item.stageStartedAt = null;
        item.stageElapsed = null;
      }
      if (item.kind === "media" && !Object.hasOwn(data, "phase"))
        item.phase = null;
      // Replace the live progress record on every status transition so a new
      // phase never inherits the previous phase's speed, ETA, stage or
      // percentage in the renderer.
      this.queueProgress(item.id, {
        speed: 0,
        eta: null,
        phase: item.phase ?? null,
        stage: item.stage ?? null,
        stageProgress: item.stageProgress ?? null,
        stageStartedAt: item.stageStartedAt ?? null,
        stageElapsed: item.stageElapsed ?? null,
      });
      this.persist(item);
      this.onStatusChange(item.id, status, data);
      this.emit("status", { id: item.id, status, ...data });
      this.snapshot();
      if (status === "processing" && data.stage === "seeding") this.pump();
    });
    engine.on("complete", (_id, data) => {
      this.flushProgress();
      delete item.preserveHttpProgress;
      this.forgetSession(item);
      this.forgetMegaKey(item);
      if (item.playbackRequired) {
        delete item.playbackUrl;
        delete item.playbackAudioUrl;
      }
      Object.assign(item, data, {
        status: "completed",
        completedAt: item.completedAt || new Date().toISOString(),
        speed: 0,
        eta: null,
        error: null,
        errorCode: null,
        stage: null,
        stageProgress: null,
        stageStartedAt: null,
        stageElapsed: null,
      });
      this.queueProgress(item.id, {
        speed: 0,
        eta: null,
        phase: null,
        stage: null,
        stageProgress: null,
        stageStartedAt: null,
        stageElapsed: null,
      });
      this.persist(item);
      this.cookieJars.delete(item.id);
      this.onComplete(item.id, data);
      this.emit("complete", { id: item.id, ...data });
      this.snapshot();
    });
    engine.on("error", (_id, error) => {
      engine.failure = error;
      this.failItem(item, error);
    });
    return engine;
  }
  failItem(item, error) {
    if(item.networkPolicy==="debrid-private")error=new Error("Private Debrid transfer failed. Analyze the authorized link again if it expired.");
    const megaKey = this.megaKeys.get(item.id) || splitMegaKey(item.url)?.key;
    if (megaKey && typeof error?.message === "string" && error.message.includes(megaKey))
      error = Object.assign(new Error(redactMegaKey(error.message, megaKey)), { code: error.code, retryable: error.retryable, statusCode: error.statusCode });
    this.flushProgress();
    if (/^sftp:/i.test(item.url)) {
      if (!error.retryable) this.forgetSftpAuth(item);
    } else if (
      !this.rememberedSessions.has(item.id) ||
      ["AUTH_REQUIRED", "SITE_BLOCKED"].includes(error.code) ||
      [401, 403].includes(error.statusCode)
    ) this.forgetSession(item);
    item.error = error.message;
    item.errorCode = error.code || null;
    if (item.playbackRequired) {
      if ([401, 403, 404, 410].includes(error.statusCode)) {
        delete item.playbackUrl;
        delete item.playbackAudioUrl;
        item.error = "The captured playback link expired or was refused. Play the video again and retry from the overlay.";
        item.errorCode = "PLAYBACK_EXPIRED";
      }
    }
    item.speed = 0;
    item.eta = null;
    item.awaitingBrowserConfirmation = Boolean(
      item.browserPage &&
      ["AUTH_REQUIRED", "SOURCE_PAGE", "SITE_BLOCKED"].includes(error.code),
    );
    item.status = item.awaitingBrowserConfirmation ? "paused" : "failed";
    if (item.awaitingBrowserConfirmation) {
      item.error = {
        AUTH_REQUIRED: "This file requires a browser session. Open the original page and download it there.",
        SOURCE_PAGE: "This link opened a webpage. Use the page’s download button or choose its video in Downbound.",
        SITE_BLOCKED: "The site refused the desktop download. Use the original browser to continue.",
      }[error.code];
    }
    this.persist(item);
    this.onError(item.id, error);
    this.emit("download-error", {
      id: item.id,
      error: item.error,
      ...(error.code ? { code: error.code } : {}),
    });
    this.snapshot();
  }
}
for (const methods of [persistenceMethods, sessionMethods, queueMethods]) {
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
    Object.defineProperty(DownloadManager.prototype, name, {
      ...descriptor,
      enumerable: false,
    });
  }
}
module.exports = { DownloadManager, ACTIVE, isWithinSchedule };
