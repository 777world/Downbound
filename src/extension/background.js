/* Shared extension implementation. Browser-specific config is generated at packaging. */
if (typeof importScripts === "function")
  importScripts(
    "config.js",
    "download-preferences.js",
    "download-interceptor.js",
    "stream-detection.js",
    "media-attribution.js",
    "website-frame-identity.js",
    "social-links.js",
    "site-downloads.js",
    "browser-transfer.js",
    "image-collection.js",
  );
const api = globalThis.browser || globalThis.chrome;
const action = api.action || api.browserAction;
let activitySnapshot=null,iconGeneration=0,iconBitmap=null,iconState="",desktopExplicitlyClosed=false;
async function paintActivityIcon(active,percent){
  const key=active?(Number.isInteger(percent)?"p"+percent:"unknown"):"idle";
  if(key===iconState)return;iconState=key;
  const generation=++iconGeneration;
  if(!action?.setIcon)return;
  try{
    if(!active){await action.setIcon({path:{16:"icons/icon16.png",32:"icons/icon48.png"}});return;}
    iconBitmap??=fetch(api.runtime.getURL("icons/icon48.png")).then(r=>r.blob()).then(b=>createImageBitmap(b));
    const bitmap=await iconBitmap;
    if(generation!==iconGeneration)return;
    const images={};
    for(const size of [16,32,48]){
      const canvas=typeof OffscreenCanvas==="function"?new OffscreenCanvas(size,size):Object.assign(document.createElement("canvas"),{width:size,height:size});
      const ctx=canvas.getContext("2d"),center=size/2,r=size*.43,thick=Math.max(1.5,size*.10);
      ctx.clearRect(0,0,size,size);
      ctx.drawImage(bitmap,size*.19,size*.19,size*.62,size*.62);
      ctx.lineWidth=thick;ctx.lineCap="round";
      ctx.beginPath();ctx.strokeStyle="#657282";ctx.arc(center,center,r,0,2*Math.PI);ctx.stroke();
      ctx.beginPath();ctx.strokeStyle="#C6E4FF";ctx.arc(center,center,r,-Math.PI/2,-Math.PI/2+2*Math.PI*(Number.isInteger(percent)?Math.max(.035,Math.min(1,percent/100)):.24));ctx.stroke();
      images[size]=ctx.getImageData(0,0,size,size);
    }
    if(generation===iconGeneration)await action.setIcon({imageData:images});
  }catch{iconState="";/* Keep the browser-native badge if canvas is unavailable. */}
}
function renderActivityBadge(value){
  activitySnapshot=value||null;
  const n=Number(value?.activeCount)||0,p=value?.percent;
  const text=n?(Number.isInteger(p)?String(p)+"%":String(Math.min(99,n))):"";
  void paintActivityIcon(n>0,p);
  Promise.resolve(action?.setBadgeText({text})).catch(()=>{});
  Promise.resolve(action?.setBadgeBackgroundColor({color:"#465B70"})).catch(()=>{});
  Promise.resolve(action?.setTitle({title:n?"Downbound · "+n+" active"+(Number.isInteger(p)?" · "+p+"%":""):"Downbound"})).catch(()=>{});
}
const EXTENSION_ENABLED_KEY = "downboundExtensionEnabled";
const PLAYBACK_HANDOFF_TIMEOUT_MS = 2000;
// Fail closed until the preference is available, so disabling the assistant
// never leaves a short interception window on service-worker restart.
let extensionEnabled = false;
const extensionEnableRead = api.storage.local
  .get([EXTENSION_ENABLED_KEY])
  .then((data) => {
    extensionEnabled = data[EXTENSION_ENABLED_KEY] !== false;
  })
  .catch(() => {
    extensionEnabled = false;
  });
api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[EXTENSION_ENABLED_KEY]) return;
  extensionEnabled = changes[EXTENSION_ENABLED_KEY].newValue !== false;
  if (!extensionEnabled) {
    // Fully detach the bridge and restore any ambiguous intercepted downloads
    // rather than merely hiding the popup while the background keeps working.
    resetConnection("Browser integration was switched off.");
    rejectPending(new Error("Browser integration was switched off."));
    interceptor?.disconnected().catch(() => {});
    renderActivityBadge(null);
    detected.clear(); websiteNetwork.clear(); websiteFrames.clear();
    capturedPlayback.clear();
    captureChecks.clear();
    responseMetadataCache.clear();
    facebookRequestChecks.clear();
  } else connect().catch((error) => update({ error: error.message }));
});
const packagedConfig = globalThis.DOWNBOUND_CONFIG || {};
const pending = new Map();
let activeBrowserCommands = 0;
const detected = new Map();
const websiteFrames = new Map();
function rememberWebsiteFrame(sender){
 if(sender.id!==api.runtime.id||sender.tab?.incognito||!Number.isInteger(sender.tab?.id)||sender.tab.id<0||!Number.isInteger(sender.frameId)||sender.frameId<0||!validUrl(sender.url))return false;
 const id=sender.tab.id;let frames=websiteFrames.get(id);if(!frames){if(websiteFrames.size>=128)websiteFrames.delete(websiteFrames.keys().next().value);frames=new Map();websiteFrames.set(id,frames)}
 const documentId=globalThis.DownboundWebsiteFrameIdentity.normalizeDocumentId(sender.documentId);
 if(!frames.has(sender.frameId)&&frames.size>=24)return false;
 const previous=frames.get(sender.frameId);if(documentId){frames.set(sender.frameId,documentId);if(previous&&previous!==documentId)globalThis.DownboundWebsiteFrameIdentity.clearReplacedDocument(websiteNetwork,id,sender.frameId,documentId)}else if(!frames.has(sender.frameId))frames.set(sender.frameId,null);
 return true;
}
const websiteNetwork = new Map();
const WEBSITE_NETWORK_TTL=180000;
function clearWebsiteNetwork(tabId){for(const [key,e] of websiteNetwork)if(e.tabId===tabId)websiteNetwork.delete(key)}
function rememberWebsiteNetwork(details,mime){
 if(!Number.isInteger(details.tabId)||details.tabId<0||!Number.isInteger(details.frameId)||details.incognito||![200,206].includes(details.statusCode))return;
 const url=globalThis.DownboundMediaAttribution.normalize(details.url);if(!url||!url.startsWith("https:")||url.length>4096)return;
 const pathname=new URL(url).pathname,m=String(mime).toLowerCase();
 const type=/mpegurl/.test(m)||/\.m3u8$/i.test(pathname)?"hls":/dash\+xml/.test(m)||/\.mpd$/i.test(pathname)?"dash":/^(audio|video)\//.test(m)||/\.(?:m4s|mp4|ts|webm|aac|m4a|mp3|cmfv|cmfa)$/i.test(pathname)?"segment":null;
 if(!type)return;
 const documentId=globalThis.DownboundWebsiteFrameIdentity.normalizeDocumentId(details.documentId);
 const key=JSON.stringify([details.tabId,details.frameId,documentId,url]);
 websiteNetwork.delete(key);websiteNetwork.set(key,{url,type,tabId:details.tabId,frameId:details.frameId,documentId,time:Date.now()});
 while(websiteNetwork.size>2000)websiteNetwork.delete(websiteNetwork.keys().next().value);
}
function websiteEvidence(tabId,frameId,documentId,tracks){
 const now=Date.now(),observed=[];
 for(const [key,e] of websiteNetwork){if(now-e.time>WEBSITE_NETWORK_TTL){websiteNetwork.delete(key);continue}if(e.tabId===tabId&&e.frameId===frameId&&globalThis.DownboundWebsiteFrameIdentity.belongsToDocument(e,documentId))observed.push(e)}
 const known=new Set(observed.filter(e=>e.type==="segment").map(e=>e.url));
 const clean=tracks.map(t=>({kind:t.mime.split("/")[0],urls:t.urls.filter(u=>known.has(u)),unattributed:t.unattributed+t.urls.filter(u=>!known.has(u)).length}));
 const candidates=globalThis.DownboundMediaAttribution.rankManifestCandidates(observed.filter(e=>e.type!=="segment").map(({url,type})=>({url,type})),clean.flatMap(t=>t.urls));
 const eligible=clean.length>0&&clean.length<=2&&clean.some(t=>t.kind==="video")&&new Set(clean.map(t=>t.kind)).size===clean.length&&clean.every(t=>t.urls.length&&t.unattributed===0)&&candidates.length>0&&candidates.length<=4;
 return {tracks:clean,candidates,eligible};
}

// Keep short-lived ownership identifiers across popup closes. The desktop
// also deduplicates these IDs, including after a lost acknowledgement.
const imageHandoffs = new Map();
const IMAGE_HANDOFF_TTL = 10 * 60 * 1000;
function imageHandoff(tab, url) {
  const now=Date.now(), key=JSON.stringify([tab.id,tab.url,url]);
  for(const [id,entry] of imageHandoffs)if(entry.expires<=now&&!entry.pending)imageHandoffs.delete(id);
  let entry=imageHandoffs.get(key);
  if(!entry){
    if(imageHandoffs.size>=2000)throw Error("Too many recent image handoffs. Check the desktop queue before continuing.");
    entry={id:"image-"+crypto.randomUUID(),expires:now+IMAGE_HANDOFF_TTL,pending:false,accepted:false};
    imageHandoffs.set(key,entry);
  }
  return entry;
}
const MAX_DETECTIONS = 200;
const capturedPlayback = new Map();
const captureChecks = new Map();
const responseMetadataCache = new Map();
const facebookRequestChecks = new Map();
function responseMimeKey(tabId, frameId, url) {
  return `${tabId}|${frameId}|${url}`;
}
function observedResponseMetadata(tabId, frameId, url) {
  const key = responseMimeKey(tabId, frameId, url);
  const entry = responseMetadataCache.get(key);
  if (!entry || Date.now() - entry.time > 3 * 60 * 1000) {
    responseMetadataCache.delete(key);
    return null;
  }
  const { time, ...metadata } = entry;
  return { ...metadata, observedAt: time };
}
function captureResponseMetadata(details, rawHeaders) {
  const get = (name) =>
    rawHeaders?.find((header) => String(header.name).toLowerCase() === name)
      ?.value;
  const mimeType = String(get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const statusCode = Number(details.statusCode);
  const contentLength = Number(get("content-length"));
  const contentRange = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
    String(get("content-range") || ""),
  );
  const range = contentRange?.slice(1).map(Number);
  const rangeObserved = Boolean(
    statusCode === 206 &&
    range?.every(Number.isSafeInteger) &&
    range[0] <= range[1] &&
    range[1] < range[2],
  );
  const totalSize = rangeObserved
    ? range[2]
    : statusCode === 200 &&
        Number.isSafeInteger(contentLength) &&
        contentLength > 0
      ? contentLength
      : 0;
  const etag = String(get("etag") || "").slice(0, 512);
  const lastModified = String(get("last-modified") || "").slice(0, 128);
  const acceptRanges = /(?:^|,)\s*bytes\s*(?:,|$)/i.test(
    String(get("accept-ranges") || ""),
  );
  const representationDigest = String(get("repr-digest") || "").slice(0, 512);
  const contentDigest = String(get("content-digest") || "").slice(0, 512);
  const digest = String(get("digest") || "").slice(0, 512);
  const checksum = String(get("x-checksum-sha256") || "").slice(0, 128);
  if (
    !Number.isInteger(details.tabId) ||
    details.tabId < 0 ||
    !Number.isInteger(details.frameId) ||
    details.frameId < 0 ||
    ![200, 206].includes(statusCode) ||
    (statusCode === 206 && !rangeObserved) ||
    totalSize <= 0 ||
    ![
      "video/mp4",
      "video/webm",
      "video/quicktime",
      "application/vnd.apple.mpegurl",
      "application/x-mpegurl",
      "application/dash+xml",
    ].includes(mimeType) ||
    !details.url?.startsWith("https://")
  )
    return;
  const key = responseMimeKey(details.tabId, details.frameId, details.url);
  responseMetadataCache.delete(key);
  responseMetadataCache.set(key, {
    mimeType,
    statusCode,
    totalSize,
    acceptRanges,
    rangeObserved,
    etag,
    lastModified,
    ...(representationDigest ? { representationDigest } : {}),
    ...(contentDigest ? { contentDigest } : {}),
    ...(digest ? { digest } : {}),
    ...(checksum ? { checksum } : {}),
    time: Date.now(),
  });
  for (const [storedKey, value] of responseMetadataCache)
    if (Date.now() - value.time > 3 * 60 * 1000)
      responseMetadataCache.delete(storedKey);
  while (responseMetadataCache.size > 500)
    responseMetadataCache.delete(responseMetadataCache.keys().next().value);
}
// Passive observation only: never initiate a video transfer or wake the desktop.
// Capture only a verified active element's source, with its post and rendition.
async function forwardPlayback({
  playback,
  tabId,
  frameId = 0,
  responseMetadata,
  refresh = false,
}) {
  const links = globalThis.DownboundSocialLinks;
  const observed =
    responseMetadata ||
    observedResponseMetadata(tabId, frameId, playback?.streamUrl);
  const withMime = playback && {
    ...playback,
    mimeType: playback.mimeType || observed?.mimeType,
  };
  const selection = links.validatePlaybackSelection(
    withMime,
    playback?.postUrl,
  );
  if (!selection || !extensionEnabled || !state.connected) return false;
  const key = `${tabId}|${frameId}|${selection.captureId}|${selection.streamUrl}`;
  const now = Date.now();
  const fingerprint = observed
    ? JSON.stringify(
        Object.fromEntries(
          Object.entries(observed).filter(([name]) => name !== "observedAt"),
        ),
      )
    : "";
  const last = capturedPlayback.get(key);
  // A media element can first be reported before its response headers arrive.
  // Suppress duplicate player/range events, but permit one later enriched
  // event so the desktop can use already-observed size and validator evidence.
  if (!refresh && last && now - last.time < 5000 && last.fingerprint === fingerprint)
    return true;
  capturedPlayback.set(key, { time: now, fingerprint });
  while (capturedPlayback.size > 80)
    capturedPlayback.delete(capturedPlayback.keys().next().value);
  try {
    let headers = {
      "User-Agent": globalThis.navigator?.userAgent || "",
      Referer: selection.postUrl,
      Accept: "*/*",
    };
    if (
      (
        await globalThis.DownboundDownloadPreferences.get(
          api,
          selection.postUrl,
          selection.streamUrl,
        )
      ).includeSiteCookies
    )
      headers = await withSiteCookies(selection.streamUrl, headers, {
        pageUrl: selection.postUrl,
        tabId,
        frameId,
      });
    if (!state.connected || !extensionEnabled) {capturedPlayback.delete(key);return false;}
    sendRaw({
        type: "media-detected",
        ...selection,
        ...(observed ? { responseMetadata: observed } : {}),
        url: selection.streamUrl,
        pageUrl: selection.postUrl,
        tabId,
        frameId,
        headers,
      });
    return true;
  } catch {
    capturedPlayback.delete(key);
    /* A disconnected browser still uses ordinary analysis. */
    return false;
  }
}
async function captureVideoResponse(details, mimeType, stream) {
  if (
    !extensionEnabled ||
    !state.connected ||
    details.tabId < 0 ||
    details.frameId < 0
  )
    return;
  // Deduplicate BEFORE asynchronous tab messaging: media players often make
  // repeated range requests and should never flood the browser worker.
  const key = details.tabId + "|" + details.frameId + "|" + details.url;
  if ((captureChecks.get(key) || 0) > Date.now() - 30000) return;
  captureChecks.set(key, Date.now());
  while (captureChecks.size > 100)
    captureChecks.delete(captureChecks.keys().next().value);
  try {
    const tab = await api.tabs.get(details.tabId);
    if (
      !tab ||
      tab.incognito ||
      !["tiktok", "instagram", "facebook"].includes(
        globalThis.DownboundSocialLinks.socialSite(tab.url),
      )
    )
      return;
    const reported = await api.tabs
      .sendMessage(
        details.tabId,
        {
          type: "downbound:active-playback",
          sourceUrl: details.url,
          sourceType:
            stream === "hls" || stream === "dash" ? stream : undefined,
          mimeType: String(mimeType).split(";")[0].trim().toLowerCase(),
        },
        { frameId: details.frameId },
      )
      .catch(() => null);
    const playback = reported?.playback;
    if (!playback?.postUrl || playback.streamUrl !== details.url) return;
    await forwardPlayback({
      playback: { ...playback, mimeType },
      tabId: details.tabId,
      frameId: details.frameId,
      responseMetadata: observedResponseMetadata(
        details.tabId,
        details.frameId,
        details.url,
      ),
    });
  } catch {
    /* Tabs may navigate while the response arrives. */
  }
}
async function captureFacebookPlayerResponse(details, contentType) {
  if (
    !extensionEnabled ||
    details.tabId < 0 ||
    details.frameId < 0 ||
    ![200, 206].includes(Number(details.statusCode)) ||
    !["video/mp4", "audio/mp4"].includes(
      String(contentType).split(";")[0].trim().toLowerCase(),
    )
  )
    return;
  let pathname = "";
  try {
    pathname = new URL(details.url).pathname;
  } catch {
    return;
  }
  if (!/\.mp4$/i.test(pathname)) return;
  try {
    const tab = await api.tabs.get(details.tabId);
    if (
      !tab ||
      tab.incognito ||
      globalThis.DownboundSocialLinks.socialSite(tab.url) !== "facebook"
    )
      return;
    let result;
    for (const delay of [0, 300, 900, 1800]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const current = await api.tabs.get(tab.id);
      if (current.url !== tab.url) return;
      result = await api.tabs
        .sendMessage(
          tab.id,
          {
            type: "downbound:resolve-facebook-request-source",
            sourceUrl: details.url,
            statusCode: details.statusCode,
            contentType,
          },
          { frameId: 0 },
        )
        .catch(() => null);
      if (result?.playback) break;
    }
    const playback = globalThis.DownboundSocialLinks.validatePlaybackSelection(
      result?.playback,
      tab.url,
    );
    if (!playback) return;

    const key = `${tab.id}|${playback.postUrl}|${playback.streamUrl}`;
    const now = Date.now();
    if ((facebookRequestChecks.get(key) || 0) > now - 30000) return;
    facebookRequestChecks.set(key, now);
    while (facebookRequestChecks.size > 100)
      facebookRequestChecks.delete(facebookRequestChecks.keys().next().value);

    if (state.connected)
      await forwardPlayback({
        playback,
        tabId: tab.id,
        frameId: 0,
        // Byte-window response metadata does not describe the complete object.
        ...(!globalThis.DownboundSocialLinks.isFacebookByteRangeRequest(
          details.url,
        )
          ? {
              responseMetadata: observedResponseMetadata(
                tab.id,
                0,
                playback.streamUrl,
              ),
            }
          : {}),
      });
  } catch {
    /* The page can navigate while its video response is being reported. */
  }
}
const { addDetection, classifyMediaResponse } =
  globalThis.DownboundStreamDetection;
let nativePort,
  socket,
  connecting,
  connectResolve,
  connectReject,
  connectTimeout,
  heartbeat,
  activeTransport,
  attempt;
let reconnectTimer;
let reconnectAttempts = 0;
let connectionGeneration = 0;
let state = { connected: false, transport: null, error: null };
let currentTheme = null;
let browserId =
  packagedConfig.browserId || globalThis.DOWNBOUND_BROWSER || "chrome";
let pairingKey = "";
let interceptor;
const validUrl = (value) => {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};
const validPairingKey = (value) => /^[a-f0-9]{64}$/i.test(value || "");
const hasHeader = (headers, name) =>
  Object.keys(headers || {}).some((key) => key.toLowerCase() === name);
async function withSiteCookies(url, headers = {}, context = {}, onCookies) {
  if (hasHeader(headers, "cookie") || !api.cookies?.getAll) return headers;
  try {
    const { includeSiteCookies } =
      await globalThis.DownboundDownloadPreferences.get(
        api,
        context.pageUrl || url,
        url,
      );
    if (!includeSiteCookies) return headers;
    const cookies = await globalThis.DownboundDownloadInterceptor.getCookies(
      api,
      url,
      context,
    );
    if (typeof onCookies === "function")
      onCookies(
        globalThis.DownboundDownloadInterceptor.cookieJarFrom(cookies),
      );
    const cookie = globalThis.DownboundDownloadInterceptor.cookieHeader(cookies);
    if (!cookie) return headers;
    return { ...headers, Cookie: cookie };
  } catch {
    // Restricted stores and missing permissions fall back to ordinary browser
    // handling instead of failing the handoff.
    return headers;
  }
}
const requestId = () => crypto.randomUUID();
function update(next) {
  state = { ...state, ...next };if(next.connected===false)renderActivityBadge(null);
}
function scheduleReconnect() {
  if (!extensionEnabled || reconnectTimer || (desktopExplicitlyClosed&&!pairingKey)) return;
  const delay = Math.min(30000, 1500 * 2 ** Math.min(reconnectAttempts, 4));
  reconnectAttempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect().catch((error) => update({ error: error.message }));
  }, delay);
}
function rejectPending(error) {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    const failure = new Error(
      error?.message || error || "Desktop connection lost.",
    );
    failure.ambiguous = true;
    entry.reject(failure);
  }
  pending.clear();
}
function stopHeartbeat() {
  clearInterval(heartbeat);
  heartbeat = null;
}
function closeSocket() {
  if (!socket) return;
  const current = socket;
  socket = null;
  current.onopen = null;
  current.onmessage = null;
  current.onerror = null;
  current.onclose = null;
  try {
    current.close();
  } catch {
    /* already closed */
  }
}
function closeNative() {
  if (!nativePort) return;
  const current = nativePort;
  nativePort = null;
  try {
    current.disconnect();
  } catch {
    /* already disconnected */
  }
}
function sendRaw(message) {
  if (activeTransport === "native" && nativePort)
    nativePort.postMessage(message);
  else if (
    activeTransport === "websocket" &&
    socket?.readyState === WebSocket.OPEN
  )
    socket.send(JSON.stringify(message));
  else throw new Error("Downbound is not connected.");
}
function hello() {
  sendRaw({
    type: "hello",
    requestId: requestId(),
    browserId,
    extensionId: api.runtime.id,
    version: api.runtime.getManifest().version,
    protocol: 2,
  });
}
function applyTheme(theme) {
  if (!theme || typeof theme !== "object" || !theme.colors) return;
  currentTheme = theme;
  Promise.resolve(api.storage.local.set({ downboundTheme: theme })).catch(
    () => {},
  );
  interceptor?.theme?.(theme);
}
function connectionReady(message) {
  desktopExplicitlyClosed=false;
  clearTimeout(connectTimeout);
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectAttempts = 0;
  if (validPairingKey(message.pairingToken)) {
    // A successful browser-brokered native handshake can securely bootstrap
    // the direct credential. All later reconnects bypass registry discovery.
    pairingKey = message.pairingToken;
    api.storage.local
      .set({
        pairingKey,
        browserId,
        pairingOverride: false,
        provisionedProtocol: 2,
      })
      .catch(() => {
        // Native transport remains usable if the private browser store rejects
        // persistence. Do not disconnect a working session in that case.
      });
  }
  update({ connected: true, transport: message.transport, error: null });
  if (message.theme) applyTheme(message.theme);
  connectResolve?.(state);
  connecting = null;
  connectResolve = null;
  connectReject = null;
  attempt = null;
  stopHeartbeat();
  heartbeat = setInterval(() => {
    try {
      sendRaw({ type: "ping", requestId: requestId() });
      interceptor?.reconnect().catch(() => {});
    } catch {
      connectionLost("Desktop connection lost.");
    }
  }, 25000);
  interceptor?.reconnect().catch((error) => update({ error: error.message }));
}
function deliver(message) {
  if(message.type==="desktop-exited"){desktopExplicitlyClosed=true;resetConnection(message.error);rejectPending(new Error(message.error));update({error:message.error});scheduleReconnect();return;}
  if (message.type === "activity-update") {if(extensionEnabled&&state.connected)renderActivityBadge(message);return;}
  if (message.type === "theme") {
    applyTheme(message.theme);
    return;
  }
  if (message.type === "browser-download-command") {
    if (!interceptor) return;
    const generation = connectionGeneration;
    const transport = activeTransport;
    activeBrowserCommands++;
    Promise.resolve()
      .then(() => interceptor.command(message))
      .catch(error => ({ success: false, error: error.message }))
      .then(result => {
        // A reply belongs to the connection that issued the command.
        // A reconnect cannot settle a command from a previous session.
        if (generation !== connectionGeneration || transport !== activeTransport) return;
        sendRaw({
          type: "browser-download-result",
          requestId: message.requestId,
          transferId: message.transferId,
          ...result,
        });
      })
      .catch(() => {})
      .finally(() => { activeBrowserCommands--; });
    return;
  }
  if (message.type === "hello-result" && message.success) {
    connectionReady(message);
  } else if (message.type === "transport-error") {
    // The native launcher stays alive while it starts/reconnects the desktop.
    // Keep the attempt open rather than tearing down the only cold-start path.
    update({
      connected: false,
      error: message.error || "Desktop bridge unavailable.",
    });
    if (!connecting) connectionLost(state.error);
    return;
  } else if (message.type === "authentication-error") {
    transportFailed(
      activeTransport,
      message.error || "Desktop authentication failed.",
      connectionGeneration,
    );
    return;
  } else if (
    message.type === "error" &&
    connecting &&
    !pending.has(message.requestId)
  ) {
    transportFailed(
      activeTransport,
      message.error || "Desktop handshake failed.",
      connectionGeneration,
    );
    return;
  }
  const entry = pending.get(message.requestId);
  if (entry) {
    clearTimeout(entry.timer);
    pending.delete(message.requestId);
    if (message.success) entry.resolve(message);
    else {
      const failure = new Error(
        message.error || "Downbound rejected the request.",
      );
      failure.definitive = true;
      entry.reject(failure);
    }
  }
}
function connectionLost(error) {
  stopHeartbeat();
  activeTransport = null;
  closeSocket();
  closeNative();
  update({ connected: false, transport: null, error: error?.message || error });
  rejectPending(error);
  interceptor?.disconnected().catch(() => {});
  scheduleReconnect();
}
function failAttempt(error) {
  const failure = error instanceof Error ? error : new Error(String(error));
  clearTimeout(connectTimeout);
  update({ connected: false, transport: null, error: failure.message });
  const reject = connectReject;
  connecting = null;
  connectResolve = null;
  connectReject = null;
  attempt = null;
  activeTransport = null;
  reject?.(failure);
  scheduleReconnect();
}
function resetConnection(reason = "Connection restarted.") {
  connectionGeneration++;
  clearTimeout(connectTimeout);
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  stopHeartbeat();
  closeSocket();
  closeNative();
  const reject = connectReject;
  connecting = null;
  connectResolve = null;
  connectReject = null;
  attempt = null;
  activeTransport = null;
  update({ connected: false, transport: null });
  reject?.(new Error(reason));
}
function transportFailed(kind, error, generation) {
  if (generation !== connectionGeneration) return;
  if (state.connected) {
    if (kind === "websocket") closeSocket();
    else if (kind === "native") closeNative();
    activeTransport = null;
    connectionLost(error);
    return;
  }
  if (!connecting || !attempt) return;
  update({ error: error?.message || error });
  if (kind === "websocket") closeSocket();
  if (kind === "native") closeNative();
  if (!attempt.triedNative && !desktopExplicitlyClosed) {
    startNative(generation);
    return;
  }
  if (pairingKey && !attempt.triedWebSocket) {
    startWebSocket(generation);
    return;
  }
  failAttempt(error || "Downbound desktop bridge is unavailable.");
}
function startWebSocket(generation) {
  if (!pairingKey || generation !== connectionGeneration) {
    transportFailed(
      "websocket",
      "No direct bridge credential is available.",
      generation,
    );
    return;
  }
  attempt.triedWebSocket = true;
  closeNative();
  closeSocket();
  activeTransport = "websocket";
  const port = Number(packagedConfig.port) || 29615;
  const current = new WebSocket(`ws://127.0.0.1:${port}`);
  socket = current;
  let socketError =
    "Could not reach Downbound. Start the desktop app and try again.";
  current.onopen = () => {
    if (generation !== connectionGeneration || socket !== current) return;
    current.send(
      JSON.stringify({
        type: "authenticate",
        token: pairingKey,
        transport: "websocket",
        protocol: 2,
      }),
    );
  };
  current.onmessage = (event) => {
    if (generation !== connectionGeneration || socket !== current) return;
    try {
      const message = JSON.parse(event.data);
      if (message.type === "authenticated") hello();
      else deliver(message);
    } catch {
      transportFailed("websocket", "Invalid desktop response.", generation);
    }
  };
  current.onerror = () => {
    socketError =
      "Could not reach Downbound directly. Trying the browser native bootstrap…";
  };
  current.onclose = () => {
    if (socket === current) socket = null;
    transportFailed("websocket", socketError, generation);
  };
}
function startNative(generation) {
  if (generation !== connectionGeneration) return;
  attempt.triedNative = true;
  closeSocket();
  closeNative();
  activeTransport = "native";
  try {
    const port = api.runtime.connectNative("com.downbound.native");
    nativePort = port;
    port.onMessage.addListener((message) => {
      if (generation === connectionGeneration && nativePort === port)
        deliver(message);
    });
    port.onDisconnect.addListener(() => {
      if (nativePort !== port) return;
      const error =
        api.runtime.lastError?.message || "Native host disconnected.";
      nativePort = null;
      transportFailed("native", error, generation);
    });
    hello();
  } catch (error) {
    nativePort = null;
    transportFailed("native", error, generation);
  }
}
async function connect() {
  await extensionEnableRead;
  if (!extensionEnabled)
    throw new Error("Downbound browser integration is switched off.");
  if (state.connected) return state;
  if (connecting) return connecting;
  const readGeneration = connectionGeneration;
  const saved = await api.storage.local.get([
    "browserId",
    "pairingKey",
    "pairingOverride",
  ]);
  if (!extensionEnabled) throw new Error("Downbound browser integration is switched off.");
  if (state.connected) return state;
  if (connecting) return connecting;
  if (readGeneration !== connectionGeneration) return connect();
  browserId =
    packagedConfig.browserId ||
    saved.browserId ||
    globalThis.DOWNBOUND_BROWSER ||
    "chrome";
  pairingKey =
    saved.pairingOverride === true && validPairingKey(saved.pairingKey)
      ? saved.pairingKey
      : validPairingKey(packagedConfig.pairingToken)
        ? packagedConfig.pairingToken
        : validPairingKey(saved.pairingKey)
          ? saved.pairingKey
          : "";
  const generation = ++connectionGeneration;
  attempt = { generation, triedWebSocket: false, triedNative: false };
  connecting = new Promise((resolve, reject) => {
    connectResolve = resolve;
    connectReject = reject;
  });
  const result = connecting;
  connectTimeout = setTimeout(() => {
    if (generation !== connectionGeneration) return;
    closeSocket();
    closeNative();
    failAttempt(
      "No authenticated handshake from Downbound. Start the app, refresh this browser's prepared package, or use its recovery key.",
    );
  }, 12000);
  // Provisioned/saved credentials make the registry-free path primary. Native
  // messaging remains a cold-start and migration bootstrap only.
  if (pairingKey) startWebSocket(generation);
  else if(!desktopExplicitlyClosed)startNative(generation);
  else failAttempt("Downbound is closed. Open it and choose Reconnect.");
  return result;
}
function request(message) {
  const isPlayback = Boolean(message.playback);
  const deadline = isPlayback ? Date.now() + PLAYBACK_HANDOFF_TIMEOUT_MS : null;
  let deadlineTimer;
  let rejectDeadline;
  let expired = false;
  let requestSent = false;
  let requestIdInFlight;
  let deadlineFailure;
  const expire = () => {
    if (expired) return deadlineFailure;
    expired = true;
    if (requestIdInFlight) {
      const entry = pending.get(requestIdInFlight);
      if (entry) clearTimeout(entry.timer);
      pending.delete(requestIdInFlight);
    }
    deadlineFailure = new Error(
      "Downbound did not accept the captured video within 2 seconds. Check that the desktop app is connected before retrying.",
    );
    deadlineFailure.ambiguous = requestSent;
    rejectDeadline?.(deadlineFailure);
    return deadlineFailure;
  };
  const checkDeadline = () => {
    if (!deadline) return;
    if (expired || Date.now() >= deadline) throw expire();
  };
  const send = async () => {
    await extensionEnableRead;
    checkDeadline();
    if (!extensionEnabled)
      throw new Error(
        "Downbound is switched off. Enable it in the extension popup.",
      );
    let outgoing =
      message.type === "download"
        ? {
            ...message,
            headers: {
              "User-Agent": globalThis.navigator.userAgent,
              ...(message.headers || {}),
            },
          }
        : message;
    if (
      message.type === "download" &&
      (message.kind !== "media" || message.playback || message.browserObserved) &&
      !message.intercepted &&
      !message.privateSession &&
      message.includeSiteCookies !== false
    ) {
      const cookieContext = {
        pageUrl: message.page || message.url,
        tabId: Number.isInteger(message.tabId) ? message.tabId : undefined,
        frameId:
          Number.isInteger(message.frameId) && message.frameId >= 0
            ? message.frameId
            : 0,
      };
      if (!Number.isInteger(cookieContext.tabId) && api.tabs?.query) {
        try {
          const [activeTab] = await api.tabs.query({
            active: true,
            currentWindow: true,
          });
          checkDeadline();
          if (Number.isInteger(activeTab?.id) && activeTab.id >= 0)
            cookieContext.tabId = activeTab.id;
        } catch {
          // Older or restricted browser contexts retain unpartitioned cookies.
        }
      }
      // Every manual send honours the destination host's cookie opt-out.
      // The popup cannot accidentally override the persisted privacy setting.
      const site = await globalThis.DownboundDownloadPreferences.get(
        api,
        message.page || message.url,
        message.url,
      );
      checkDeadline();
      if (site.includeSiteCookies) {
        outgoing = {
          ...outgoing,
          headers: await withSiteCookies(
            message.url,
            outgoing.headers,
            cookieContext,
            (jar) => {
              // Per-host cookies for redirect hops; never a shared header.
              if (jar?.length) outgoing.cookieJar = jar;
            },
          ),
        };
        checkDeadline();
      }
    }
    const { includeSiteCookies, tabId, frameId, browserObserved, ...payload } = outgoing;
    await connect();
    checkDeadline();
    return new Promise((resolve, reject) => {
      checkDeadline();
      const id = requestId();
      requestIdInFlight = id;
      const timeoutMs = deadline
        ? Math.max(1, deadline - Date.now())
        : payload.kind === "media"
          ? 90_000
          : 15_000;
      const timer = setTimeout(() => {
        pending.delete(id);
        if (deadline) {
          expire();
          return;
        }
        const failure = new Error(
          "Downbound did not acknowledge the request. Check the desktop application.",
        );
        failure.ambiguous = true;
        reject(failure);
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        sendRaw({ ...payload, requestId: id });
        requestSent = true;
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  };
  const operation = send();
  if (!deadline) return operation;
  const timeout = new Promise((_, reject) => {
    rejectDeadline = reject;
    deadlineTimer = setTimeout(expire, Math.max(1, deadline - Date.now()));
  });
  return Promise.race([operation, timeout]).finally(() =>
    clearTimeout(deadlineTimer),
  );
}
function remember(tabId, media) {
  if (tabId < 0 || !validUrl(media.url)) return;
  const list = detected.get(tabId) || [];
  const next = addDetection(
    list,
    {
      url: media.url,
      title: String(media.title || "").slice(0, 160),
      kind: media.kind === "media" ? "media" : "file",
      mimeType: media.mimeType || "",
      frameId: media.frameId,
      stream: media.stream,
    },
    MAX_DETECTIONS,
  );
  if (next === list) return;
  detected.set(tabId, next);
  // Detected media remain in the Media view; toolbar badge belongs to live transfers.
}
async function queueImageBatch(message) {
      await extensionEnableRead;
      if (!extensionEnabled) throw new Error("Enable browser integration first.");
      const tab = await api.tabs.get(message.tabId).catch(()=>null);
      if (!tab || tab.incognito || !validUrl(tab.url) || tab.url !== message.page)
        throw new Error("The image page changed. Scan again in a normal browser tab.");
      if (!Array.isArray(message.urls) || !message.urls.length || message.urls.length > 50 ||
          message.urls.some(url=>typeof url!=="string"||url.length>8192||!validUrl(url)))
        throw new Error("Choose between 1 and 50 valid images.");
      const fresh = await api.tabs.sendMessage(tab.id,{type:"downbound:collect-images"},{frameId:0});
      if (fresh?.disabled || fresh?.page !== tab.url) throw new Error("The image page changed. Scan again.");
      const allowed = new Set((fresh.items||[]).slice(0,300).map(item=>item.url));
      const urls = [...new Set(message.urls)];
      if (urls.some(url=>!allowed.has(url))) throw new Error("Some images are no longer available. Scan again.");
      const results=[];
      for(const url of urls){
        const current=await api.tabs.get(tab.id).catch(()=>null);
        if(!current||current.incognito||current.url!==tab.url||!extensionEnabled){
          results.push({url,status:"not-sent",error:"Page changed or integration was disabled."});
          break;
        }
        let handoff, acquired=false;
        try{
          handoff=imageHandoff(tab,url);
          if(handoff.accepted){results.push({url,status:"already-sent"});continue;}
          if(handoff.pending){results.push({url,status:"unconfirmed",error:"An image request is already in progress."});break;}
          handoff.pending=true;acquired=true;
          const result=await request({type:"download",kind:"file",url,page:tab.url,tabId:tab.id,frameId:0,
            transferId:handoff.id,headers:{Referer:tab.url},privateSession:false});
          handoff.accepted=true;
          results.push({url,status:result.action==="queued"?"queued":"review"});
        }catch(error){
          results.push({url,status:error.ambiguous?"unconfirmed":"failed",error:String(error.message).slice(0,200)});
          // A later explicit retry uses the same desktop ownership ID.
          if(error.ambiguous)break;
        }finally{if(acquired)handoff.pending=false;}
      }
      return {success:true,results};
    }


async function scanWebsiteResources(message,includeEvidence=false){
 await extensionEnableRead;
 if(!extensionEnabled)throw Error("Enable browser integration first.");
 const tab=await api.tabs.get(message.tabId).catch(()=>null);
 if(!tab||tab.incognito||!validUrl(tab.url)||tab.url!==message.page)throw Error("The source tab changed. Scan again.");
 const links=globalThis.DownboundSocialLinks,sites=globalThis.DownboundSiteDownloads;
 if(links.socialSite(tab.url)||sites.redditPostId(tab.url)||sites.vimeoPageId(tab.url)||sites.publicMediaSite(tab.url))
  return {page:tab.url,items:[],sessions:[],restricted:true};
 const frameMap=websiteFrames.get(tab.id)||new Map(),frames=new Map([[0,frameMap.get(0)||null]]);
 for(const item of detected.get(tab.id)||[])if(Number.isInteger(item.frameId)&&item.frameId>=0&&!frames.has(item.frameId))frames.set(item.frameId,frameMap.get(item.frameId)||null);
 for(const [frameId,documentId] of frameMap)if(!frames.has(frameId))frames.set(frameId,documentId);
 const frameEntries=[...frames.entries()].slice(0,12).map(([frameId,documentId])=>({frameId,documentId}));
 const scans=await Promise.all(frameEntries.map(async frame=>{
  const target=frame.documentId&&browserId!=="firefox"?{documentId:frame.documentId}:{frameId:frame.frameId};
  try{const r=await api.tabs.sendMessage(tab.id,{type:"downbound:scan-resources"},target);return r&&!r.disabled&&validUrl(r.page)&&!links.socialSite(r.page)&&!sites.redditPostId(r.page)&&!sites.vimeoPageId(r.page)&&!sites.publicMediaSite(r.page)&&(frame.frameId!==0||r.page===tab.url)?{...r,frameId:frame.frameId,documentId:frame.documentId}:null}catch{return null}
 }));
 const latest=await api.tabs.get(tab.id).catch(()=>null);
 if(!latest||latest.incognito||latest.url!==tab.url||!extensionEnabled)throw Error("The source tab changed. Scan again.");
 const availableScans=scans.filter(Boolean);
 const items=[],sessions=[],seen=new Set();
 for(const scan of availableScans){
  for(const s of (scan.sessions||[]).slice(0,60)){
   const rawTracks=(Array.isArray(s.mseEvidence)?s.mseEvidence:[]).slice(0,12).filter(t=>Array.isArray(t.urls)&&typeof t.mime==="string");
   const evidence=websiteEvidence(tab.id,scan.frameId,scan.documentId,rawTracks);
   const {mseEvidence,...safe}=s;
   sessions.push({...safe,frameId:scan.frameId,tracks:evidence.tracks.filter(t=>t.urls.length).map(t=>({kind:t.kind,confirmed:t.urls.length})),canMatch:!s.protected&&!s.failed&&s.active&&evidence.eligible,...(includeEvidence?{evidence,page:scan.page}:{})});
  }
  for(const x of (scan.items||[]).slice(0,200)){
   if(!validUrl(x.url)||typeof x.id!=="string"||x.id.length>8250||!["file","media"].includes(x.kind)||seen.has(x.url))continue;
   if(x.kind==="media"&&!["hls","dash"].includes(x.resourceType))continue;
   seen.add(x.url);if(items.length>=200)break;
   items.push({...x,label:String(x.label||"Resource").slice(0,100),frameId:scan.frameId,page:scan.page});
  }
 }
 const canAnalyzePublic = new URL(tab.url).protocol === "https:" && Boolean(scans[0]) && !sessions.some(session=>session.protected===true||session.failed===true);
 return {page:tab.url,items,sessions,canAnalyzePublic,scanUnavailable:availableScans.length===0,truncated:availableScans.some(x=>x.truncated)||items.length>=200};
}
async function analyzeWebsitePage(message) {
 if (!Number.isSafeInteger(message.tabId) || message.tabId < 0 || typeof message.page !== "string" || message.page.length > 8192)
  throw Error("Choose a current website tab to analyze.");
 const scan = await scanWebsiteResources(message);
 if (!scan.canAnalyzePublic) throw Error("Public analysis is unavailable for this page. Scan it again in the browser.");
 return request({type:"download",kind:"media",url:scan.page,page:scan.page,tabId:message.tabId,includeSiteCookies:false,privateSession:false});
}
async function queueWebsiteMse(message){
 if(![60,300,900,1800,3600].includes(message.liveRecordingSeconds))throw Error("Choose a supported live recording duration.");
 const scan=await scanWebsiteResources(message,true);
 const session=scan.sessions.find(s=>s.id===message.sessionId&&s.frameId===message.frameId&&s.canMatch);
 if(!session)throw Error("The active player no longer has complete network evidence. Scan again.");
 const tab=await api.tabs.get(message.tabId);
 if(tab.incognito||tab.url!==message.page||!extensionEnabled)throw Error("The page changed.");
 const handoff=imageHandoff(tab,"mse:"+session.frameId+":"+session.id);
 if(handoff.accepted)return {status:"already-sent"};
 if(handoff.pending)throw Error("A player handoff is already pending.");
 handoff.pending=true;
 try{
  const {candidates,tracks}=session.evidence;
  const result=await request({type:"download",kind:"media",url:session.page,page:session.page,websiteAttribution:{candidates,tracks},liveRecordingSeconds:message.liveRecordingSeconds,transferId:handoff.id,privateSession:false,includeSiteCookies:false});
  handoff.accepted=true;return result;
 }finally{handoff.pending=false}
}
async function queueWebsiteResources(message){
 if(!Array.isArray(message.selections)||!message.selections.length||message.selections.length>30)throw Error("Select 1–30 resources.");
 const fresh=await scanWebsiteResources(message);
 const unique=new Set(),selected=[];
 for(const x of message.selections){
  const match=fresh.items.find(y=>y.id===x.id&&y.url===x.url&&y.kind===x.kind&&y.sessionId===x.sessionId&&y.frameId===x.frameId&&y.page===x.page);
  if(!match||unique.has(match.url))throw Error("A selection changed or expired. Scan again.");
  unique.add(match.url);selected.push(match)
 }
 const results=[];
 for(const x of selected){
  const tab=await api.tabs.get(message.tabId).catch(()=>null);
  if(!tab||tab.incognito||tab.url!==message.page||!extensionEnabled)break;
  const snapshot=await api.tabs.sendMessage(tab.id,{type:"downbound:scan-resources"},{frameId:x.frameId}).catch(()=>null);
  if(!snapshot||snapshot.disabled||snapshot.page!==x.page||!globalThis.DownboundMediaAttribution.matchSelection(snapshot,x)){results.push({status:"changed"});break}
  let handoff,acquired=false;
  try{
   handoff=imageHandoff(tab,x.url);
   if(handoff.accepted){results.push({status:"already-sent"});continue}
   if(handoff.pending){results.push({status:"unconfirmed"});break}
   handoff.pending=true;acquired=true;
   const result=await request({type:"download",kind:x.kind,url:x.url,page:x.page,tabId:tab.id,frameId:x.frameId,transferId:handoff.id,headers:{Referer:x.page},privateSession:false});
   handoff.accepted=true;results.push({status:result.action==="queued"?"queued":"review"});
  }catch(error){results.push({status:error.ambiguous?"unconfirmed":"failed"});if(error.ambiguous)break}
  finally{if(acquired)handoff.pending=false}
 }
 return {success:true,results};
}

let galleryRunning=false;
async function queueGalleryPages(message){
 await extensionEnableRead;
 if(!extensionEnabled)throw Error("Enable browser integration first.");
 const source=await api.tabs.get(message.tabId);
 if(!source||source.incognito||source.url!==message.page||!validUrl(source.url))throw Error("Scan the current normal page again.");
 const count=message.pages;
 if(!Number.isInteger(count)||count<2||count>5||message.confirmed!==true)throw Error("Confirm a gallery scan of two to five pages.");
 const {imageUrl,filterImages}=globalThis.DownboundImageCollection;
 const raw=message.filters||{},filters={query:typeof raw.query==="string"?raw.query.slice(0,100):"",min:[0,256,512,1024].includes(raw.min)?raw.min:0,format:["all","jpg","png","webp","gif","svg","avif"].includes(raw.format)?raw.format:"all",orientation:["all","portrait","landscape","square","unknown"].includes(raw.orientation)?raw.orientation:"all",sort:["page","largest","smallest"].includes(raw.sort)?raw.sort:"page"};
 const initial=new URL(source.url),visited=new Set(),seen=new Set();
 let current=source,owned=null,expected=source.url,queued=0,review=0,already=0,failed=0,uncertain=0,pages=0,reason="Page limit reached.",truncated=false;
 const deadline=Date.now()+120000;
 try{
  for(let i=0;i<count;i++){
   if(!extensionEnabled||Date.now()>deadline){reason="Gallery stopped or timed out.";break}
   const freshTab=await api.tabs.get(current.id);
   if(freshTab.incognito||freshTab.url!==expected||new URL(freshTab.url).origin!==initial.origin){reason="Gallery page changed or redirected.";break}
   const scan=await api.tabs.sendMessage(current.id,{type:"downbound:collect-images"},{frameId:0});
   if(scan?.disabled||scan?.page!==expected){reason="Gallery page changed or scan unavailable.";break}
   visited.add(expected);pages++;
   const matches=filterImages((scan.items||[]).slice(0,300).filter(x=>imageUrl(x.url,expected)===x.url&&!seen.has(x.url)),filters);
   const urls=matches.slice(0,50).map(x=>x.url);
   truncated ||= !!scan.truncated||matches.length>50;
   for(const url of urls)seen.add(url);
   if(urls.length){
    const result=await queueImageBatch({tabId:current.id,page:expected,urls});
    for(const row of result.results){if(row.status==="queued")queued++;else if(row.status==="review")review++;else if(row.status==="already-sent")already++;else if(row.status==="unconfirmed")uncertain++;else failed++}
    if(uncertain||result.results.length!==urls.length||result.results.some(x=>x.status==="not-sent")){reason="Queue acknowledgment incomplete; review desktop before retrying.";break}
   }
   if(i===count-1)break;
   const next=imageUrl(scan.nextPage,expected);
   if(!next||new URL(next).origin!==initial.origin||visited.has(next)){reason="No unambiguous new same-origin next page.";break}
   if(!extensionEnabled){reason="Browser integration disabled.";break}
   if(!owned){owned=await api.tabs.create({url:next,active:false});current=owned}
   else {const tab=await api.tabs.get(owned.id);if(tab.url!==expected){reason="Gallery tab was changed.";break}await api.tabs.update(owned.id,{url:next});}
   expected=next;
   let ready=false;
   for(let n=0;n<60&&Date.now()<deadline;n++){
    if(!extensionEnabled)break;
    await new Promise(r=>setTimeout(r,250));
    const tab=await api.tabs.get(current.id);
    if(tab.status==="complete"&&tab.url===next){ready=true;break}
    if(tab.status==="complete"&&tab.url!==next&&n>4)break;
   }
   if(!ready){reason="Next page did not finish at the expected URL.";break}
  }
 }catch{reason="Gallery stopped after a page or queue error. Review desktop before retrying."}
 finally{if(owned){const tab=await api.tabs.get(owned.id).catch(()=>null);if(tab?.url===expected&&!tab.active)await api.tabs.remove(owned.id).catch(()=>{})}}
 return {success:true,pages,queued,review,already,failed,uncertain,truncated,reason};
}

api.runtime.onMessage.addListener((message, sender, respond) => {
  const ui = sender.url?.startsWith(api.runtime.getURL(""));
  (async () => {
    if(message.type==="website-frame-ready"){await extensionEnableRead;return {success:extensionEnabled&&rememberWebsiteFrame(sender)}}
    if (["activity","activity-action","show-desktop"].includes(message.type)){
      if(!ui||sender.url!==api.runtime.getURL("popup.html")||sender.tab?.incognito||api.extension?.inIncognitoContext)throw Error("Activity controls are available only in the extension panel.");
      if(!state.connected||!extensionEnabled)throw Error("Connect to Downbound first.");
      if(message.type==="activity"&&activitySnapshot)return{success:true,...activitySnapshot};
      const result=await request(message.type==="activity-action"?{type:message.type,id:message.id,action:message.action,expected:message.expected}:{type:message.type});
      if(message.type!=="show-desktop")renderActivityBadge(result);
      return result;
    }
    if (message.type === "status") {
      await extensionEnableRead;
      if (extensionEnabled && !state.connected && !connecting && !reconnectTimer)
        connect().catch((error) => update({ error: error.message }));
      return {
        ...state,
        error: extensionEnabled ? state.error : "Browser integration is off",
        browserId,
        protocol: 2,
        enabled: extensionEnabled,
      };
    }
    if (message.type === "reconnect" && ui) {
      desktopExplicitlyClosed=false;
      resetConnection("Manual reconnect requested.");
      return connect();
    }
    if (message.type === "configure" && ui) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (
        ![
          "helium",
          "comet",
          "chrome",
          "chromium",
          "brave",
          "firefox",
          "vivaldi",
          "opera",
          "edge",
        ].includes(message.browserId)
      )
        throw new Error("Choose a supported browser.");
      if (message.pairingKey && !/^[a-f0-9]{64}$/i.test(message.pairingKey))
        throw new Error("Copy the complete pairing key from Downbound.");
      await api.storage.local.set({
        browserId: message.browserId,
        pairingKey: message.pairingKey.trim(),
        pairingOverride: Boolean(message.pairingKey.trim()),
      });
      resetConnection("Connection settings changed.");
      return connect();
    }
    if (message.type === "overlay-site")
      return {
        site: validUrl(sender.tab?.url) ? new URL(sender.tab.url).origin : null,
      };
    if (message.type === "downbound:resolve-playback") {
      await extensionEnableRead;
      const tab = sender.tab;
      const pageUrl = validUrl(tab?.url)
        ? tab.url
        : validUrl(sender.url)
          ? sender.url
          : null;
      if (
        !extensionEnabled ||
        !tab ||
        tab.incognito ||
        !pageUrl ||
        !["tiktok", "instagram", "facebook"].includes(
          globalThis.DownboundSocialLinks.socialSite(pageUrl),
        ) ||
        typeof message.sourceUrl !== "string" ||
        message.sourceUrl.length > 8192
      )
        return { playback: null, postUrl: null };
      const frameId =
        Number.isSafeInteger(sender.frameId) && sender.frameId >= 0
          ? sender.frameId
          : 0;
      const reported = await api.tabs
        .sendMessage(
          tab.id,
          { type: "downbound:active-playback", sourceUrl: message.sourceUrl },
          { frameId },
        )
        .catch(() => null);
      const raw = reported?.playback;
      if (!raw) return { playback: null, postUrl: reported?.postUrl || null };
      const playback = globalThis.DownboundSocialLinks.validatePlaybackSelection(
        {
          ...raw,
          mimeType:
            raw.mimeType ||
            observedResponseMetadata(tab.id, frameId, raw.streamUrl)?.mimeType,
        },
        pageUrl,
      );
      return playback
        ? {
            playback: { ...playback, tabId: tab.id, frameId },
            postUrl: playback.postUrl,
          }
        : {
            playback: null,
            postUrl: globalThis.DownboundSocialLinks.postLink(
              reported?.postUrl,
              pageUrl,
            ),
          };
    }
    if (message.type === "downbound:dribbble-video") {
      const links = globalThis.DownboundSocialLinks;
      const page = links.postLink(message.page, sender.tab?.url);
      const url = links.dribbbleAsset(message.url, page);
      if (!page || links.socialSite(page) !== "dribbble" || !url)
        throw new Error("Choose a video from the Dribbble shot.");
      return request({
        type: "download",
        kind: "file",
        url,
        ...(sender.tab.incognito ? { privateSession: true } : { page }),
        tabId: sender.tab.id,
        frameId: sender.frameId,
        headers: { Referer: page },
      });
    }
    if (message.type === "downbound:playback-captured") {
      const tabUrl = sender.tab?.url;
      if (
        !sender.tab ||
        sender.tab.incognito ||
        !["tiktok", "instagram", "facebook"].includes(
          globalThis.DownboundSocialLinks.socialSite(tabUrl),
        )
      )
        return { success: false };
      const frameId =
        Number.isSafeInteger(sender.frameId) && sender.frameId >= 0
          ? sender.frameId
          : 0;
      const raw = message.playback;
      const playback = globalThis.DownboundSocialLinks.validatePlaybackSelection(
        raw && {
          ...raw,
          mimeType:
            raw.mimeType ||
            observedResponseMetadata(sender.tab.id, frameId, raw.streamUrl)
              ?.mimeType,
        },
        tabUrl,
      );
      if (!playback) return { success: false };
      return {
        success: await forwardPlayback({
          playback,
          tabId: sender.tab.id,
          frameId,
          responseMetadata: observedResponseMetadata(
            sender.tab.id,
            frameId,
            playback.streamUrl,
          ),
        }),
      };
    }
    if (message.type === "media-detected") {
      remember(sender.tab?.id ?? -1, {
        ...message.media,
        frameId: sender.frameId,
      });
      return { success: true };
    }
    if (message.type === "browser-payload" && !ui) {
      const page = validUrl(sender.url)
        ? sender.url
        : validUrl(sender.tab?.url)
          ? sender.tab.url
          : null;
      if (!sender.tab || sender.tab.incognito || !page)
        throw new Error("This page cannot send a browser file to Downbound.");
      return request({
        ...message,
        page,
        tabId: sender.tab.id,
        frameId: sender.frameId,
      });
    }
    if (message.type === "browser-fetch" && !ui) {
      const page = validUrl(sender.url)
        ? sender.url
        : validUrl(sender.tab?.url)
          ? sender.tab.url
          : null;
      if (
        !sender.tab ||
        sender.tab.incognito ||
        !page ||
        !validUrl(message.url)
      )
        throw new Error(
          "A browser-assisted retry must come from a normal HTTP(S) page.",
        );
      const preferences = await globalThis.DownboundDownloadPreferences.get(
        api,
        page,
        message.url,
      );
      const result = await globalThis.DownboundBrowserTransfer.fetchAndStream(
        message.url,
        {
          page,
          filename: message.filename,
          includeSiteCookies: preferences.includeSiteCookies,
          send: (payload) => request({ type: "browser-payload", ...payload }),
        },
      );
      return { success: true, browserAssisted: true, ...result };
    }
    if (message.type === "browser-download-fallback" && !ui) {
      if (!sender.tab || !validUrl(sender.url) || !validUrl(message.url))
        throw new Error("A browser download must come from an HTTP(S) page.");
      const filename =
        typeof message.filename === "string"
          ? message.filename
              .split(/[\\/]/)
              .filter(Boolean)
              .at(-1)
              ?.replace(/[<>:"|?*\x00-\x1f]/g, "_")
              .slice(0, 180)
          : "";
      const options = {
        url: message.url,
        saveAs: true,
        conflictAction: "uniquify",
      };
      if (filename) options.filename = filename;
      const downloadId = await api.downloads.download(options);
      return { success: Number.isInteger(downloadId), browserManaged: true };
    }
    if(message.type==="website-scan"&&ui)return scanWebsiteResources(message);
    if(message.type==="website-analyze"&&ui)return analyzeWebsitePage(message);
    if(message.type==="website-queue"&&ui)return queueWebsiteResources(message);
    if(message.type==="website-mse"&&ui)return queueWebsiteMse(message);
    if(message.type==="image-batch"&&ui)return queueImageBatch(message);
    if(message.type==="gallery-pages"&&ui){
      if(galleryRunning)throw Error("A gallery operation is already running.");
      galleryRunning=true;
      try{return await queueGalleryPages(message)}finally{galleryRunning=false}
    }
    if (message.type === "social-batch" && ui) {
      const tab = await api.tabs.get(message.tabId);
      if (!tab?.url || tab.incognito)
        throw new Error("Open a supported social page first.");
      return request({
        type: "social-batch",
        page: tab.url,
        tabId: tab.id,
        frameId: 0,
        urls: message.urls,
      });
    }
    if (message.type === "detected" && ui) {
      const tabId = message.tabId;
      if (!Number.isInteger(tabId) || tabId < 0) return { items: [] };
      if (!(detected.get(tabId) || []).length) {
        try {
          // A page scan recovers reports lost during an early Firefox or
          // Chromium tab update; restricted pages still use the ordinary cache.
          const fresh = await api.tabs.sendMessage(tabId, {
            type: "downbound:scan-media",
          });
          if (Array.isArray(fresh?.items))
            for (const item of fresh.items.slice(0, MAX_DETECTIONS))
              remember(tabId, item);
        } catch {
          // No content script on restricted or closed tabs.
        }
      }
      return {
        items: (detected.get(tabId) || []).map(
          ({ recentFragments, ...item }) => item,
        ),
      };
    }
    if (message.type === "theme") {
      if (currentTheme) return currentTheme;
      const saved = await api.storage.local.get(["downboundTheme"]);
      return saved.downboundTheme || null;
    }
    if (message.type === "download") {
      let sourceContext = null;
      if (ui && message.browserObserved === true) {
        const tabId = message.tabId;
        const frameId = message.frameId;
        const tab =
          Number.isInteger(tabId) && tabId >= 0
            ? await api.tabs.get(tabId).catch(() => null)
            : null;
        if (
          !tab ||
          tab.incognito ||
          !validUrl(message.page) ||
          tab.url !== message.page
        )
          throw new Error("The source page changed. Refresh the media scan.");
        if (
          !Number.isInteger(frameId) ||
          frameId < 0 ||
          !globalThis.DownboundMediaAttribution.detectedMediaMatches(
            detected.get(tab.id),
            message.url,
            frameId,
          )
        )
          throw new Error("The selected media source expired. Refresh the media scan.");
        sourceContext = { tab, page: tab.url, frameId };
      }
      const sourceTab = sourceContext?.tab || sender.tab;
      const sourceFrameId = sourceContext?.frameId ?? sender.frameId;
      const sourceUrl = sourceContext?.page || (validUrl(sender.url)
        ? sender.url
        : validUrl(sender.tab?.url)
          ? sender.tab.url
          : undefined);
      const rawPlayback = message.playback;
      const playback = rawPlayback
        ? globalThis.DownboundSocialLinks.validatePlaybackSelection(
            {
              ...rawPlayback,
              mimeType:
                rawPlayback.mimeType ||
                observedResponseMetadata(
                  sender.tab?.id,
                  sender.frameId,
                  rawPlayback.streamUrl,
                )?.mimeType,
            },
            sourceUrl || sender.tab?.url,
          )
        : null;
      if (rawPlayback && (!playback || playback.streamUrl !== message.url))
        throw new Error(
          "The active social video could not be verified. Open its post and try again.",
        );
      const url = playback?.streamUrl || message.url;
      if (!validUrl(url))
        throw new Error(
          "Only HTTP and HTTPS downloads are supported. Blob URLs must be transferred from their original page.",
        );
      // Refresh before sending analysis over the same ordered bridge.
      if (ui && !rawPlayback && message.kind === "media" &&
          message.privateSession !== true && extensionEnabled && state.connected) {
        const resolved=await globalThis.DownboundSocialLinks.resolveOpenPostPlayback(api,url);
        if (resolved) await forwardPlayback({...resolved,refresh:true});
      }
      return request({
        type: "download",
        url,
        kind: playback ? "media" : message.kind === "media" ? "media" : "file",
        ...(playback
          ? {
              playback: {
                ...playback,
                tabId: sender.tab?.id,
                frameId: sender.frameId,
              },
            }
          : {}),
        filename: message.filename,
        overlaySelection: Boolean(
          playback && message.overlaySelection === true,
        ),
        overlayFormats: !ui && message.overlayFormats === true,
        overlayAnalysisId: !ui ? message.overlayAnalysisId : undefined,
        overlayFormatId: !ui ? message.overlayFormatId : undefined,
        page: sourceUrl && !sender.tab?.incognito ? sourceUrl : undefined,
        tabId: sourceContext?.tab.id ?? sender.tab?.id,
        frameId: sourceFrameId,
        headers: {
          "User-Agent": globalThis.navigator.userAgent,
          ...(playback
            ? { Referer: playback.postUrl }
            : sourceUrl
              ? { Referer: sourceUrl }
              : {}),
          ...(message.headers || {}),
        },
        includeSiteCookies: message.includeSiteCookies,
        browserObserved: Boolean(sourceContext),
        privateSession:
          sourceTab?.incognito === true ||
          (ui && message.privateSession === true),
      });
    }
    throw new Error("Unsupported extension action.");
  })().then(respond, (error) =>
    respond({
      success: false,
      error: error.message,
      code: error.code,
      ambiguous: Boolean(error.ambiguous),
    }),
  );
  return true;
});
api.tabs.onRemoved.addListener((tabId) => {detected.delete(tabId);clearWebsiteNetwork(tabId);websiteFrames.delete(tabId);});
api.tabs.onUpdated.addListener((tabId, changes) => {
  if (changes.status === "loading") { clearWebsiteNetwork(tabId);websiteFrames.delete(tabId);
    detected.delete(tabId);
    // The global transfer badge does not depend on the current tab.
  }
});
api.webRequest?.onHeadersReceived.addListener(
  (details) => {
    if (!extensionEnabled) return;
    const type =
      details.responseHeaders?.find(
        (header) => header.name.toLowerCase() === "content-type",
      )?.value || "";
    rememberWebsiteNetwork(details,type);
      const sourcePage =
      details.documentUrl || details.initiator || details.originUrl;
    const facebookByteRange =
      globalThis.DownboundSocialLinks.isFacebookByteRangeRequest(details.url);
    if (!facebookByteRange)
      captureResponseMetadata(details, details.responseHeaders);
    const disposition = details.responseHeaders?.find(
      (header) => header.name.toLowerCase() === "content-disposition",
    )?.value;
    const output = globalThis.DownboundSiteDownloads.classifyOutput(
      sourcePage,
      details.url,
      type,
      disposition,
    );
    const media = output || classifyMediaResponse(details.url, type);
    const responseMime = String(type).split(";")[0].trim().toLowerCase();
    let facebookProgressive = false;
    try {
      facebookProgressive =
        globalThis.DownboundSocialLinks.socialSite(sourcePage) === "facebook" &&
        ["video/mp4", "audio/mp4"].includes(responseMime) &&
        /\.mp4$/i.test(new URL(details.url).pathname);
    } catch {
      facebookProgressive = false;
    }
    if (facebookProgressive) void captureFacebookPlayerResponse(details, type);
    // The byte-window URL is evidence for a matching rendition, but its
    // response is a fragment and must never appear as a downloadable file.
    if (facebookByteRange) return;
    if (
      state.connected &&
      !facebookProgressive &&
      details.url.startsWith("https://") &&
      [
        "video/mp4",
        "video/webm",
        "video/quicktime",
        "application/vnd.apple.mpegurl",
        "application/x-mpegurl",
        "application/dash+xml",
      ].includes(String(type).split(";")[0].trim().toLowerCase())
    )
      void captureVideoResponse(details, type, media?.stream);
    if (media)
      remember(details.tabId, {
        ...media,
        url: details.url,
        frameId: details.frameId,
        mimeType: type,
        title:
          output?.title ||
          (media.stream === "hls" ? "HLS playlist" : "Detected media stream"),
      });
  },
  { urls: ["http://*/*", "https://*/*"] },
  ["responseHeaders"],
);
api.runtime.onInstalled.addListener(() => {
  Promise.resolve(api.contextMenus.removeAll()).then(() => {
    api.contextMenus.create({
      id: "downbound-link",
      title: "Download with Downbound",
      contexts: ["link", "video", "audio"],
    });
    api.contextMenus.create({
      id: "downbound-page",
      title: "Analyze media in Downbound",
      contexts: ["page"],
    });
    api.contextMenus.create({
      id: "downbound-card-video",
      title: "Download video with Downbound",
      contexts: ["link", "image", "video", "page"],
      documentUrlPatterns: [
        "*://*.youtube.com/*",
        "*://*.tiktok.com/*",
        "*://*.instagram.com/*",
        "*://*.facebook.com/*",
        "*://*.dribbble.com/*",
      ],
    });
  });
});
async function downloadFromContext(info, tab) {
  const links = globalThis.DownboundSocialLinks;
  const page = info.frameUrl || info.pageUrl || tab?.url;
  const cardAction = info.menuItemId === "downbound-card-video";
  const link = info.linkUrl;
  const linkedPost = link && links.postLink(link, link);
  const supported = (post) =>
    ["youtube", "tiktok", "instagram", "facebook", "dribbble"].includes(
      links.socialSite(post),
    );
  const sendToCard = (message) =>
    api.tabs.sendMessage(tab.id, message, { frameId: info.frameId ?? 0 });
  let post = supported(linkedPost) ? linkedPost : null;
  if (!post && cardAction) {
    const card = await sendToCard({ type: "downbound:card-context" }).catch(
      () => null,
    );
    post = links.contextPost(link, page, card?.post);
    if (!supported(post)) {
      await sendToCard({ type: "downbound:card-error" });
      return;
    }
  }
  if (links.socialSite(post) === "dribbble") {
    const reply = await sendToCard({
      type: "downbound:card-dribbble",
      url: post,
      mediaUrl: info.mediaType === "video" ? info.srcUrl : undefined,
    });
    if (!reply?.accepted)
      throw new Error(
        "Reload the Dribbble tab to use the updated Downbound extension.",
      );
    return;
  }
  if (
    cardAction &&
    !tab.incognito &&
    ["facebook", "instagram"].includes(links.socialSite(post))
  ) {
    const result = await sendToCard({
      type: "downbound:resolve-card-playback",
      post,
    }).catch(() => null);
    const playback = links.validatePlaybackSelection(result?.playback, page);
    if (!playback || playback.postUrl !== post) {
      await sendToCard({ type: "downbound:card-error", unavailable: true }).catch(
        () => {},
      );
      return;
    }
    const frameId = info.frameId ?? 0;
    let cookieJar;
    const headers = await withSiteCookies(
      playback.streamUrl,
      {
        "User-Agent": globalThis.navigator.userAgent,
        Referer: post,
      },
      { pageUrl: post, tabId: tab.id, frameId },
      (jar) => {
        if (jar?.length) cookieJar = jar;
      },
    );
    await request({
      type: "download",
      url: playback.streamUrl,
      kind: "media",
      playback: { ...playback, tabId: tab.id, frameId },
      overlaySelection: true,
      page,
      tabId: tab.id,
      frameId,
      headers,
      ...(cookieJar ? { cookieJar } : {}),
    });
    return;
  }
  const media = !!post || info.menuItemId === "downbound-page";
  const url = post || (media ? tab?.url : link || info.srcUrl);
  if (validUrl(url)) {
    await request({
      type: "download",
      url,
      kind: media ? "media" : "file",
      page:
        validUrl(info.pageUrl || tab?.url) && !tab?.incognito
          ? info.pageUrl || tab.url
          : undefined,
      privateSession: tab?.incognito === true,
      tabId: tab?.id,
      frameId: info.frameId ?? 0,
      headers: {
        "User-Agent": globalThis.navigator.userAgent,
        ...(validUrl(info.pageUrl || tab?.url)
          ? { Referer: info.pageUrl || tab.url }
          : {}),
      },
    });
  }
}
api.contextMenus.onClicked.addListener((info, tab) => {
  downloadFromContext(info, tab).catch((error) =>
    update({ error: error.message }),
  );
});
interceptor = new globalThis.DownboundDownloadInterceptor({
  api,
  request,
  onError: (error) => update({ error: error.message }),
});
interceptor.start();
void extensionEnableRead
  .then(() => {
    if (extensionEnabled) return connect();
    return null;
  })
  .catch((error) => update({ error: error.message }));
