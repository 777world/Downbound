const { EventEmitter } = require("node:events");
const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { Database } = require("./database/database");
const { DownloadsRepo } = require("./database/downloads-repo");
const { DownloadTagsRepo } = require("./database/download-tags-repo");
const { DownloadQueuesRepo } = require("./database/download-queues-repo");
const { DownloadQueuesService } = require("./engine/DownloadQueuesService");
const { DownloadTagsService } = require("./engine/DownloadTagsService");
const { SettingsRepo } = require("./database/settings-repo");
const { SettingsService } = require("./settings/SettingsService");
const { DownloadManager } = require("./engine/DownloadManager");
const { reconcileTemporaryFiles } = require("./engine/transfer-cleanup");
const { TransferWorker } = require("./engine/transfer-worker");
const { TransferSpeedPolicy } = require("./engine/speed-policy");
const { TrackerListService } = require("./engine/TrackerListService");
const {TorrentFeedService}=require("./engine/TorrentFeedService");
const {VpnKillSwitchService}=require("./network/VpnKillSwitchService");

const { MediaDetector } = require("./media/MediaDetector");
const { MediaToolsManager } = require("./media/MediaToolsManager");
const { ProviderUpdateManager } = require("./media/ProviderUpdateManager");
const { PlaybackDownloadRouter } = require("./media/PlaybackDownloadRouter");
const {
  isSocialAutoDownloadRequest,
  chooseHighestQualityVideo,
} = require("./media/SocialAutoDownload");
const { PreviewService } = require("./previews/PreviewService");
const { WebSocketServer } = require("./browser-integration/WebSocketServer");
const { BrowserDetector } = require("./browser-integration/BrowserDetector");
const { browsers: browserCatalog } = require("./browser-integration/catalog");
const {
  ExtensionInstaller,
} = require("./browser-integration/ExtensionInstaller");
const {
  NativeMessagingHost,
} = require("./browser-integration/NativeMessagingHost");
const { getBridgeIdentity } = require("./browser-integration/BridgeIdentity");
const {
  BrowserSessionVault,
} = require("./browser-integration/BrowserSessionVault");
const { MegaKeyVault } = require("./engine/MegaKeyVault");
const { validateUrl } = require("./engine/utils");
const { BrowserPayloads } = require("./browser-integration/BrowserPayloads");
const themes = require("../shared/themes.json");
const { postLink, socialSite } = require("../extension/social-links");
const {publicMediaSite,redditPostId,redditManifest,vimeoOverlaySource}=require("../extension/site-downloads");

// The browser extension mirrors the desktop palette, so the bridge sends the
// resolved tokens rather than a theme name the extension cannot resolve.
function themePayload(id, autoDownloadSocialMedia) {
  const theme =
    themes.find((item) => item.id === id) ||
    themes.find((item) => item.id === "nord") ||
    themes[0];
  return {
    id: theme.id,
    name: theme.name,
    mode: theme.mode,
    colors: theme.colors,
    autoDownloadSocialMedia: autoDownloadSocialMedia === true,
  };
}

async function createServices({
  userDataPath,
  mediaToolsUserDataPath = userDataPath,
  downloadPath,
  binPath,
  extensionPath,
  appPath = process.execPath,
  isPackaged = false,
  isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
  nativeImage = null,
  safeStorage = null,
  getSystemIdleTime = null,
  logger = null,
  getFileIcon = null,
  port = 29615,
  onSettingChange = async () => {},
  onBrowserRequest = () => {},
  startTransfers = true,
  publishDownloadSnapshots = true,
  configureMediaProviders = null,
}) {
  if (configureMediaProviders && isPackaged)
    throw new Error("Packaged applications cannot inject media providers.");
  const events = new EventEmitter();
  const db = new Database(userDataPath);
  await db.initialize();
  const downloadsRepo = new DownloadsRepo(db);
  const downloadTagsRepo = new DownloadTagsRepo(db);
  const downloadQueuesRepo = new DownloadQueuesRepo(db);
  const settingsRepo = new SettingsRepo(db);
  let manager, wsServer, speedPolicy;
  const httpWorker = new TransferWorker("http");
  const torrentWorker = new TransferWorker("torrent");
  const settings = new SettingsService({
    repo: settingsRepo,
    downloadPath,
    onChange: async (key, value) => {
      await onSettingChange(key, value);
      if (key === "browserIntegrationEnabled") wsServer?.setEnabled(value);
      const updated = { ...settings.getAll(), [key]: value };
      if (key === "theme" || key === "autoDownloadSocialMedia")
        wsServer?.setTheme(
          themePayload(updated.theme, updated.autoDownloadSocialMedia),
        );
      speedPolicy?.configure(updated);
      manager?.updateSettings(updated, { applySpeed: false });
      events.emit("event", "settings:changed", {
        ...settings.getAll(),
        [key]: value,
      });
    },
  });
  // The transport is fixed for this service lifetime so changing a preference
  // cannot disrupt a shared client with active or paused torrents.
  const torrentTransport = settings.get("torrentTransport");
  const mediaTools = new MediaToolsManager({ userDataPath: mediaToolsUserDataPath, binPath, appPath, isPackaged: isPackaged && !isPortable, signedUpdates: isPackaged });
  const vpnGuard = new VpnKillSwitchService({binPath,userDataPath:mediaToolsUserDataPath,isPackaged});
  await mediaTools.initialize();
  const mediaDetector = new MediaDetector({
    binPath,
    tempPath: path.join(userDataPath, "yt-dlp-temp"),
    toolsManager: mediaTools,
  });
  // Optional in-process dependency injection for isolated integration fixtures.
  // No renderer or IPC action can configure providers.
  configureMediaProviders?.(mediaDetector.providers);
  // Provider updates stay inert until this build ships an application-pinned
  // TUF root and approved HTTPS repository endpoints. Ordinary downloads do
  // not depend on update infrastructure being available.
  const providerUpdates = new ProviderUpdateManager({
    registry: mediaDetector.providers,
    storagePath: path.join(userDataPath, "provider-updates"),
    coreVersion: require("../../package.json").version,
  });
  await providerUpdates.initialize();
  mediaDetector.providerUpdateManager = providerUpdates;
  const playbackRouter = new PlaybackDownloadRouter({ requireAudio: () => settings.get("mediaPreferences")?.requireAudio !== false });
  const trackerList = new TrackerListService({
    cachePath: path.join(userDataPath, "tracker-list.json"),
  });
  await trackerList.loadCache();
  if (startTransfers) trackerList.start();
  const previews = new PreviewService({
    userDataPath,
    binPath,
    nativeImage,
    getFileIcon,
  });
  const workRoot = path.join(userDataPath, "transfer-temp");
  let tempSweep;
  const clearTemporaryFiles = (startup = false) => {
    if (!tempSweep) {
      tempSweep = reconcileTemporaryFiles({
        workRoot,
        items: startup ? downloadsRepo.getCleanupEntries() : manager.getAll(),
        defaultDestination: settings.get("defaultDownloadPath"),
        activeIds: new Set(manager.running.keys()),
        startup,
        logger,
      }).finally(() => {
        tempSweep = null;
      });
    }
    return tempSweep;
  };
  manager = new DownloadManager({
    settings: settings.getAll(),
    downloadsRepo,
    downloadTagsRepo,
    downloadQueuesRepo,
    sessionVault: safeStorage
      ? new BrowserSessionVault({ userDataPath, safeStorage })
      : null,
    megaKeyVault: safeStorage
      ? new MegaKeyVault({ userDataPath, safeStorage })
      : null,
    tempPath: workRoot,
    engineFactory: (item, options) => {
      speedPolicy.setTransferring(true);
      options.speedLimit = manager.limitFor(item);
      if (item.kind === "media") {
        if (!["youtube","public-media"].includes(mediaDetector.providers.resolve(item.url)?.id))
          throw new Error(
            "Native social videos require a verified browser capture. This media page is not supported by the extraction engine.",
          );
        const { MediaEngine } = require("./media/MediaEngine");
        return new MediaEngine(options, mediaDetector.ytdlp);
      }
      if (item.kind === "torrent")
        return torrentWorker.createTransfer(options, {
          shared: !item.downloadSpeedLimit,
          trackers: trackerList.getTrackers(),
          globalSpeedLimit: manager.globalSpeedLimit,
          transport: torrentTransport,
        });
      return httpWorker.createTransfer({ ...options, binPath });
    },
  });
  const downloadTags = new DownloadTagsService({ manager, repository: downloadTagsRepo });
  const downloadQueues = new DownloadQueuesService({ manager, repository: downloadQueuesRepo });
  speedPolicy = new TransferSpeedPolicy({
    getSystemIdleTime,
    hasTransfers: false,
    onChange(limit) {
      manager.setGlobalSpeedLimit(limit);
      torrentWorker.throttle(limit);
    },
  });
  speedPolicy.configure(settings.getAll());
  const updateTransferActivity = () => {
    speedPolicy.setTransferring(manager.hasActiveTransfers());
  };
  manager.on("activity", updateTransferActivity);
  manager.on("persistence-error", () =>
    logger?.warn("Download progress could not be saved. Retrying at the next checkpoint."),
  );
  for (const [event, channel] of [
    ...(publishDownloadSnapshots ? [["changed", "downloads:changed"]] : []),
    ["added", "download:added"],
    ["progress-batch", "download:progress-batch"],
    ["status", "download:status"],
    ["complete", "download:complete"],
    ["download-error", "download:error"],
  ])
    manager.on(event, (data) => events.emit("event", channel, data));
  const identity = await getBridgeIdentity(userDataPath);
  const browserDetector = new BrowserDetector({ userDataPath });
  const extensionInstaller = new ExtensionInstaller({
    userDataPath,
    extensionPath,
    clientTokens: identity.clientTokens,
    port,
  });
  const pendingBrowserRequests = [];
  const recentBrowserRequests = new Map();
  const ownerSessions = new Map();
  function ownership(item, sessionId) {
    if (item.status === "completed" || item.status === "cancelled")
      return { action: "completed", id: item.id };
    if (item.returnedToBrowser || item.pendingBrowserReconciliation) {
      item.returnedToBrowser = true;
      item.pendingBrowserReconciliation = false;
      manager.persist(item);
      return { action: "browser", id: item.id };
    }
    if (item.retainsBrowserCopy) ownerSessions.set(item.id, sessionId);
    return {
      action: "queued",
      id: item.id,
      retainBrowserCopy: item.retainsBrowserCopy === true,
    };
  }
  async function processBrowserRequest(request, { sessionId }) {
    request.url = validateUrl(request.url);
    if (request.page) request.page = validateUrl(request.page);
    if (request.intercepted && request.page && !request.privateSession) {
      const waiting = [...manager.items.values()].filter(
        (item) =>
          item.awaitingBrowserConfirmation &&
          !item.returnedToBrowser &&
          item.browserSource === request.source &&
          item.browserPage === request.page &&
          item.filename === request.filename &&
          item.browserTransferId !== request.transferId,
      );
      if (waiting.length === 1) {
        const item = waiting[0];
        const prior = item.browserTransferId;
        const priorSession = ownerSessions.get(item.id);
        await manager.refreshBrowserDownload(item.id, request);
        if (prior && priorSession)
          wsServer
            .downloadCommand(priorSession, "cancel", prior)
            .catch(() => {});
        return ownership(item, sessionId);
      }
    }
    if (request.privateSession && request.kind === "media")
      throw new Error(
        "Private media pages stay in the browser. Start a file download there to hand it off.",
      );
    if (request.kind === "media" && !settings.get("mediaIntegration"))
      throw new Error(
        "Media-page integration is disabled in Downbound settings.",
      );
    if (request.overlayFormats || request.overlayAnalysisId) {
      const nativeReddit=redditManifest(request.url);
      const site=publicMediaSite(request.url);
      const vimeoOverlay = vimeoOverlaySource(request.url, request.page);
      const redditOverlay=(nativeReddit||(site==="reddit"&&redditPostId(request.url))) && (()=>{try{const page=new URL(request.page);return page.protocol==="https:" && ["www.reddit.com","reddit.com","old.reddit.com"].includes(page.hostname) && !page.username && !page.password && !page.port && (nativeReddit||!redditPostId(request.page)||redditPostId(request.page)===redditPostId(request.url));}catch{return false;}})();
      const publicOverlay = Boolean(redditOverlay || vimeoOverlay);
      const post = vimeoOverlay || (redditOverlay ? request.url : postLink(request.url, request.url));
      if (
        request.kind !== "media" ||
        !post ||
        (!publicOverlay && (!["facebook", "instagram", "tiktok"].includes(socialSite(post)) ||
        socialSite(request.page) !== socialSite(post)))
      )
        throw new Error("Open the social video post to choose its quality.");
      if (request.overlayFormats) {
        const info = await mediaDetector.getFormats(post);
        if (vimeoOverlay && info.live) throw new Error("Use Media Studio to choose a recording duration for this live video.");
        const formats = info.formats
          .filter(
            (format) =>
              format.group === "video" &&
              format.hasVideo !== false &&
              (!publicOverlay || format.hasAudio || format.mergeAudio) &&
              (!format.requiresFfmpeg || info.tools.ffmpeg) &&
              (!format.mergeAudio || info.tools.ffmpeg),
          )
          .sort((a, b) => (b.height || 0) - (a.height || 0))
          .slice(0, 16)
          .map(({ formatId, width, height, fps, ext, quality, protocol }) => ({
            formatId,
            width,
            height,
            fps,
            ext,
            quality,
            protocol,
          }));
        return { analysisId: info.analysisId, formats };
      }
      const analysis = mediaDetector.analysis(request.overlayAnalysisId);
      if (
        analysis.originalUrl !== post ||
        (vimeoOverlay && analysis.live) ||
        !analysis.formats.some(
          (format) =>
            format.formatId === request.overlayFormatId &&
            format.group === "video" &&
            format.hasVideo !== false && (!publicOverlay || format.hasAudio || format.mergeAudio),
        )
      )
        throw new Error(
          "Open the quality picker again to refresh this video’s formats.",
        );
      const selection = mediaDetector.selection({
        analysisId: request.overlayAnalysisId,
        formatId: request.overlayFormatId,
      });
      const id = selection.playback
        ? await playbackRouter.enqueue(
            selection.playback,
            { page: request.page, startImmediately: true },
            manager,
          )
        : await manager.addMedia({ ...selection, startImmediately: true });
      return ownership(manager.requireItem(id), sessionId);
    }
    const dedupeKey = request.transferId
      ? `${request.source}:${request.transferId}`
      : null;
    if (dedupeKey) {
      const existing = manager.findBrowserTransfer(request.source, request.transferId);
      if (existing) return ownership(existing, sessionId);
    }
    if (dedupeKey && recentBrowserRequests.has(dedupeKey))
      return recentBrowserRequests.get(dedupeKey);
    const operation = (async () => {
      if(request.websiteAttribution){
        const selection=await require("./media/MseManifestMatcher").matchManifest(request.page,request.websiteAttribution,{liveRecordingSeconds:request.liveRecordingSeconds});
        const id=await playbackRouter.enqueue(selection,{page:request.page,source:request.source,transferId:request.transferId,startImmediately:true},manager);
        return ownership(manager.requireItem(id),sessionId);
      }
      // Media pages need a format choice, so they open in Media studio. File
      // handoffs are always taken over and started automatically: making the
      // user revisit Downbound to press Start leaves the browser in charge and
      // defeats the point of the integration.
      if (request.kind === "media") {
        const backgroundSocial = isSocialAutoDownloadRequest(
          { ...request, url: request.playback?.postUrl || request.url },
          settings.getAll().autoDownloadSocialMedia,
        );
        const existing = request.transferId
          ? pendingBrowserRequests.find(
              (item) =>
                item.source === request.source &&
                item.transferId === request.transferId,
            )
          : null;
        if (existing) {
          existing.sessionId = sessionId;
          return { action: "review", pendingId: existing.id };
        }
        if (request.playback) {
          const capture = mediaDetector.capture({
            ...request.playback,
            url: request.playback.streamUrl,
            pageUrl: request.playback.postUrl,
            mimeType: request.playback.mimeType,
            source: request.source,
            headers: request.headers,
          });
          if (!capture)
            throw new Error(
              "The active browser video changed before Downbound accepted it. Play it again and retry.",
            );
          const selection = mediaDetector.capturedSelection(
            request.playback.postUrl,
            request.playback.captureId,
            request.source,
          );
          const id = await playbackRouter.enqueue(
            selection,
            {
              page: request.page,
              source: request.source,
              startImmediately: backgroundSocial || request.overlaySelection,
            },
            manager,
          );
          try {
            if (!backgroundSocial && !request.overlaySelection)
              onBrowserRequest({
                ...request,
                downloadId: id,
                playbackCaptured: true,
              });
          } catch {
            // The task is durable before the browser handoff notification.
          }
          return ownership(manager.requireItem(id), sessionId);
        }
        if (backgroundSocial) {
          const capture = mediaDetector.captured(request.url);
          if (capture) {
            const selection = mediaDetector.capturedSelection(
              request.url,
              capture.id,
              request.source,
            );
            const id = await playbackRouter.enqueue(
              selection,
              { page: request.page, startImmediately: true },
              manager,
            );
            return ownership(manager.requireItem(id), sessionId);
          }
          // A social post without an active browser capture cannot be
          // resolved safely. The native provider waits briefly for an event
          // from the visible player, then returns a direct actionable error.
          const info = await mediaDetector.getFormats(request.url);
          const format = chooseHighestQualityVideo(info);
          if (!format)
            throw new Error(
              "No playable video quality was found for this social post.",
            );
          const selection = mediaDetector.selection({
            analysisId: info.analysisId,
            formatId: format.formatId,
          });
          if (!selection.playback)
            throw new Error("No complete active browser video was captured.");
          const id = await playbackRouter.enqueue(
            selection.playback,
            { page: request.page, startImmediately: true },
            manager,
          );
          return ownership(manager.requireItem(id), sessionId);
        }
        if (pendingBrowserRequests.length >= 20)
          throw new Error(
            "Too many unreviewed browser requests. Review the pending requests in Downbound first.",
          );
        const review = {
          ...request,
          sessionId,
          id: randomUUID(),
          createdAt: Date.now(),
        };
        pendingBrowserRequests.push(review);
        // A UI delivery/focus failure must not turn an already-recorded
        // review into a rejection that resumes the browser copy.
        try {
          events.emit("event", "browser:request", review);
        } catch {
          // The pending request remains available through bootstrap.
        }
        try {
          onBrowserRequest(review);
        } catch {
          // Window focus is best effort, not an ownership decision.
        }
        return { action: "analyze", pendingId: review.id };
      }
      const id = await manager.addDownload({
        url: request.url,
        filename: request.filename,
        headers: request.headers,
        cookieJar: request.cookieJar,
        privateSession: request.privateSession,
        browserTransferId: request.transferId || undefined,
        retainsBrowserCopy:
          request.intercepted &&
          request.retainsBrowserCopy &&
          !request.privateSession,
        browserSource: request.source,
        browserPage: !request.privateSession ? request.page : undefined,
      });
      // Accepted automatic handoffs should be visible just like reviews.
      // The transfer has already been persisted, so a UI notification error
      // must not turn acceptance into a browser-side resume/duplicate.
      try {
        onBrowserRequest({ ...request, downloadId: id });
      } catch {
        // Window focus is best effort; it does not affect transfer ownership.
      }
      return ownership(manager.requireItem(id), sessionId);
    })();
    if (dedupeKey) {
      recentBrowserRequests.set(dedupeKey, operation);
      if (recentBrowserRequests.size > 100)
        recentBrowserRequests.delete(recentBrowserRequests.keys().next().value);
      operation.catch(() => recentBrowserRequests.delete(dedupeKey));
    }
    return operation;
  }
  const payloads = new BrowserPayloads(workRoot, manager);
  let socialBatch;
  let batchController;
  function startSocialBatch(page, urls) {
    if (!settings.get("mediaIntegration"))
      throw new Error(
        "Media-page integration is disabled in Downbound settings.",
      );
    if (!socialSite(page))
      throw new Error("Open a supported social media page.");
    if (socialBatch) throw new Error("Downbound is already processing a batch.");
    const posts = [
      ...new Set(urls.map((url) => postLink(url, page)).filter(Boolean)),
    ];
    if (!posts.length) throw new Error("The page has no supported posts.");
    batchController = new AbortController();
    const { signal } = batchController;
    socialBatch = (async () => {
      let queued = 0,
        skipped = 0;
      for (const url of posts) {
        if (signal.aborted) break;
        try {
          const info = await mediaDetector.getFormats(url, { signal });
          signal.throwIfAborted();
          const videos = info.formats.filter(
            (format) => format.group === "video",
          );
          const format =
            videos.find((item) => item.ext === "mp4" && item.height <= 1080) ||
            videos.find((item) => item.height <= 1080) ||
            videos.at(-1);
          if (!format || info.live)
            throw new Error("Post has no downloadable video.");
          const selection = mediaDetector.selection({
            analysisId: info.analysisId,
            formatId: format.formatId,
          });
          if (!selection.playback)
            throw new Error("No complete active browser video was captured.");
          await playbackRouter.enqueue(
            selection.playback,
            { startImmediately: true },
            manager,
          );
          queued++;
        } catch (error) {
          skipped++;
          if (!signal.aborted)
            logger?.warn("Social batch post:", error.message);
        }
        events.emit("event", "media:social-batch-progress", {
          total: posts.length,
          queued,
          skipped,
        });
      }
    })().finally(() => {
      socialBatch = undefined;
      batchController = undefined;
    });
    socialBatch.catch((error) => logger?.warn("Social batch:", error.message));
    return { accepted: posts.length };
  }

  const browserActivity=require("./browser-integration/BrowserActivity").createBrowserActivity(manager);
  let activityTimer=null;
  const scheduleActivity=()=>{if(activityTimer)return;activityTimer=setTimeout(()=>{activityTimer=null;wsServer?.publishActivity();},750);activityTimer.unref?.();};
  // Browser activity only needs a signal; subscribing to "changed" forces
  // DownloadManager to serialize the entire history even in headless mode.
  const browserActivityEvents = ["added", "progress-batch", "status", "complete", "activity"];
  for (const event of browserActivityEvents) manager.on(event, scheduleActivity);
  wsServer = new WebSocketServer({
    port,
    nativeToken: identity.nativeToken,
    recoveryToken: identity.recoveryToken,
    clientTokens: identity.clientTokens,
    enabled: settings.get("browserIntegrationEnabled"),
    theme: themePayload(
      settings.get("theme"),
      settings.get("autoDownloadSocialMedia"),
    ),
    onDownloadRequest: processBrowserRequest,
    onActivity:browserActivity.snapshot,onActivityAction:browserActivity.control,onShowDesktop:()=>onBrowserRequest({explicitShow:true}),
    onMediaDetected: (data) => {
      if (!settings.get("mediaIntegration")) return;
      const captured = mediaDetector.capture(data);
      if (captured) events.emit("event", "media:captured", captured);
    },
    onSocialBatch: startSocialBatch,
    onBrowserPayload: (message, sessionId) =>
      payloads.receive(message, sessionId),
    onDownloadStatus: async ({ transferId, source }, { sessionId }) => {
      const review = pendingBrowserRequests.find(
        (item) => item.source === source && item.transferId === transferId,
      );
      if (review) {
        review.sessionId = sessionId;
        return { action: "review", pendingId: review.id };
      }
      const item = manager.findBrowserTransfer(source, transferId);
      return item ? ownership(item, sessionId) : { action: "missing" };
    },
    onHello: (session) => {
      scheduleActivity();
      const evidence = settingsRepo.get("integrationEvidence") || {};
      evidence[session.browserId] = {
        lastSeen: Date.now(),
        version: session.version,
        transport: session.transport,
      };
      settingsRepo.set("integrationEvidence", evidence);
      // A verified handshake is the completion signal for first-time setup, so
      // later launches open the library instead of the welcome screen.
      if (!settings.get("firstRunCompleted"))
        settings.set("firstRunCompleted", true).catch(() => {});
      events.emit("event", "browser:changed", wsServer.status());
    },
    onConnectionChange: (status) =>
      events.emit("event", "browser:changed", status),
  });
  function discardBrowserCopy(id) {
    const session = ownerSessions.get(id);
    if (!session) return;
    const transferId = manager.requireItem(id).browserTransferId;
    if (!transferId) return;
    // Completion of the desktop transfer precedes browser cleanup by design.
    // Keep the ownership record until the browser confirms cancel+erase.
    // A dropped result or transient bridge error must not silently erase the
    // only information needed for a safe retry.
    const cleanup = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (ownerSessions.get(id) !== session) return;
        try {
          const result = await wsServer.downloadCommand(
            session,
            "cancel",
            transferId,
          );
          if (result.success === true) {
            ownerSessions.delete(id);
            return;
          }
          if (attempt === 2)
            logger?.warn(
              "Browser cleanup still unacknowledged:",
              result.error || "Browser connection unavailable",
            );
        } catch (error) {
          if (attempt === 2)
            logger?.warn(
              "Browser cleanup still unacknowledged:",
              error.message,
            );
        }
        if (attempt < 2)
          await new Promise((resolve) =>
            setTimeout(resolve, 300 * (attempt + 1)),
          );
      }
      // The browser's own reconnect reconciliation checks the desktop's
      // completed status and retries the native erase. Never resume an accepted
      // browser download or delete an unrelated filesystem path.
    };
    cleanup().catch((error) =>
      logger?.warn("Browser cleanup retry:", error.message),
    );
  }
  manager.on("complete", ({ id }) => discardBrowserCopy(id));
  manager.on("status", ({ id, status }) => {
    if (status === "cancelled") discardBrowserCopy(id);
  });
  await new Promise((resolve) => {
    if (wsServer.server.address() || wsServer.error) resolve();
    else {
      wsServer.server.once("listening", resolve);
      wsServer.server.once("error", resolve);
    }
  });
  const nativeMessagingHost = new NativeMessagingHost({
    userDataPath,
    appPath,
    isPackaged,
    binPath,
    token: identity.nativeToken,
    port: wsServer.status().port,
  });
  if (!startTransfers) manager.stopped = true;
  else {
    await manager.restoreDownloads();
    // Clean stale temporary folders after restoring persisted jobs. This can
    // walk several destination directories, so keep that optional maintenance
    // work off the first-window startup path.
    void clearTemporaryFiles(true).catch((error) =>
      logger?.warn("Startup temporary-file cleanup:", error.message),
    );
  }
  const debrid=new (require("./media/DebridService").DebridService)({manager});
  const phonePairing=new (require("./remote/PhonePairingService").PhonePairingService)({manager});
  const torrentFeeds=new TorrentFeedService({storagePath:path.join(userDataPath,"torrent-feeds"),manager,startTransfers});
  await torrentFeeds.initialize().catch(()=>logger?.warn("RSS subscriptions could not be restored."));
  function takeBrowserRequest(id) {
    const index = pendingBrowserRequests.findIndex(
      (request) => request.id === id,
    );
    if (index < 0) return null;
    return pendingBrowserRequests.splice(index, 1)[0];
  }
  async function ackBrowserRequest(id) {
    const request = takeBrowserRequest(id);
    if (!request) return { found: false };
    if (request.intercepted && request.transferId) {
      const result = await wsServer.downloadCommand(
        request.sessionId,
        "resume",
        request.transferId,
      );
      return { found: true, resumed: result.success === true };
    }
    return { found: true };
  }
  async function commitBrowserRequest(id, downloadId) {
    const request = pendingBrowserRequests.find((request) => request.id === id);
    if (!request) return { found: false };
    if (request.intercepted && request.transferId) {
      if (!downloadId)
        throw new Error(
          "A matching desktop download is required before browser handoff.",
        );
      const item = manager.requireItem(downloadId);
      if (
        item.kind !== "file" ||
        item.browserTransferId !== request.transferId ||
        item.browserSource !== request.source ||
        item.url !== request.url
      )
        throw new Error(
          "The desktop download does not match this browser request.",
        );
    } else if (downloadId) manager.requireItem(downloadId);
    takeBrowserRequest(id);
    if (request.intercepted && request.transferId) {
      const result = await wsServer.downloadCommand(
        request.sessionId,
        "cancel",
        request.transferId,
      );
      return { found: true, cancelled: result.success === true };
    }
    return { found: true, cancelled: true };
  }
  async function browserStatus(
    rescan = false,
    { overview = false, includeNative = true } = {},
  ) {
    const evidence = settingsRepo.get("integrationEvidence") || {};
    const detected = overview
      ? browserCatalog.map(({ id, name, family, page }) => ({
          id,
          name,
          family,
          extensionsPage: page,
          detection: "checking",
        }))
      : await browserDetector.detect(rescan);
    const configuration = await Promise.all(
      detected.map(async (browser) => {
        const [prepared, host] = await Promise.all([
          extensionInstaller.check(browser.id),
          !overview && includeNative
            ? nativeMessagingHost.check(browser.id)
            : null,
        ]);
        return { browser, prepared, host };
      }),
    );
    const websocket = wsServer.status();
    const browsers = configuration.map(({ browser, prepared, host }) => {
      const session = websocket.sessions.find(
        (value) => value.browserId === browser.id,
      );
      return {
        ...browser,
        prepared: prepared.prepared,
        directProvisioned: prepared.directProvisioned,
        packagePath: prepared.path,
        ...(host && {
          registered: host.registered,
          nativeManifestPath: host.path,
        }),
        connected: !!session,
        extensionInstalled: session ? true : null,
        extensionEnabled: session ? true : null,
        transport: session?.transport || null,
        extensionVersion:
          session?.version || evidence[browser.id]?.version || null,
        lastSeen: session?.lastSeen || evidence[browser.id]?.lastSeen || null,
      };
    });
    return { websocket, browsers };
  }
  async function prepareBrowser(id, onProgress = async () => {}) {
    if (isPortable)
      throw new Error(
        "The portable launcher uses temporary files and cannot keep a stable provisioned extension credential. Use the installed app, or load a release extension and enter its recovery key while Downbound is running.",
      );
    await onProgress("extension-prepare", { browserId: id });
    const extension = await extensionInstaller.install(id);
    await onProgress("native-register", { browserId: id });
    try {
      const host = await nativeMessagingHost.register(id);
      return {
        ...extension,
        registered: host.registered,
        nativeManifestPath: host.path,
        hostPath: host.hostPath,
        instructions: extension.instructions,
      };
    } catch (error) {
      // The provisioned WebSocket is the primary transport. Native messaging
      // remains a cold-start/bootstrap adapter, so its failure must be visible
      // without invalidating a working direct package.
      await onProgress("native-warning", {
        browserId: id,
        error: error.message,
      });
      return {
        ...extension,
        registered: false,
        nativeError: error.message,
        instructions: extension.instructions,
      };
    }
  }
  async function setupInstalledBrowsers(onProgress = async () => {}) {
    const result = [];
    await onProgress("browser-detect");
    const detected = await browserDetector.detect();
    await onProgress("browser-detected", {
      installed: detected
        .filter((browser) => browser.installed)
        .map((browser) => browser.id),
    });
    // Registration used to be gated on executable detection. A missed custom
    // path therefore made both installers report success while writing no host
    // or usable fallback for that browser. Preparing all supported adapters is
    // deterministic, harmless for absent browsers and also covers browsers
    // installed after Downbound.
    for (const browser of detected) {
      try {
        result.push({
          browserId: browser.id,
          browserDetected: browser.installed,
          ...(await prepareBrowser(browser.id, onProgress)),
        });
        await onProgress("browser-prepared", { browserId: browser.id });
      } catch (error) {
        result.push({
          browserId: browser.id,
          browserDetected: browser.installed,
          error: error.message,
        });
        await onProgress("browser-error", {
          browserId: browser.id,
          error: error.message,
        });
      }
    }
    await onProgress("write-setup-report");
    await fs.writeFile(
      path.join(userDataPath, "browser-setup-report.json"),
      JSON.stringify(result, null, 2),
    );
    return result;
  }
  return {
    events,
    async resumeRetainedBrowserDownload(item) {
      const session = ownerSessions.get(item.id);
      if (!session || !item.browserTransferId)
        throw new Error(
          "Open the original browser and reconnect Downbound to continue this download.",
        );
      // Record the owner before the command. A lost reply must never let
      // Downbound start writing a second copy of the same download.
      item.returnedToBrowser = true;
      manager.persist(item);
      const result = await wsServer.downloadCommand(
        session,
        "resume",
        item.browserTransferId,
      );
      if (!result.success)
        throw new Error(
          result.error || "The browser could not resume this download.",
        );
      item.awaitingBrowserConfirmation = false;
      item.error = null;
      item.errorCode = null;
      ownerSessions.delete(item.id);
      manager.persist(item);
      manager.snapshot();
      return { success: true, browserManaged: true };
    },
    db,
    manager,
    downloadsRepo,
    downloadTagsRepo,
    downloadTags,
    downloadQueuesRepo,
    downloadQueues,
    settings,
    settingsRepo,
    trackerList,
    torrentFeeds,
    debrid,
    phonePairing,
    vpnGuard,
    mediaDetector,
    providerUpdates,
    mediaTools,
    previews,
    wsServer,
    browserDetector,
    extensionInstaller,
    nativeMessagingHost,
    identity,
    pendingBrowserRequests,
    browserStatus,
    ackBrowserRequest,
    commitBrowserRequest,
    prepareBrowser,
    setupInstalledBrowsers,
    clearTemporaryFiles,
    async releaseIdleResources() {
      if(manager.hasActiveTransfers()) return false;
      // Worker ownership, not just the visible queue status, is authoritative:
      // paused torrents or pending control commands must not be disconnected.
      mediaDetector.releaseIdleMetadata();
      db.releaseIdleCache();
      if(debrid.preview && !debrid.busy && debrid.preview.expires<=Date.now())
        debrid.preview=null;
      await Promise.all([httpWorker.retireIfIdle(),torrentWorker.retireIfIdle()]);
      return true;
    },
    async close() {
      clearTimeout(activityTimer);
      for (const event of browserActivityEvents) manager.off(event, scheduleActivity);
      await phonePairing.stop();
      debrid.close();
      await torrentFeeds.close();
      batchController?.abort();
      await socialBatch?.catch(() => {});
      manager.off("activity", updateTransferActivity);
      await previews.close();
      mediaDetector.captures.close();
      // A reviewed native transfer is still paused in the browser. On clean
      // shutdown, explicitly return those reviews instead of stranding them.
      await Promise.all(
        pendingBrowserRequests
          .filter((request) => request.intercepted && request.transferId)
          .map((request) =>
            wsServer.downloadCommand(
              request.sessionId,
              "resume",
              request.transferId,
            ),
          ),
      );
      try {
        await manager.shutdown();
        await Promise.all(
          manager
            .getAll()
            .filter(
              (item) =>
                item.retainsBrowserCopy &&
                !item.returnedToBrowser &&
                !["completed", "cancelled"].includes(item.status) &&
                ownerSessions.has(item.id),
            )
            .map(async (record) => {
              const item = manager.requireItem(record.id);
              // Persist ownership before sending the command, so a lost
              // acknowledgement cannot cause a duplicate on desktop restart.
              item.returnedToBrowser = true;
              manager.persist(item);
              await wsServer.downloadCommand(
                ownerSessions.get(item.id),
                "resume",
                item.browserTransferId,
              );
            }),
        );
      } finally {
        speedPolicy.close();
        await wsServer.close();
        await payloads.close();
        await Promise.all([httpWorker.close(), torrentWorker.close()]);
        await trackerList.close();
        db.close();
      }
    },
  };
}
module.exports = { createServices };
