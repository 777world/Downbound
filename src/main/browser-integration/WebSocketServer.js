const WebSocket = require("ws");
const { timingSafeEqual, randomBytes, randomUUID } = require("node:crypto");
const { getBrowser, CHROMIUM_ID, FIREFOX_ID } = require("./catalog");
const { validatePlaybackSelection } = require("../../extension/social-links");
const { normalizeCookieJar } = require("../engine/cookie-jar");

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const BLOCKED_REQUEST_HEADERS = new Set([
  "connection",
  "expect",
  "keep-alive",
  "http2-settings",
  "content-length",
  "host",
  "proxy-authorization",
  "proxy-connection",
  "range",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function equalSecret(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    Buffer.byteLength(a) !== Buffer.byteLength(b)
  )
    return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function loopbackHost(value) {
  if (typeof value !== "string" || !value) return false;
  const host = value.toLowerCase();
  const match = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::([0-9]{1,5}))?$/.exec(host);
  return Boolean(match && (!match[1] || (Number(match[1]) >= 1 && Number(match[1]) <= 65535)));
}

function allowedOrigin(origin) {
  return (
    !origin ||
    origin === `chrome-extension://${CHROMIUM_ID}` ||
    /^moz-extension:\/\/[a-f0-9-]+$/i.test(origin)
  );
}

function cleanHeaders(input) {
  if (input == null) return undefined;
  if (
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    throw new Error("Download headers must be a plain object.");
  const output = {};
  const seen = new Set();
  let size = 0;
  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = rawName;
    const lower = name.toLowerCase();
    if (typeof rawValue !== "string")
      throw new Error("Download header values must be strings.");
    const value = rawValue;
    if (seen.has(lower) || ["__proto__", "constructor", "prototype"].includes(lower))
      throw new Error("Download request contains an ambiguous header name.");
    seen.add(lower);
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,80}$/i.test(name))
      throw new Error("Download request contains an invalid header name.");
    if (BLOCKED_REQUEST_HEADERS.has(lower))
      throw new Error(
        `The ${name} header cannot be supplied by a browser handoff.`,
      );
    if (/[\r\n\0]/.test(value) || value.length > 16384)
      throw new Error(`The ${name} header value is invalid or too large.`);
    size += name.length + value.length;
    if (size > 32768 || Object.keys(output).length >= 64)
      throw new Error("Download request headers are too large.");
    output[name] = value;
  }
  return output;
}

function boundedString(value, maximum, label, { optional = true } = {}) {
  if (value == null && optional) return undefined;
  if (typeof value !== "string" || !value || value.length > maximum)
    throw new Error(`${label} is invalid or too large.`);
  if (value.includes("\0")) throw new Error(`${label} contains invalid data.`);
  return value;
}

function cleanPlaybackResponseMetadata(value) {
  if (value == null) return undefined;
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new Error("Browser playback response metadata is invalid.");
  const statusCode = Number(value.statusCode);
  const totalSize = Number(value.totalSize);
  if (![200, 206].includes(statusCode))
    throw new Error("Browser playback response status is invalid.");
  if (!Number.isSafeInteger(totalSize) || totalSize < 0)
    throw new Error("Browser playback size is invalid.");
  const rangeObserved = value.rangeObserved === true;
  if (
    (statusCode === 206 && (!rangeObserved || totalSize <= 0)) ||
    (rangeObserved && statusCode !== 206)
  )
    throw new Error("Browser range metadata is inconsistent.");
  const etag = boundedString(value.etag, 512, "Playback ETag");
  if (etag && !/^"[^"\x00-\x20\x7f]*"$/.test(etag))
    throw new Error("Browser playback ETag is not a strong validator.");
  const lastModified = boundedString(value.lastModified, 128, "Playback Last-Modified");
  if (lastModified && /[\r\n]/.test(lastModified))
    throw new Error("Browser playback Last-Modified is invalid.");
  const digest = boundedString(value.digest, 512, "Playback Digest");
  const contentDigest = boundedString(value.contentDigest, 512, "Playback Content-Digest");
  const representationDigest = boundedString(value.representationDigest, 512, "Playback Repr-Digest");
  const checksum = boundedString(value.checksum, 128, "Playback SHA-256");
  if (checksum && !/^[a-f0-9]{64}$/i.test(checksum))
    throw new Error("Browser playback checksum is invalid.");
  for (const header of [digest, contentDigest, representationDigest])
    if (header && /[\r\n]/.test(header))
      throw new Error("Browser playback checksum metadata is invalid.");
  return {
    statusCode,
    totalSize,
    ...(Number.isSafeInteger(value.observedAt)
      ? { observedAt: value.observedAt }
      : {}),
    acceptRanges: value.acceptRanges === true,
    rangeObserved,
    etag,
    lastModified,
    digest,
    contentDigest,
    representationDigest,
    checksum,
  };
}

class WebSocketServer {
  constructor({
    port = 29615,
    // `token` is retained for test fixtures and old callers. Production passes
    // distinct native, recovery and per-browser credentials below.
    token = randomBytes(32).toString("hex"),
    nativeToken = token,
    recoveryToken = token,
    clientTokens = {},
    enabled = true,
    onMediaDetected = () => {},
    onDownloadRequest = async () => {
      throw new Error("Download handler unavailable.");
    },
    onDownloadStatus = async () => ({ action: "missing" }),
    onActivity = null, onActivityAction = null, onShowDesktop = null,
    onBrowserPayload = async () => {
      throw new Error("Browser payloads are unavailable.");
    },
    onSocialBatch = async () => {
      throw new Error("Batch downloads are unavailable.");
    },
    onHello = () => {},
    onConnectionChange = () => {},
    theme = null,
  } = {}) {
    Object.assign(this, {
      port,
      token,
      nativeToken,
      recoveryToken,
      clientTokens,
      enabled,
      onMediaDetected,
      onDownloadRequest,
      onDownloadStatus, onActivity, onActivityAction, onShowDesktop,
      onBrowserPayload,
      onSocialBatch,
      onHello,
      onConnectionChange,
      theme,
    });
    this.clients = new Map();
    this.browserCommands = new Map();
    this.server = new WebSocket.Server({
      host: "127.0.0.1",
      port,
      maxPayload: 512 * 1024,
      perMessageDeflate: false,
      verifyClient: ({ origin, req }) =>
        loopbackHost(req.headers.host) && allowedOrigin(origin),
    });
    this.server.on("listening", () => {
      this.port = this.server.address().port;
    });
    this.server.on("error", (error) => {
      this.error = error;
    });
    this.server.on("connection", (socket, request) => {
      const state = {
        sessionId: randomUUID(),
        authenticated: false,
        lastSeen: Date.now(),
        origin: request.headers.origin || null,
        pendingRequests: new Set(),
      };
      this.clients.set(socket, state);
      this.startHeartbeat();
      const authTimeout = setTimeout(() => {
        if (!state.authenticated) socket.close(1008, "Pairing required");
      }, 10000);
      socket.on("close", () => {
        clearTimeout(authTimeout);
        const wasConnected = Boolean(state.browserId);
        this.failBrowserCommands(socket);
        this.clients.delete(socket);
        if (!this.clients.size) this.stopHeartbeat();
        if (wasConnected) this.onConnectionChange(this.status());
      });
      socket.on("error", () => {
        clearTimeout(authTimeout);
        this.failBrowserCommands(socket);
        this.clients.delete(socket);
        if (!this.clients.size) this.stopHeartbeat();
      });
      socket.on("message", (raw) => this.handle(socket, state, raw));
    });
  }

  authenticate(state, message) {
    const supplied = message.token;
    if (typeof supplied !== "string" || !TOKEN_PATTERN.test(supplied))
      return null;
    if (
      !state.origin &&
      message.transport === "native" &&
      equalSecret(supplied, this.nativeToken)
    )
      return { transport: "native", credential: "native" };
    for (const [browserId, token] of Object.entries(this.clientTokens))
      if (equalSecret(supplied, token))
        return {
          transport: "websocket",
          credential: "provisioned",
          browserId,
        };
    if (equalSecret(supplied, this.recoveryToken))
      return { transport: "websocket", credential: "recovery" };
    return null;
  }

  startHeartbeat() {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const [socket, state] of this.clients)
        if (Date.now() - state.lastSeen > 65000) socket.terminate();
    }, 15000);
    this.heartbeat.unref?.();
  }

  stopHeartbeat() {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  async handle(socket, state, raw) {
    let message;
    try {
      message = JSON.parse(raw.toString());
      if (!message || typeof message !== "object" || Array.isArray(message))
        throw new Error("Invalid bridge message.");
      state.lastSeen = Date.now();
      if (message.type === "authenticate") {
        if (!this.enabled)
          throw new Error(
            "Browser integration is disabled in Downbound settings.",
          );
        const authorization = this.authenticate(state, message);
        if (!authorization) {
          this.reply(socket, {
            type: "authentication-error",
            success: false,
            error:
              "This extension is not paired with this Downbound installation. Refresh its package in Browser integration, or use the recovery key.",
          });
          socket.close(1008, "Invalid pairing");
          return;
        }
        // Keep command ownership and the paired browser identity stable for
        // the lifetime of this socket. A different credential requires a
        // fresh connection; repeating the original handshake is harmless.
        if (state.authenticated && (
          state.transport !== authorization.transport ||
          state.credential !== authorization.credential ||
          state.authorizedBrowserId !== (authorization.browserId || null)
        )) {
          this.reply(socket, {
            type: "authentication-error",
            success: false,
            error: "Changing the pairing credential requires a new connection.",
          });
          state.authenticated = false;
          this.failBrowserCommands(socket);
          socket.close(1008, "Pairing changed");
          return;
        }
        state.authenticated = true;
        state.transport = authorization.transport;
        state.credential = authorization.credential;
        state.authorizedBrowserId = authorization.browserId || null;
        this.reply(socket, {
          type: "authenticated",
          success: true,
          protocol: 2,
        });
        return;
      }
      if (message.type === "ping") {
        this.reply(socket, {
          type: "pong",
          requestId: message.requestId,
          authenticated: state.authenticated && !!state.browserId,
        });
        return;
      }
      if (!this.enabled || !state.authenticated)
        throw new Error(
          "Connect through a provisioned local bridge, registered native host, or recovery key first.",
        );
      if (message.type === "hello") {
        const extensionProtocol = message.protocol == null ? 1 : message.protocol;
        if (![1, 2].includes(extensionProtocol))
          throw new Error("This browser extension protocol is not supported. Update the Downbound extension.");
        const browser = getBrowser(message.browserId);
        if (![CHROMIUM_ID, FIREFOX_ID].includes(message.extensionId))
          throw new Error("Unrecognized Downbound extension identity.");
        if (browser.family === "firefox" && message.extensionId !== FIREFOX_ID)
          throw new Error("Use the Firefox extension build.");
        if (
          browser.family === "chromium" &&
          message.extensionId !== CHROMIUM_ID
        )
          throw new Error("Use the Chromium extension build.");
        if (
          state.authorizedBrowserId &&
          state.authorizedBrowserId !== message.browserId
        )
          throw new Error(
            "This prepared extension credential belongs to a different browser.",
          );
        if (state.browserId && (state.browserId !== message.browserId ||
            state.extensionId !== message.extensionId ||
            state.protocol !== extensionProtocol))
          throw new Error("Changing the browser identity or protocol requires a new connection.");
        state.browserId = message.browserId;
        state.extensionId = message.extensionId;
        state.version = String(message.version || "").slice(0, 40);
        state.protocol = extensionProtocol;
        this.onHello({ ...state });
        this.reply(socket, {
          type: "hello-result",
          requestId: message.requestId,
          success: true,
          connected: true,
          protocol: 2,
          negotiatedProtocol: state.protocol,
          browserId: state.browserId,
          transport: state.transport,
          theme: this.theme,
          // Native messaging is a browser-authenticated bootstrap channel. It
          // provisions the browser-specific direct credential once, after
          // which reconnects do not depend on registry discovery.
          ...(state.transport === "native" &&
          TOKEN_PATTERN.test(this.clientTokens[state.browserId] || "")
            ? { pairingToken: this.clientTokens[state.browserId] }
            : {}),
        });
      } else if (!state.browserId)
        throw new Error(
          "Extension handshake is incomplete. Reconnect the extension.",
        );
      else if (message.type === "browser-download-result") {
        const pending = this.browserCommands.get(message.requestId);
        if (pending && pending.socket === socket) {
          clearTimeout(pending.timer);
          this.browserCommands.delete(message.requestId);
          pending.resolve(message);
        }
      } else if (["activity","activity-action","show-desktop"].includes(message.type)) {
        const now=Date.now(),last=state.lastActivityRequest||0;
        // Rapid pause -> resume is a legitimate sequence; rate-limit the
        // nonmutating refresh separately and cap command bursts.
        if(!state.activityWindow||now-state.activityWindow>=1000){state.activityWindow=now;state.activityCommands=0;}
        if(message.type==="activity"){if(now-last<150)throw new Error("Too many activity requests.");state.lastActivityRequest=now;}
        else if(++state.activityCommands>12)throw new Error("Too many activity commands.");
        let result;
        if(message.type==="activity"&&this.onActivity)result=this.onActivity(state.browserId);
        else if(message.type==="activity-action"&&this.onActivityAction)result=await this.onActivityAction(state.browserId,message.id,message.action,message.expected);
        else if(message.type==="show-desktop"&&this.onShowDesktop){this.onShowDesktop();result={opened:true};}
        else throw new Error("Update Downbound for browser activity.");
        this.reply(socket,{type:message.type+"-result",requestId:message.requestId,success:true,...result});
      } else if (message.type === "download-status") {
        const result = await this.onDownloadStatus(
          {
            transferId: boundedString(
              message.transferId,
              100,
              "Browser transfer identity",
              { optional: false },
            ),
            source: state.browserId,
          },
          { sessionId: state.sessionId },
        );
        this.reply(socket, {
          type: "download-status-result",
          requestId: message.requestId,
          success: true,
          ...result,
        });
      } else if (message.type === "browser-payload") {
        const result = await this.onBrowserPayload(message, state.sessionId);
        this.reply(socket, {
          type: "browser-payload-result",
          requestId: message.requestId,
          success: true,
          ...result,
        });
      } else if (message.type === "social-batch") {
        const page = boundedString(message.page, 8192, "Page URL", {
          optional: false,
        });
        if (
          !Array.isArray(message.urls) ||
          !message.urls.length ||
          message.urls.length > 500
        )
          throw new Error("Send between 1 and 500 social posts per batch.");
        const urls = message.urls.map((url) =>
          boundedString(url, 512, "Social post URL", { optional: false }),
        );
        const result = await this.onSocialBatch(page, urls);
        this.reply(socket, {
          type: "social-batch-result",
          requestId: message.requestId,
          success: true,
          ...result,
        });
      } else if (message.type === "download") {
        if (state.pendingRequests.size >= 20)
          throw new Error(
            "Too many browser downloads are being handed off. Try again shortly.",
          );
        const key =
          message.requestId == null
            ? randomUUID()
            : boundedString(message.requestId, 100, "Request identity", {
                optional: false,
              });
        if (state.pendingRequests.has(key))
          throw new Error(
            "A browser request with this identity is already pending.",
          );
        state.pendingRequests.add(key);
        try {
          const playback = message.playback == null
            ? undefined
            : validatePlaybackSelection(
                message.playback,
                message.page || message.playback.postUrl,
              );
          if (
            message.playback != null &&
            (!playback || message.kind !== "media" || playback.streamUrl !== message.url)
          )
            throw new Error("The active social video could not be verified. Open its post in Media Studio.");
          let websiteAttribution;
          let liveRecordingSeconds;
          if(message.websiteAttribution!==undefined){
            if(message.kind!=="media"||message.url!==message.page||message.privateSession||message.playback||message.overlaySelection||message.overlayFormats||message.overlayAnalysisId||message.intercepted||!message.transferId)throw Error("Invalid website attribution handoff.");
            if(![60,300,900,1800,3600].includes(message.liveRecordingSeconds))throw Error("Choose a supported live recording duration.");
            liveRecordingSeconds=message.liveRecordingSeconds;
            websiteAttribution=require("../media/MseManifestMatcher").normalizeEvidence(message.websiteAttribution);
          }
          const result = await this.onDownloadRequest(
            {
              url: boundedString(message.url, 8192, "Download URL", {
                optional: false,
              }),
              filename: boundedString(message.filename, 512, "Filename"),
              headers: cleanHeaders(message.headers),
              cookieJar: normalizeCookieJar(message.cookieJar),
              page: boundedString(message.page, 8192, "Browser page URL"),
              mimeType: boundedString(message.mimeType, 200, "Media type"),
              kind: message.kind === "media" ? "media" : "file",
              ...(websiteAttribution?{websiteAttribution,liveRecordingSeconds}:{}),
              playback: playback ? {
                ...playback,
                ...(Number.isSafeInteger(message.playback.tabId) && message.playback.tabId >= 0
                  ? { tabId: message.playback.tabId }
                  : {}),
                ...(Number.isSafeInteger(message.playback.frameId) && message.playback.frameId >= 0
                  ? { frameId: message.playback.frameId }
                  : {}),
              } : undefined,
              intercepted: message.intercepted === true,
              overlaySelection: Boolean(playback && message.overlaySelection === true),
              overlayFormats: message.overlayFormats === true,
              overlayAnalysisId: boundedString(message.overlayAnalysisId, 36, "Analysis ID"),
              overlayFormatId: boundedString(message.overlayFormatId, 100, "Format ID"),
              retainsBrowserCopy: message.retainsBrowserCopy === true,
              privateSession: message.privateSession === true,
              transferId:
                typeof message.transferId === "string"
                  ? message.transferId.slice(0, 100)
                  : null,
              source: state.browserId,
            },
            { sessionId: state.sessionId },
          );
          this.reply(socket, {
            type: "download-result",
            requestId: message.requestId,
            success: true,
            ...result,
          });
        } finally {
          state.pendingRequests.delete(key);
        }
      } else if (message.type === "media-detected") {
        if (
          typeof message.url === "string" &&
          /^https?:\/\//.test(message.url) &&
          message.url.length < 8192
        )
          this.onMediaDetected({
            url: message.url,
            streamUrl:
              typeof message.streamUrl === "string" &&
              message.streamUrl.length < 8192 &&
              /^https?:\/\//.test(message.streamUrl)
                ? message.streamUrl
                : message.url,
            pageUrl:
              typeof message.pageUrl === "string" &&
              message.pageUrl.length < 8192 &&
              /^https?:\/\//.test(message.pageUrl)
                ? message.pageUrl
                : undefined,
            audioStreamUrl: boundedString(message.audioStreamUrl, 8192, "Playback audio track"),
            postUrl:
              typeof message.postUrl === "string" &&
              message.postUrl.length < 8192 &&
              /^https?:\/\//.test(message.postUrl)
                ? message.postUrl
                : undefined,
            title: String(message.title || "").slice(0, 240),
            thumbnailUrl: boundedString(message.thumbnailUrl, 8192, "Playback thumbnail"),
            captureBinding: boundedString(message.captureBinding, 32, "Playback binding"),
            captureId: boundedString(message.captureId, 64, "Playback capture identity"),
            site: boundedString(message.site, 20, "Social platform"),
            sourceType: boundedString(message.sourceType, 20, "Playback source type"),
            width: Number.isSafeInteger(message.width) ? message.width : null,
            height: Number.isSafeInteger(message.height) ? message.height : null,
            duration: Number.isFinite(message.duration) ? message.duration : null,
            responseMetadata: cleanPlaybackResponseMetadata(message.responseMetadata),
            tabId: Number.isSafeInteger(message.tabId) ? message.tabId : null,
            frameId: Number.isSafeInteger(message.frameId) ? message.frameId : 0,
            mimeType: boundedString(
              message.mimeType,
              100,
              "Media response type",
            ),
            headers: cleanHeaders(message.headers),
            source: state.browserId,
            extensionProtocol: state.protocol || 1,
            detectedAt: Date.now(),
          });
      } else throw new Error("Unsupported bridge action.");
    } catch (error) {
      this.reply(socket, {
        type: "error",
        requestId: message?.requestId,
        success: false,
        error: error.message,
      });
    }
  }
  reply(socket, data) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
  }
  browserDownload(browserId, options) {
    const state = [...this.clients.values()].find(
      (value) => value.authenticated && value.browserId === browserId,
    );
    if (!state) return Promise.resolve({ success: false, missing: true });
    return this.downloadCommand(
      state.sessionId,
      "download-in-browser",
      "",
      options,
    );
  }
  browserFetch(browserId, options) {
    const state = [...this.clients.values()].find(
      (value) => value.authenticated && value.browserId === browserId,
    );
    if (!state) return Promise.resolve({ success: false, missing: true });
    return this.downloadCommand(
      state.sessionId,
      "fetch-in-browser",
      "",
      options,
    );
  }
  failBrowserCommands(socket) {
    for (const [requestId, pending] of this.browserCommands) {
      if (pending.socket !== socket) continue;
      clearTimeout(pending.timer);
      this.browserCommands.delete(requestId);
      pending.resolve({ success: false, error: "Browser disconnected before the command finished." });
    }
  }
  downloadCommand(sessionId, action, transferId, options = {}) {
    const session = [...this.clients.entries()].find(
      ([socket, state]) =>
        state.sessionId === sessionId &&
        state.authenticated &&
        state.browserId &&
        socket.readyState === WebSocket.OPEN,
    );
    if (!session) return Promise.resolve({ success: false, missing: true });
    const [socket] = session;
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timeoutMs = action === "fetch-in-browser" ? 3 * 60 * 60 * 1000 : 8000;
      const timer = setTimeout(() => {
        this.browserCommands.delete(requestId);
        resolve({ success: false, error: "Browser command timed out." });
      }, timeoutMs);
      this.browserCommands.set(requestId, { resolve, timer, socket });
      this.reply(socket, {
        type: "browser-download-command",
        requestId,
        action,
        ...(["download-in-browser", "fetch-in-browser"].includes(action)
          ? { url: options.url, filename: options.filename, page: options.page }
          : {}),
        transferId: String(transferId),
      });
    });
  }
  publishActivity() {
    if(!this.enabled||!this.onActivity)return;
    const cached=new Map();
    for(const [socket,state] of this.clients){
      if(!state.authenticated||!state.browserId||state.protocol!==2||socket.readyState!==WebSocket.OPEN||socket.bufferedAmount>65536)continue;
      if(!cached.has(state.browserId))cached.set(state.browserId,this.onActivity(state.browserId));
      const value=cached.get(state.browserId),encoded=JSON.stringify(value);
      if(state.activitySnapshot===encoded)continue;
      state.activitySnapshot=encoded;this.reply(socket,{type:"activity-update",...value});
    }
  }
  setTheme(theme) {
    this.theme = theme || null;
    if (!this.theme) return;
    for (const [socket, state] of this.clients)
      if (
        state.authenticated &&
        state.browserId &&
        socket.readyState === WebSocket.OPEN
      )
        this.reply(socket, { type: "theme", theme: this.theme });
  }
  status() {
    const sessions = [...this.clients.values()]
      .filter(
        (client) =>
          client.authenticated &&
          client.browserId &&
          Date.now() - client.lastSeen < 65000,
      )
      .map(({ browserId, transport, version, protocol, lastSeen, credential }) => ({
        browserId,
        transport,
        version,
        protocol: protocol || 1,
        lastSeen,
        credential,
      }));
    return {
      running: !!this.server?.address(),
      enabled: this.enabled,
      port: this.port,
      protocol: 2,
      clients: sessions.length,
      sessions,
      error: this.error?.message || null,
    };
  }
  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled)
      for (const socket of this.clients.keys())
        socket.close(1008, "Browser integration disabled");
  }
  async close() {
    this.stopHeartbeat();
    for (const pending of this.browserCommands.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ success: false, error: "Desktop bridge closed." });
    }
    this.browserCommands.clear();
    if(this.explicitExit){
      const notice=JSON.stringify({type:"desktop-exited",success:false,error:"Downbound is closed. Open it to reconnect."});
      await Promise.all([...this.clients].map(([socket,state])=>new Promise(resolve=>{
        if(!state.authenticated||!state.browserId||socket.readyState!==WebSocket.OPEN)return resolve();
        const timer=setTimeout(resolve,300);
        socket.send(notice,()=>{clearTimeout(timer);resolve();});
      })));
    }
    for (const socket of this.clients.keys()) socket.terminate();
    this.clients.clear();
    if (!this.server) return;
    await new Promise((resolve) => {
      try {
        this.server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}
module.exports = {
  WebSocketServer,
  equalSecret,
  loopbackHost,
  allowedOrigin,
  cleanHeaders,
};
