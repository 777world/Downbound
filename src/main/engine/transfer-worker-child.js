const { serializeError, deserializeError } = require("./worker-errors");

// Load only the engine needed by the requested transfer. A torrent worker
// must not initialize HTTP, SFTP or adaptive-media modules (and vice versa).
function fileEngine(options) {
  if (options.liveRecordingSeconds !== undefined) return require("./LiveStreamDownloader").LiveStreamDownloader;
  if (options.playbackSourceType === "hls" || options.playbackSourceType === "dash")
    return require("./AdaptivePlaybackDownloader").AdaptivePlaybackDownloader;
  if (options.browserPayloadPath)
    return require("./BrowserPayloadDownloader").BrowserPayloadDownloader;
  if (/^sftp:/i.test(options.url)) return require("./SftpDownloader").SftpDownloader;
  if (/^ftps?:/i.test(options.url)) return require("./FtpDownloader").FtpDownloader;
  let source;
  try { source = new URL(options.url); } catch { /* engine validates the URL */ }
  if (source?.protocol === "https:" && ["mega.nz","mega.co.nz"].includes(source.hostname)) {
    const { MegaDownloader, isMegaShare } = require("./MegaDownloader");
    if (isMegaShare(options.url)) return MegaDownloader;
  }
  return require("./ChunkDownloader").ChunkDownloader;
}

const kind = process.argv[2];
const jobs = new Map();
const reservations = new Map();
let clientPromise;
let client;
let globalSpeedLimit;
let torrentTransport = "tcp";
let closing = false;

const channel = require("./progress-channel").createProgressSender(
  (message, callback) => {
    if (!process.connected) { callback(new Error("Transfer IPC disconnected.")); return; }
    process.send(message, callback);
  },
  () => { void stopWorker(1); },
);
const send = message => channel.send(message);

function updateSharedTorrentConnectionLimit() {
  if (kind !== "torrent" || !client || client.destroyed) return;
  require("./TorrentEngine").applySharedTorrentConnectionLimit(client, sharedTorrentTransfers());
}

function sharedTorrentTransfers() {
  return [...jobs.values()].filter(
    (engine) => typeof engine.getSharedTorrentClient === "function",
  );
}

function sharedTorrentClient() {
  if (!clientPromise) {
    clientPromise = import("webtorrent")
      .then(({ default: WebTorrent }) => {
        client = new WebTorrent({
          maxConns: require("./TorrentEngine").sharedTorrentConnectionTarget(sharedTorrentTransfers()),
          utp: torrentTransport === "utp",
          downloadLimit: globalSpeedLimit || -1,
          uploadLimit: 512 * 1024,
        });
        return client;
      })
      .catch((error) => {
        clientPromise = undefined;
        throw error;
      });
  }
  return clientPromise;
}

function reserveTarget(id, info) {
  return new Promise((resolve, reject) => {
    reservations.set(id, { resolve, reject });
    send({ type: "reserve", id, info: { filename: info.filename } });
  });
}

async function start({ id, options, torrent }) {
  let dnsPolicy;
  try {
    if(options.customDnsServers!==undefined){
      if(kind!=="http"||options.networkPolicy||options.playbackSourceType||options.browserPayloadPath||fileEngine(options)!==require("./ChunkDownloader").ChunkDownloader)throw Error("Custom DNS applies only to ordinary HTTP file transfers.");
      dnsPolicy=new (require("./NetworkPolicy").NetworkPolicy)({servers:options.customDnsServers});
      options.requestOptions=dnsPolicy.requestOptions();
    }
    if (kind === "torrent") {
      globalSpeedLimit ??= torrent.globalSpeedLimit;
      torrentTransport = torrent.transport === "utp" ? "utp" : "tcp";
    }
    const engine =
      kind === "torrent"
        ? new (require("./TorrentEngine").TorrentEngine)({
            ...options,
            torrentTransport,
            getSharedTorrentClient: torrent.shared
              ? sharedTorrentClient
              : undefined,
            getTrackers: () => torrent.trackers,
          })
        : new (fileEngine(options))({
            ...options,
            reserveTarget: (info) => reserveTarget(id, info),
          });
    delete options.sftpAuth;
    jobs.set(id, engine);
    updateSharedTorrentConnectionLimit();
    for (const name of ["progress", "status", "complete"])
      engine.on(name, (_jobId, ...args) =>
        send({ type: "event", id, name, args }),
      );
    engine.on("error", (_jobId, error) =>
      send({ type: "event", id, name: "error", error: serializeError(error) }),
    );
    await engine.start();
    send({ type: "settled", id });
  } catch (error) {
    send({ type: "settled", id, error: serializeError(options.networkPolicy==="debrid-private"?new Error("Private Debrid transfer failed."):error) });
  } finally {
    dnsPolicy?.close();
    jobs.delete(id);
    reservations.delete(id);
    updateSharedTorrentConnectionLimit();
  }
}

async function control({ id, request, command, value }) {
  const engine = jobs.get(id);
  const result = { type: "control-result", id, request };
  try {
    if (!engine) result.value = false;
    else if (command === "limit") {
      if (engine.limiter) engine.limiter.setLimit(value);
      else {
        engine.speedLimit = value;
        if (engine.clientOwned) engine.client?.throttleDownload(value || -1);
      }
      result.value = true;
    } else if (command === "finishRecording") {
      result.value = engine.finishRecording?.() === true;
    } else if (command === "finishSeeding") {
      result.value = Boolean(engine.finishSeeding);
      engine.finishSeeding?.();
    } else if (command === "pieceMap") {
      if (kind !== "torrent") throw new Error("Torrent telemetry is not available for this worker.");
      result.value = require("./piece-map").verifiedPieceMap(engine.torrent);
    } else if (command === "addPeer") {
      const match =
        typeof value === "string" && /^127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(value);
      if (kind !== "torrent" || !match || Number(match[1]) > 65535)
        throw new Error("Only a valid loopback TCP peer can be added.");
      if (!engine.torrent) result.value = false;
      else {
        engine.torrent.addPeer(value);
        result.value = true;
      }
    } else if (["pause", "cancel", "resume", "shutdown"].includes(command)) {
      const action =
        command === "shutdown" && !engine.shutdown ? "pause" : command;
      result.value = await engine[action]?.();
    } else throw new Error("Unknown transfer process command.");
    result.keepTorrentPaused = engine?.keepTorrentPaused === true;
  } catch (error) {
    result.error = serializeError(error);
  }
  send(result);
}

process.on("message", (message) => {
  if (closing) return;
  if (message.type === "start") void start(message);
  else if (message.type === "control") void control(message);
  else if (message.type === "throttle") {
    globalSpeedLimit = message.limit;
    client?.throttleDownload(globalSpeedLimit || -1);
  } else if (message.type === "reserved") {
    const reservation = reservations.get(message.id);
    reservations.delete(message.id);
    if (message.error) reservation?.reject(deserializeError(message.error));
    else reservation?.resolve(message.value);
  }
});

async function stopWorker(exitCode) {
  if (closing) return;
  closing = true;
  channel.close();
  for (const reservation of reservations.values())
    reservation.reject(new Error("The transfer supervisor disconnected."));
  await Promise.allSettled(
    [...jobs.values()].map((engine) => engine.shutdown?.() ?? engine.pause()),
  );
  await clientPromise?.catch(() => {});
  if (client && !client.destroyed)
    await new Promise((resolve) => client.destroy(resolve));
  process.exit(exitCode);
}
process.once("disconnect", () => { void stopWorker(0); });
