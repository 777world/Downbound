const fs = require("node:fs/promises");
const path = require("node:path");
const { validateUrl } = require("./engine/utils");
const { isTrustedRendererSender } = require("./renderer-security");
const { PlaybackDownloadRouter } = require("./media/PlaybackDownloadRouter");
const { mediaFormatsResponse } = require("./media/media-failure");

function createHandlers({ services: s, desktop }) {
  const { manager, settings, mediaDetector, mediaTools, downloadTags, downloadQueues } = s;
  let library, pauseUndo;
  const undoService = () => (pauseUndo ||= require("./engine/pause-undo").createPauseUndo(manager));
  const libraryTools = () => (library ||= new (require("./utils/library-tools").LibraryTools)(manager));
  const { QueueAction } = require("./utils/queue-action");
  const queueAction = new QueueAction(manager, desktop);
  desktop?.app.once("before-quit", () => {
    queueAction.cancel();
    if (library) for (const id of library.jobs.keys()) library.cancel(id);
  });
  const desktopOnly = () => {
    if (!desktop)
      throw new Error(
        "This action needs the installed Downbound desktop application.",
      );
    return desktop;
  };
  const openKnown = async (id, folder) => {
    const item = manager.requireItem(id);
    const outputAvailable =
      item.filePath &&
      (item.status === "completed" ||
        (item.kind === "torrent" && item.stage === "seeding"));
    if (folder) {
      if (outputAvailable) {
        await fs.access(item.filePath);
        desktopOnly().shell.showItemInFolder(item.filePath);
      } else {
        const error = await desktopOnly().shell.openPath(item.savePath);
        if (error) throw new Error(error);
      }
    } else {
      if (!outputAvailable)
        throw new Error("The download has not been saved yet.");
      await fs.access(item.filePath).catch(() => {
        throw new Error("This file was moved or deleted outside Downbound.");
      });
      if (/\.(exe|msi|bat|cmd|ps1|com|scr|js|vbs)$/i.test(item.filePath)) {
        const answer = await desktopOnly().dialog.showMessageBox(
          desktop.mainWindow(),
          {
            type: "warning",
            title: "Open downloaded program?",
            message: "Only run downloaded programs you trust.",
            detail: item.filePath,
            buttons: ["Cancel", "Open program"],
            defaultId: 0,
            cancelId: 0,
          },
        );
        if (answer.response !== 1) return { opened: false };
      }
      const error = await desktopOnly().shell.openPath(item.filePath);
      if (error) throw new Error(error);
    }
    return { opened: true };
  };
  return {
    "app:bootstrap": async () => ({
      version: require("../../package.json").version,
      platform: process.platform,
      desktop: !!desktop,
      settings: settings.getAll(),
      downloads: manager.getAll(),
      bridge: s.wsServer.status(),
      pendingRequests: [...s.pendingBrowserRequests],
      tools: await mediaDetector.ytdlp.availability(),
      installMediaToolsOnLaunch: desktop?.installMediaToolsOnLaunch === true,
      capabilities: {
        login: !!desktop && ["win32", "darwin"].includes(process.platform),
        scheduledWake: desktop?.scheduledWake === true,
        dialogs: !!desktop,
        updates: !!desktop?.updater,
      },
      update: desktop?.updater?.getState() || { status: "unavailable" },
    }),
    "media:tools-status": () => mediaTools.status(),
    "media:tools-check": () => { desktopOnly(); return mediaTools.checkForUpdate(); },
    "media:tools-install": async () =>
      mediaTools.install({
        onProgress: (progress) =>
          s.events.emit("event", "media:tools-progress", progress),
      }),
    "media:tools-cancel": () => mediaTools.cancel(),
    "download:add": (options) => {
      if (/^\s*sftp:/i.test(options?.url) || options?.sftpAuth !== undefined) desktopOnly();
      return manager.addDownload(options);
    },
    "download:authenticate-sftp": ({ id, auth }) => {
      desktopOnly();
      return manager.authenticateSftp(id, auth);
    },
    "download:add-torrent": (options) => manager.addTorrent(options),
    "rss:list":()=>s.torrentFeeds.getAll(),
    "vpn:interfaces":()=>{desktopOnly();return s.vpnGuard.listInterfaces()},
    "vpn:status":async()=>{desktopOnly();return{config:s.settings.get("vpnKillSwitch"),native:await s.vpnGuard.status()}},
    "vpn:enable":async ({luid,guid,name}={})=>{
      throw Error("VPN protection is in isolated validation and is not enabled in this candidate.");
      desktopOnly();
      if(typeof luid!=="string"||typeof guid!=="string"||typeof name!=="string")throw Error("Choose a valid VPN network adapter.");
      const adapter=(await s.vpnGuard.listInterfaces()).find(x=>x.luid===luid&&x.guid===guid&&x.name===name&&x.isUp===true);
      if(!adapter)throw Error("That VPN adapter is no longer active. Refresh the adapter list.");
      await s.vpnGuard.enable(luid);
      const next={enabled:true,interfaceLuid:luid,interfaceGuid:guid,interfaceName:name};
      try{await s.settings.set("vpnKillSwitch",next)}catch(error){await s.vpnGuard.disable().catch(()=>{});throw error}
      return{config:next,native:await s.vpnGuard.status()};
    },
    "vpn:refresh":async()=>{
      throw Error("VPN protection is in isolated validation and is not enabled in this candidate.");
      desktopOnly();const current=s.settings.get("vpnKillSwitch");
      if(!current?.enabled||!current.interfaceLuid)throw Error("Enable the VPN kill switch before refreshing its filters.");
      await s.vpnGuard.enable(current.interfaceLuid);
      return{config:current,native:await s.vpnGuard.status()};
    },
    "vpn:disable":async()=>{
      desktopOnly();await s.vpnGuard.disable();
      const current=s.settings.get("vpnKillSwitch")||{interfaceLuid:"",interfaceGuid:"",interfaceName:""};
      const next={...current,enabled:false};await s.settings.set("vpnKillSwitch",next);
      return{config:next,native:await s.vpnGuard.status()};
    },
    "phone:addresses":()=>{desktopOnly();return s.phonePairing.addresses()},
    "phone:status":()=>s.phonePairing.status(),
    "phone:stop":()=>{desktopOnly();return s.phonePairing.stop()},
    "phone:start":async ({address,peer}={})=>{
      const d=desktopOnly();
      if(typeof address!=="string"||typeof peer!=="string"||address.length>15||peer.length>15)throw Error("Choose valid local addresses.");
      if(!s.phonePairing.addresses().some(x=>x.address===address)||!require("./remote/lan-policy").privateV4(peer))throw Error("Choose a private PC and phone address.");
      const pick=async(title,extensions)=>{
        const result=await d.dialog.showOpenDialog(d.mainWindow(),{title,properties:["openFile"],filters:[{name:"PEM TLS files",extensions}]});
        if(result.canceled||result.filePaths.length!==1)return null;
        const file=result.filePaths[0],stat=await fs.stat(file);
        if(!stat.isFile()||stat.size>131072)throw Error("Choose a valid small TLS file.");
        return fs.readFile(file);
      };
      const cert=await pick("Choose the trusted TLS certificate",["pem","crt","cer"]);if(!cert)return{active:false};
      const key=await pick("Choose its matching TLS private key",["pem","key"]);if(!key)return{active:false};
      const answer=await d.dialog.showMessageBox(d.mainWindow(),{type:"warning",title:"Enable phone remote control?",message:"Allow this phone to view and control non-private downloads for one hour?",detail:"PC: "+address+"\nPhone: "+peer+"\nOnly enable on a trusted private network.",buttons:["Cancel","Enable pairing"],defaultId:0,cancelId:0});
      if(answer.response!==1)return{active:false};
      return s.phonePairing.start({address,peer,key,cert});
    },
    "debrid:status":()=>s.debrid.status(),
    "debrid:connect":token=>{desktopOnly();return s.debrid.connect(token)},
    "debrid:disconnect":()=>s.debrid.disconnect(),
    "debrid:analyze":url=>{desktopOnly();return s.debrid.analyze(url)},
    "debrid:queue":id=>{desktopOnly();return s.debrid.enqueue(id)},
    "rss:add":(config)=>s.torrentFeeds.add(config),
    "rss:enable":(id,enabled)=>s.torrentFeeds.setEnabled(id,enabled),
    "rss:remove":(id)=>s.torrentFeeds.remove(id),
    "rss:preview":(id)=>s.torrentFeeds.preview(id),
    "rss:poll":(id)=>s.torrentFeeds.poll(id),
    "archive:extract": async (id) => {
      const item = manager.requireItem(id);
      if (item.kind !== "file" || item.status !== "completed" || !item.filePath)
        throw new Error("Only completed local ZIP downloads can be extracted.");
      if (path.extname(item.filePath).toLowerCase() !== ".zip")
        throw new Error("Only ZIP archives can be extracted by this version.");
      await fs.access(item.filePath).catch(() => {
        throw new Error("The downloaded archive was moved or deleted.");
      });
      const d = desktopOnly();
      const choice = await d.dialog.showOpenDialog(d.mainWindow(), {
        title: "Choose extraction folder",
        defaultPath: path.dirname(item.filePath),
        properties: ["openDirectory", "createDirectory"],
      });
      if (choice.canceled || !choice.filePaths?.[0]) return { cancelled: true };
      const { extractZipArchive } = require("./archive/ZipExtractor");
      return extractZipArchive(item.filePath, choice.filePaths[0]);
    },
    "torrent:inspect": ({ torrent }) =>
      require("./engine/TorrentMetadata").inspectTorrent(torrent, {
        trackers: s.trackerList?.getTrackers() || [],
      }),
    "torrent:finish-seeding": async (id) => {
      const item = manager.requireItem(id);
      const engine = manager.running.get(id);
      if (
        item.kind !== "torrent" ||
        item.stage !== "seeding" ||
        !engine?.finishSeeding
      )
        throw new Error(
          "This torrent is not currently sharing completed pieces.",
        );
      return (await engine.finishSeeding()) !== false;
    },
    "storage:clear-temp": () => {
      desktopOnly();
      return s.clearTemporaryFiles();
    },
    "storage:free-space": async (folder) => {
      if (!desktop) return null;
      if (typeof folder !== "string" || !path.isAbsolute(folder))
        throw new Error("Choose a valid destination folder.");
      const stats = await fs.statfs(folder);
      return Number(stats.bavail) * Number(stats.bsize);
    },
    "download:configure": ({ id, changes }) => manager.configure(id, changes),
    "download:reorder": (ids) => manager.reorder(ids),
    "download:recover": ({ id, ...changes }) => manager.recover(id, changes),
    "download:destination": (options = {}) =>
      manager.previewDestination(
        options,
        manager.queueSettingsFor(options.queueId),
      ),
    "download:browser-fallback": async (id) => {
      const item = manager.requireItem(id);
      if (item.kind !== "file" || /^sftp:/i.test(item.url) || !["failed", "paused"].includes(item.status))
        throw new Error("Pause the file before using browser recovery.");
      if (item.retainsBrowserCopy && (!item.returnedToBrowser || item.error))
        return s.resumeRetainedBrowserDownload(item);
      if (item.returnedToBrowser)
        return { success: true, browserManaged: true };
      if (item.errorCode === "SOURCE_PAGE" && item.browserPage) {
        await desktopOnly().shell.openExternal(validateUrl(item.browserPage));
        return { success: true, browserManaged: true };
      }
      if (item.privateSession)
        throw new Error(
          "Browser-assisted retry is unavailable for private-window transfers.",
        );
      const url = validateUrl(item.url);
      const page = validateUrl(item.browserPage || item.sourcePage || item.url);
      const browserId = item.browserSource || settings.get("preferredBrowser");
      const result = await s.wsServer.browserFetch(browserId, {
        url,
        page,
        filename: item.filename,
      });
      if (!result.success || result.browserAssisted !== true)
        throw new Error(
          result.error ||
            "Connect the original browser with the updated Downbound extension, then try again.",
        );
      return result;
    },
    "settings:export": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showSaveDialog(d.mainWindow(), {
        defaultPath: "Downbound-settings.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return false;
      // Portable preferences exclude local filesystem locations and OS startup
      // choices. No history, browser keys or credentials are exported.
      const values = Object.fromEntries(
        Object.entries(settings.getAll()).filter(
          ([key]) =>
            ![
              "defaultDownloadPath",
              "destinationRules",
              "firstRunCompleted",
              "launchAtLogin",
            ].includes(key),
        ),
      );
      await fs.writeFile(
        result.filePath,
        JSON.stringify({ schemaVersion: 1, preferences: values }, null, 2),
        { mode: 0o600 },
      );
      return true;
    },
    "settings:import": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showOpenDialog(d.mainWindow(), {
        properties: ["openFile"],
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const file = result.filePaths[0];
      if ((await fs.stat(file)).size > 65536)
        throw new Error("Settings file is too large.");
      const data = JSON.parse(await fs.readFile(file, "utf8"));
      if (
        data.schemaVersion !== 1 ||
        !data.preferences ||
        typeof data.preferences !== "object" ||
        Array.isArray(data.preferences)
      )
        throw new Error("Unsupported settings file.");
      const { validateSetting } = require("./settings/schema");
      const entries = Object.entries(data.preferences);
      for (const [key, value] of entries) {
        if (
          [
            "defaultDownloadPath",
            "destinationRules",
            "firstRunCompleted",
            "launchAtLogin",
          ].includes(key)
        )
          throw new Error("Settings file contains a nonportable preference.");
        validateSetting(key, value);
      }
      const before = settings.getAll();
      try {
        for (const [key, value] of entries) await settings.set(key, value);
      } catch (error) {
        for (const [key] of entries)
          await settings.set(key, before[key]).catch(() => {});
        throw error;
      }
      return settings.getAll();
    },
    "app:diagnostics": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showSaveDialog(d.mainWindow(), {
        defaultPath: "Downbound-diagnostics.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return false;
      const { diagnostics } = require("./utils/diagnostics");
      const data = diagnostics({
        manager,
        tools: await mediaDetector.ytdlp.availability(),
        version: require("../../package.json").version,
      });
      await fs.writeFile(result.filePath, JSON.stringify(data, null, 2), {
        mode: 0o600,
      });
      return true;
    },
    "download:finish-recording": async (id) => {
      desktopOnly();
      const item=manager.requireItem(id), engine=manager.running.get(id);
      if(!item.liveRecordingSeconds||!["connecting","downloading"].includes(item.status)||!engine?.finishRecording||!(await engine.finishRecording()))throw Error("This live recording is not currently active.");
      return true;
    },
    "download:pause": (id) => manager.pause(id),
    "download:pause-undoable": (id) => undoService().pause(id),
    "download:undo-pause": (token) => undoService().undo(token),
    "torrent:piece-map": (id) => {
      const item=manager.requireItem(id);
      if(item.kind!=="torrent")return null;
      const engine=manager.running.get(id)||manager.pausedEngines.get(id);
      return engine?.pieceMap ? engine.pieceMap() : null;
    },
    "download:resume": (id) => manager.resume(id),
    "download:pause-all": (options) => manager.pauseAll(options),
    "download:resume-all": (options) => manager.resumeAll(options),
    "download:cancel": (id) => manager.cancel(id),
    "download:retry": (id) => manager.retry(id),
    "download:remove": (options) =>
      manager.remove(options.id, options.deleteFile === true),
    "download:clear-completed": () => manager.clearCompleted(),
    "download:clear-history": (options) => manager.clearHistory(options),
    "download:get-all": () => manager.getAll(),
    "download-queues:list": () => downloadQueues.list(),
    "download-queues:create": ({ name } = {}) => downloadQueues.create(name),
    "download-queues:rename": ({ id, name } = {}) => downloadQueues.rename(id, name),
    "download-queues:update": ({ id, settings } = {}) =>
      downloadQueues.updateSettings(id, settings),
    "download-queues:delete": (id) => downloadQueues.delete(id),
    "download-queues:move": ({ downloadIds, queueId } = {}) =>
      downloadQueues.moveDownloads(downloadIds, queueId),
    "download-queues:pause": (id) => downloadQueues.pause(id),
    "download-queues:resume": (id) => downloadQueues.resume(id),
    "download-queues:start-next": (id) => downloadQueues.startNext(id),
    "download-tags:list": () => downloadTags.list(),
    "download-tags:create": ({ name } = {}) => downloadTags.create(name),
    "download-tags:rename": ({ id, name } = {}) => downloadTags.rename(id, name),
    "download-tags:delete": (id) => downloadTags.delete(id),
    "download-tags:assign": ({ downloadIds, tagIds } = {}) =>
      downloadTags.assign(downloadIds, tagIds),
    "download-tags:unassign": ({ downloadIds, tagIds } = {}) =>
      downloadTags.unassign(downloadIds, tagIds),
    "download-tags:export": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showSaveDialog(d.mainWindow(), {
        defaultPath: "Downbound-download-tags.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return false;
      const contents = JSON.stringify(downloadTags.exportData(), null, 2);
      if (Buffer.byteLength(contents, "utf8") > 16 * 1024 * 1024)
        throw new Error("The download-tags export exceeds the 16 MiB limit.");
      await fs.writeFile(result.filePath, contents, { mode: 0o600 });
      return true;
    },
    "download-tags:import": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showOpenDialog(d.mainWindow(), {
        properties: ["openFile"],
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const file = result.filePaths[0];
      if ((await fs.stat(file)).size > 16 * 1024 * 1024)
        throw new Error("Download-tags file exceeds the 16 MiB limit.");
      const data = JSON.parse(await fs.readFile(file, "utf8"));
      return downloadTags.importData(data);
    },
    "download:preview": (id) => {const item=manager.requireItem(id);if(item.networkPolicy==="debrid-private")throw Error("Private Debrid source previews are disabled.");return s.previews.get(item);},
    "download:local-preview": (id) => libraryTools().preview(id),
    "download:verify": ({ id, expected }) => libraryTools().verify(id, expected),
    "download:verify-cancel": (id) => library?.cancel(id),
    "queue:action": (action) =>
      action === undefined ? queueAction.state : queueAction.arm(action),
    "download:open-file": (id) => openKnown(id, false),
    "download:open-folder": (id) => openKnown(id, true),
    "download:open-working-folder": async (id) => {
      const item = manager.requireItem(id);
      if (item.kind !== "torrent" || item.status === "completed")
        throw new Error(
          "The torrent work folder is only available during an active transfer.",
        );
      const location =
        manager.workPath(item) ||
        path.join(item.savePath, ".downbound-torrent", String(item.id));
      const stat = await fs.stat(location).catch(() => null);
      if (!stat?.isDirectory())
        throw new Error("No torrent working files were found yet.");
      const err = await desktopOnly().shell.openPath(location);
      if (err) throw new Error(err);
      return true;
    },
    "download:open-origin": async (id) => {
      const item = manager.requireItem(id);
      const raw =
        item.sourcePage ||
        item.browserPage ||
        (item.kind === "media" ? item.url : undefined);
      if (item.privateSession || !raw || !/^https?:\/\//i.test(raw))
        throw new Error(
          "No originating webpage was recorded for this download.",
        );
      await desktopOnly().shell.openExternal(validateUrl(raw));
      return true;
    },
    "media:preview": (url) => mediaDetector.preview(url),
    "media:provider-status": () => mediaDetector.checkProviderStatus({
      browserConnected: Boolean(s.wsServer?.status().sessions.some(session => session.protocol >= 2)),
    }),
    "media:provider-update-check": (providerId) =>
      s.providerUpdates.checkForUpdate(providerId),
    "media:provider-update-stage": (providerId) =>
      s.providerUpdates.stageUpdate(providerId),
    "media:captured": (url) => mediaDetector.captured(url),
    "media:download-captured": async ({
      pageUrl,
      captureId,
      savePath,
      posterUrl,
      queueId,
    }) => {
      if (!settings.get("mediaIntegration"))
        throw new Error("Media integration is disabled.");
      return manager.addDownload({
        ...mediaDetector.capturedSelection(pageUrl, captureId),
        sourcePage: pageUrl,
        posterUrl,
        queueId,
        ...(savePath ? { savePath } : {}),
      });
    },
    "media:get-formats": (url, requestId) =>
      mediaFormatsResponse(() => mediaDetector.getFormats(url, { requestId })),
    "media:cancel-analysis": (requestId) =>
      mediaDetector.cancelAnalysis(requestId),
    "media:get-playlist": (url, requestId) =>
      mediaDetector.getPlaylist(url, {
        requestId,
        onEntry(count) {
          if (
            typeof requestId === "string" &&
            requestId.length <= 64 &&
            (count === 1 || count % 20 === 0)
          )
            s.events.emit("event", "media:playlist-progress", {
              requestId,
              count,
            });
        },
      }),
    "media:download": async (options) => {
      const selection = mediaDetector.selection(options);
      if (selection.directTransfer) {
        if (options.subtitle) throw new Error("Subtitles are not available for this original file.");
        return manager.addDownload({
          ...selection.directTransfer,
          savePath: options.savePath,
          priority: options.priority,
          queueId: options.queueId,
        });
      }
      if (selection.playback)
        return new PlaybackDownloadRouter().enqueue(
          selection.playback,
          options,
          manager,
        );
      const subtitle = options.subtitle
        ? mediaDetector.subtitleSelection({
            analysisId: options.analysisId,
            languageId: options.subtitle.languageId,
            format: options.subtitle.format,
          })
        : null;
      if (subtitle && selection.media.segment && subtitle.media.subtitle.format === "txt")
        throw new Error("Use SRT or VTT for a video segment's subtitle track.");
      if (subtitle && selection.media.segment)
        selection.media.segmentSubtitle = {
          ...subtitle.media.subtitle,
          allowWithoutCaptions: options.subtitle.allowWithoutCaptions === true,
        };
      const id = await manager.addMedia({
        ...selection,
        savePath: options.savePath,
        priority: options.priority,
        queueId: options.queueId,
      });
      if (subtitle && !selection.media.segment) {
        try {
          await manager.addMedia({
            ...subtitle,
            savePath: options.savePath,
            priority: options.priority,
            queueId: options.queueId,
          });
        } catch {
          return { id, subtitleQueued: false };
        }
      }
      return id;
    },
    "media:download-clips": (options) => require("./media/queue-media-clips").queueMediaClips(mediaDetector, manager, options),
    "media:download-subtitle": (options) =>
      manager.addMedia({
        ...mediaDetector.subtitleSelection(options),
        savePath: options.savePath,
        queueId: options.queueId,
      }),
    "media:export-metadata": ({ analysisId }) =>
      require("./media/metadata-export").saveMetadata(mediaDetector, desktopOnly(), [analysisId]),
    "media:recent-metadata": () => {
      desktopOnly();
      return require("./media/metadata-export").recentMetadata(mediaDetector);
    },
    "media:export-metadata-batch": ({ analysisIds }) =>
      require("./media/metadata-export").saveMetadata(mediaDetector, desktopOnly(), analysisIds, true),
    "media:download-thumbnail": (options) =>
      manager.addDownload({
        ...mediaDetector.thumbnailSelection(options),
        savePath: options.savePath,
        queueId: options.queueId,
      }),
    "settings:get-all": () => settings.getAll(),
    "settings:set": async ({ key, value }) => {
      await settings.set(key, value);
      return settings.getAll();
    },
    "settings:reset": () => settings.reset(),
    "browser:status": ({ rescan, overview, includeNative } = {}) =>
      s.browserStatus(rescan === true, {
        overview: overview === true,
        includeNative: includeNative !== false,
      }),
    "browser:bridge-status": () => s.wsServer.status(),
    "browser:detect": () => s.browserDetector.detect(true),
    "browser:prepare": (id) => {
      desktopOnly();
      return s.prepareBrowser(id);
    },
    "browser:open-extensions": (id) => {
      desktopOnly();
      return s.browserDetector.openExtensions(id);
    },
    "browser:open-store": (id) => {
      desktopOnly();
      return s.browserDetector.openStore(id);
    },
    "browser:open-package": async (id) => {
      const result = await s.extensionInstaller.check(id);
      if (!result.prepared) throw new Error("Prepare this extension first.");
      const manifest = path.join(result.path, "manifest.json");
      await fs.access(manifest);
      desktopOnly().shell.showItemInFolder(manifest);
      return true;
    },
    "browser:locate": async (id) => {
      const d = desktopOnly();
      const result = await d.dialog.showOpenDialog(d.mainWindow(), {
        title: "Locate browser executable",
        properties: ["openFile"],
        ...(process.platform === "win32"
          ? { filters: [{ name: "Browser executable", extensions: ["exe"] }] }
          : {}),
      });
      if (!result.canceled)
        return s.browserDetector.locate(id, result.filePaths[0]);
      return null;
    },
    "browser:pairing-key": (browserId) => {
      const token = s.identity.clientTokens[browserId];
      if (!token) throw new Error("Choose a supported browser first.");
      return token;
    },
    "browser:ack-request": (id) => s.ackBrowserRequest(id),
    "browser:commit-request": ({ id, downloadId }) =>
      s.commitBrowserRequest(id, downloadId),
    "dialog:select-folder": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showOpenDialog(d.mainWindow(), {
        defaultPath: settings.get("defaultDownloadPath"),
        properties: ["openDirectory", "createDirectory"],
      });
      return result.canceled ? null : result.filePaths[0];
    },
    "dialog:select-torrent": async () => {
      const d = desktopOnly();
      const result = await d.dialog.showOpenDialog(d.mainWindow(), {
        properties: ["openFile"],
        filters: [{ name: "BitTorrent files", extensions: ["torrent"] }],
      });
      return result.canceled ? null : result.filePaths[0];
    },
    "app:open-external": async (url) => {
      const d = desktopOnly();
      await d.shell.openExternal(validateUrl(url));
      return true;
    },
    "app:open-data-folder": async () => {
      const error = await desktopOnly().shell.openPath(path.dirname(s.db.file));
      if (error) throw new Error(error);
      return true;
    },
    "app:toggle-pulse": () => desktopOnly().togglePulse(),
    "app:window-state": () => ({
      maximized: desktop?.mainWindow()?.isMaximized() || false,
    }),
    "clipboard:read-text": () => desktopOnly().clipboard.readText(),
    "app:quit": () => {
      desktopOnly().app.quit();
      return true;
    },
    "updates:get-state": () =>
      desktopOnly().updater?.getState() || { status: "unavailable" },
    "updates:check": () => desktopOnly().updater?.check(),
    "updates:download": () => desktopOnly().updater?.download(),
    "updates:install": () => desktopOnly().updater?.install(),
  };
}
function setupIpcHandlers({ ipcMain, services, desktop }) {
  const handlers = createHandlers({ services, desktop });
  const validateSender = (event) => {
    const win = desktop.mainWindow();
    if (!isTrustedRendererSender(event, win))
      throw new Error("Untrusted IPC sender.");
  };
  for (const [channel, handler] of Object.entries(handlers))
    ipcMain.handle(channel, (event, ...args) => {
      validateSender(event);
      return handler(...args);
    });
  for (const action of ["minimize", "maximize", "close"])
    ipcMain.on(`window:${action}`, (event) => {
      const win = desktop.mainWindow();
      // Fire-and-forget messages cannot return a rejected IPC promise.
      // Ignore an invalid sender rather than throwing out of the event listener.
      if (!isTrustedRendererSender(event, win)) return;
      if (action === "minimize") win.minimize();
      else if (action === "maximize")
        win.isMaximized() ? win.unmaximize() : win.maximize();
      else win.close();
    });
}
module.exports = { createHandlers, setupIpcHandlers };
