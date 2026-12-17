const api = globalThis.browser || globalThis.chrome;
const downloadPreferences = globalThis.DownboundDownloadPreferences;
const $ = (id) => document.getElementById(id);
const status = $("status"),
  message = $("message");
function feedback(text, error = false) {
  message.textContent = text;
  message.className = error ? "error" : "";
}
function applyTheme(theme) {
  if (!theme || typeof theme !== "object" || !theme.colors) return;
  const root = document.documentElement;
  for (const [token, value] of Object.entries(theme.colors))
    if (/^--[a-z0-9-]+$/.test(token) && typeof value === "string")
      root.style.setProperty(token, value);
  root.style.colorScheme = theme.mode === "light" ? "light" : "dark";
  root.dataset.theme = theme.id || "nord";
  const bg = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(theme.colors["--bg"]);
  const lightBackground = bg
    ? bg.slice(1).map((channel) => {
        const srgb = parseInt(channel, 16) / 255;
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0) > 0.179
    : theme.mode === "light";
  document.querySelector(".wordmark")?.setAttribute(
    "src", lightBackground ? "icons/wordmark-black.png" : "icons/wordmark.png",
  );
}
api.runtime.onMessage.addListener((incoming) => {
  if (incoming?.type === "theme") applyTheme(incoming.theme);
});
async function send(payload) {
  const response = await api.runtime.sendMessage(payload);
  if (response?.success === false) throw new Error(response.error);
  return response;
}
let refreshInFlight = false;
function updateConnection(text, online) {
  const cls = "connection " + (online ? "online" : "offline");
  if (status.className !== cls) status.className = cls;
  if (status.textContent !== text) status.textContent = text;
}
async function refresh() {
  if (refreshInFlight || document.hidden) return;
  refreshInFlight = true;
  try {
    const response = await send({ type: "status" });
    updateConnection(response.connected
      ? `Connected · ${response.transport === "native" ? "Native bootstrap" : "Secure local bridge"}`
      : response.error || "Waiting for desktop handshake…", response.connected);
  } catch (error) {
    updateConnection(error.message, false);
  } finally { refreshInFlight = false; }
}
async function submit(url, kind, sourceTab = null, options = {}) {
  $("send").disabled = true;
  feedback("Waiting for desktop acknowledgement…");
  try {
    const tab = sourceTab
      ? await api.tabs.get(sourceTab.id).catch(()=>null)
      : (await api.tabs.query({ active: true, currentWindow: true }))[0];
    const browserObserved = options.browserObserved === true;
    if (
      sourceTab &&
      (!tab || tab.incognito || tab.id !== sourceTab.id || tab.url !== sourceTab.url)
    )
      throw new Error("The source page changed. Refresh the download options.");
    if (
      sourceTab &&
      !browserObserved &&
      !globalThis.DownboundSiteDownloads.vimeoDownloadLink(url, tab.url)
    )
      throw new Error("The source page changed or the link expired. Refresh the download options.");
    const frameId = options.frameId ?? 0;
    if (browserObserved && (!tab || !Number.isInteger(frameId) || frameId < 0))
      throw new Error("The selected media source is no longer available. Refresh the page scan.");
    const privateSession = tab?.incognito === true;
    const response = await send({
      type: "download",
      url,
      kind,
      privateSession,
      ...(browserObserved ? { browserObserved: true, page: tab.url, tabId: tab.id, frameId } : {}),
    });
    feedback(
      response.action === "queued"
        ? "Download queued in Downbound."
        : response.action === "analyze"
          ? "Media page opened in Downbound. Choose a format there."
          : "Sent for review in Downbound. Confirm the destination there.",
    );
  } catch (error) {
    feedback(error.message, true);
  } finally {
    $("send").disabled = false;
    refresh();
  }
}
$("download-form").addEventListener("submit", (event) => {
  event.preventDefault();
  submit($("url").value.trim(), $("kind").value);
});
$("tab").onclick = async () => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (/^https?:\/\//.test(tab?.url || "")) {
    let url = tab.url;
    if (["tiktok","instagram","facebook"].includes(globalThis.DownboundSocialLinks.socialSite(url))) {
      const current = await api.tabs
        .sendMessage(tab.id, { type: "downbound:active-post" }, { frameId: 0 })
        .catch(() => null);
      if (!current?.url) {
        feedback("No single active video is selected. Play one video or open its post first.", true);
        return;
      }
      url = current.url;
    }
    const siteDownloads=globalThis.DownboundSiteDownloads;
    if(siteDownloads.redditPostId(url)){
      const current=await api.tabs.sendMessage(tab.id,{type:"downbound:reddit-manifest"},{frameId:0}).catch(()=>null);
      const manifest=siteDownloads.redditManifest(current?.url);
      const latest=await api.tabs.get(tab.id).catch(()=>null);
      if(!manifest || !latest || latest.incognito ||
          siteDownloads.redditPostId(latest.url)!==siteDownloads.redditPostId(url)){
        feedback("Play the Reddit post, then select its detected DASH/HLS playlist below. No unique manifest is exposed yet.",true);
        return;
      }
      url=manifest.url;
    }
    if(siteDownloads.vimeoPageId(url)){
      feedback("Open the video's Download menu and reopen Downbound to choose the available file.");
      return;
    }
    $("url").value = url;
    $("kind").value = "media";
    $("url").dispatchEvent(new Event("input"));
  } else feedback("This browser page cannot be downloaded.", true);
};
$("reconnect").onclick = async () => {
  status.textContent = "Reconnecting…";
  try {
    await send({ type: "reconnect" });
  } catch (error) {
    feedback(error.message, true);
  }
  refresh();
};
$("pair").onclick = async () => {
  $("pair").disabled = true;
  try {
    await send({
      type: "configure",
      browserId: $("browser").value,
      pairingKey: $("pairing").value,
    });
    feedback("Desktop handshake verified.");
  } catch (error) {
    feedback(error.message, true);
  } finally {
    $("pair").disabled = false;
    refresh();
  }
};
async function bindCapturePreferences(tab) {
  const automatic = $("automatic-capture");
  const keep = $("keep-site");
  const cookie = $("include-site-cookies");
  const keepKey = !tab?.incognito && downloadPreferences.siteKey("keep", tab?.url);
  const saved = await downloadPreferences.get(api, keepKey ? tab.url : null);
  automatic.checked = saved.automatic;
  automatic.onchange = () => savePreference(automatic, downloadPreferences.automaticKey);
  if (keepKey) {
    $("capture-site-row").hidden = false;
    $("capture-site").textContent = new URL(tab.url).hostname;
    keep.checked = saved.keepInBrowser;
    keep.onchange = () => savePreference(keep, keepKey);
  }

  let currentKey = null;
  async function showCookieChoice() {
    const url = $("url").value.trim() || tab?.url;
    const key = !tab?.incognito && downloadPreferences.siteKey("cookies", url);
    currentKey = key;
    cookie.disabled = true;
    cookie.checked = false;
    $("cookie-site").textContent = key ? new URL(url).hostname : "";
    if (!key) return;
    const site = await downloadPreferences.get(api, url);
    if (key !== currentKey) return;
    cookie.checked = site.includeSiteCookies;
    cookie.disabled = !site.enabled;
  }
  cookie.onchange = () => savePreference(cookie, currentKey);
  $("url").addEventListener("input", () =>
    showCookieChoice().catch((error) => feedback(error.message, true)),
  );
  await showCookieChoice();
}
async function savePreference(input, key) {
  if (!key) return;
  const value = input.checked;
  try {
    await api.storage.local.set({ [key]: value });
  } catch (error) {
    if (input.checked === value) input.checked = !value;
    feedback(error.message, true);
  }
}
(async () => {
  try {
    applyTheme(await send({ type: "theme" }));
  } catch {
    /* the popup still works without a synced palette */
  }
  const saved = await api.storage.local.get([
    "browserId",
    "pairingKey",
  ]);
  $("browser").value =
    saved.browserId || globalThis.DOWNBOUND_BROWSER || "chrome";
  $("pairing").value = saved.pairingKey || "";
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  await bindCapturePreferences(tab);
  const vimeo = globalThis.DownboundSiteDownloads;
  if (!tab?.incognito && vimeo?.vimeoPageId(tab?.url)) {
    $("vimeo-downloads").hidden = false;
    const list = $("vimeo-options"), hint = $("vimeo-hint"), refreshButton = $("refresh-vimeo");
    let loading = false;
    async function refreshVimeo() {
      if (loading) return;
      loading = true;
      refreshButton.disabled = true;
      list.replaceChildren();
      hint.textContent = "Checking the current video's download menu…";
      try {
        const current = await api.tabs.get(tab.id).catch(()=>null);
        if (!current || current.incognito || current.url !== tab.url) {
          hint.textContent = "The source page changed. Reopen Downbound on the video.";
          return;
        }
        const items = await api.tabs.sendMessage(tab.id,{type:"downbound:vimeo-options"},{frameId:0}).catch(()=>null);
        const latest = await api.tabs.get(tab.id).catch(()=>null);
        if (!latest || latest.incognito || latest.url !== tab.url) {
          hint.textContent = "The source page changed. Reopen Downbound on the video.";
          return;
        }
        for (const item of (items?.items || []).slice(0,20)) {
          const url = vimeo.vimeoDownloadLink(item.url,tab.url);
          if (!url) continue;
          const button = document.createElement("button");
          button.type = "button";
          button.className = "detected-item";
          button.textContent = String(item.label || "Download").slice(0,120);
          button.onclick = async () => {
            if (loading) return;
            loading = true;
            refreshButton.disabled = true;
            for (const control of list.querySelectorAll("button")) control.disabled = true;
            try {
              const verified = await vimeo.verifyVimeoSelection(api.tabs,tab,url);
              if (!verified) {
                feedback("The source or offered files changed. Refresh and select a current file.",true);
                return;
              }
              await submit(verified,"file",tab);
            } finally {
              loading = false;
              refreshButton.disabled = false;
              for (const control of list.querySelectorAll("button")) control.disabled = false;
            }
          };
          list.appendChild(button);
        }
        hint.textContent = list.childElementCount ? "Choose a file offered by the video owner." :
          "No available file. Open Vimeo's Download menu and refresh. Downloads must be enabled for your account.";
      } finally {
        loading = false;
        refreshButton.disabled = false;
      }
    }
    refreshButton.onclick = refreshVimeo;
    await refreshVimeo();
  }
  const overlayKey = globalThis.DownboundOverlayPreferences.siteKey(tab?.url);
  if (overlayKey) {
    const storage = api.storage.sync || api.storage.local;
    const input = $("hide-overlay");
    input.checked = Boolean(
      (await storage.get(overlayKey))[overlayKey]?.hidden,
    );
    $("overlay-settings").hidden = false;
    input.addEventListener("change", async () => {
      try {
        const existing = (await storage.get(overlayKey))[overlayKey] || {};
        await storage.set({
          [overlayKey]: { ...existing, hidden: input.checked },
        });
      } catch (error) {
        input.checked = !input.checked;
        feedback(error.message, true);
      }
    });
  }
  if (tab?.id != null && !tab.incognito) {
    const posts = await api.tabs
      .sendMessage(tab.id, { type: "social-links" }, { frameId: 0 })
      .catch(() => null);
    const button = $("download-social");
    if (posts?.links?.length) {
      button.hidden = false;
      button.textContent =
        "Download all media posts (" + posts.links.length + ")";
      button.onclick = async () => {
        button.disabled = true;
        feedback("Sending posts to the Downbound queue…");
        try {
          const latest = await api.tabs.sendMessage(
            tab.id,
            { type: "social-links" },
            { frameId: 0 },
          );
          const result = await send({
            type: "social-batch",
            tabId: tab.id,
            urls: latest.links,
          });
          feedback(
            result.accepted +
              " posts sent to Downbound. Check the desktop queue for results.",
          );
        } catch (error) {
          feedback(error.message, true);
        } finally {
          button.disabled = false;
        }
      };
    }
  }
  await renderDetected(tab);
})().catch((error) => feedback(error.message, true));

const websiteRows=new Map();
let websiteScanGeneration = 0;
const recoveryControls = globalThis.DownboundScanRecoveryControls({
 help:$("website-resource-help"), advice:$("website-resource-advice"), actions:$("website-resource-actions"),
 recommend:globalThis.DownboundScanAssistant.recommendScan, feedback,
});
window.addEventListener("pagehide", () => recoveryControls.reset());
const hasWebsiteVideo = result => result.items.some(item => ["media","hls","dash"].includes(item.resourceType)) ||
 (result.sessions || []).some(session => session.canMatch);
async function scanWebsite(tab){
 const panel=$("website-resources"),list=$("website-resource-list"),hint=$("website-resource-hint"),button=$("queue-website-resources");
 const scan = ++websiteScanGeneration;
 recoveryControls.reset();
 const offerHelp = (outcome, result = {}) => {
  const sessions = result.sessions || [];
  recoveryControls.offer({outcome, canAnalyzePublic:result.canAnalyzePublic === true, playerCount:sessions.length,
   loadingCount:sessions.filter(session=>session.loading===true).length,
   activeCount:sessions.filter(session=>session.active===true).length,
   protectedCount:sessions.filter(session=>session.protected===true).length}, globalThis.LanguageModel, async (action, signal) => {
    if (action === "rescan") { await scanWebsite(tab); return; }
    if (action === "analyze") {
     const next = await send({type:"website-analyze",tabId:tab.id,page:tab.url});
     if (!signal.aborted) feedback(next.action === "analyze" ? "Media page opened in Downbound. Choose a format there." : "Check Downbound to review this page.");
     return;
    }
    hint.textContent="Watching the current page for video evidence…";
    const watchSignal = AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    for (let attempt = 0; attempt < 4; attempt++) {
     await new Promise(resolve=>setTimeout(resolve,750));
     if (watchSignal.aborted) break;
     let current;
     try {
      current = await globalThis.DownboundScanAssistant.beforeAbort(send({type:"website-scan",tabId:tab.id,page:tab.url}),watchSignal);
     } catch {
      if (!signal.aborted) hint.textContent="The browser could not finish watching. Refresh to check the current player.";
      return;
     }
     if (watchSignal.aborted || !current) break;
     if (current.restricted || current.scanUnavailable || hasWebsiteVideo(current) || (current.sessions || []).some(session=>session.protected===true||session.failed===true)) break;
    }
    if (signal.aborted) return;
    if (watchSignal.aborted) { hint.textContent="The watch window ended. Refresh to check the current player."; return; }
    await scanWebsite(tab);
  });
 };
 list.replaceChildren();websiteRows.clear();button.disabled=true;
 panel.hidden=!tab?.id||tab.incognito===true;
 if(panel.hidden)return;
 const refresh=$("website-resource-refresh");refresh.disabled=true;refresh.onclick=()=>scanWebsite(tab);
 hint.textContent="Scanning the current page…";
 try{
  const result=await send({type:"website-scan",tabId:tab.id,page:tab.url});
  if(scan !== websiteScanGeneration)return;
  if(result.restricted){panel.hidden=true;return}
  if(result.scanUnavailable){
   hint.textContent="The browser could not reach the page scanner.";
   offerHelp("scan-unavailable",result);
   return;
  }
  const sessions = result.sessions || [];
  const failed=sessions.filter(s=>s.failed===true).length;
  const unresolved=sessions.filter(s=>!s.resolved&&!s.failed).length;
  const attributed=sessions.filter(s=>s.tracks?.length).length;
  hint.textContent=result.items.length+" explicit resources"+(failed?" · "+failed+" playback error(s) reported by the browser":"")+(unresolved?" · "+unresolved+" unresolved or protected player(s)":"")+(attributed?" · "+attributed+" MSE player(s) with observed tracks":"")+(result.truncated?" · Scan limit reached":"");
  if (!hasWebsiteVideo(result)) {
   offerHelp(sessions.length && sessions.every(session => session.protected === true)
    ? "protected" : failed && failed === sessions.length ? "playback-failed" : result.truncated ? "truncated" : unresolved ? "unresolved" : "empty", result);
  }
     for(const session of result.sessions||[]){
    if(!session.canMatch)continue;
    const control=document.createElement("button");control.type="button";control.className="detected-item";control.textContent="Match and download active player ("+session.tracks.map(t=>t.kind).join(" + ")+") · "+(session.visibility||"visibility unknown")+(session.muted?" · muted":"");
    control.onclick=async()=>{control.disabled=true;try{const r=await send({type:"website-mse",tabId:tab.id,page:tab.url,sessionId:session.id,frameId:session.frameId,liveRecordingSeconds:Number($("#website-live-duration").value)});feedback(r.status==="already-sent"?"Already sent to Downbound.":"Player evidence verified and sent. Live streams use the selected recording limit.",false)}catch(e){feedback(e.message,true)}finally{control.disabled=false}};
    list.appendChild(control);
   }
   for(const item of result.items){
   const label=document.createElement("label");label.className="detected-item";
   const check=document.createElement("input");check.type="checkbox";check.style.marginRight="8px";
   const text=document.createElement("span");text.textContent=item.label+" · "+(item.attribution==="active-player"?"Playing":item.attribution==="player-source"?"Player source":item.resourceType.toUpperCase());
   label.append(check,text);label.title=new URL(item.url).hostname+" · "+item.resourceType;
   websiteRows.set(check,item);check.onchange=()=>{button.disabled=![...websiteRows.keys()].some(c=>c.checked)};
   list.appendChild(label);
  }
  button.onclick=async()=>{
   const selections=[...websiteRows].filter(([c])=>c.checked).map(([,x])=>x);
   if(selections.length>30){feedback("Select up to 30 resources per batch.",true);return}
   button.disabled=true;
   for(const c of websiteRows.keys())c.disabled=true;
   try{const r=await send({type:"website-queue",tabId:tab.id,page:tab.url,selections});const count=r.results.filter(x=>["queued","review","already-sent"].includes(x.status)).length;feedback(count+" of "+selections.length+" sent or already accepted. Check Downbound for format review.",count!==selections.length)}
   catch(error){feedback(error.message,true)}
   finally{for(const c of websiteRows.keys())c.disabled=false;button.disabled=![...websiteRows.keys()].some(c=>c.checked)}
  }
 }catch(error){if(scan === websiteScanGeneration){hint.textContent="Scan unavailable. "+error.message;offerHelp("failed")}}finally{if(scan === websiteScanGeneration)refresh.disabled=false}
}

async function renderDetected(tab) {
  await scanWebsite(tab);
  const response = await send({ type: "detected", tabId: tab?.id });
  const items = (response?.items || []).filter((item) =>
    globalThis.DownboundSocialLinks.socialSite(item.url) !== "tiktok" ||
    Boolean(globalThis.DownboundSocialLinks.postLink(item.url, item.url)),
  );
  $("detected").replaceChildren();
  $("media-filters").hidden = !items.length;
  $("detected-section").hidden = !items.length;
  $("media-empty").hidden = Boolean(items.length || !$("download-social").hidden);
  for (const item of items) {
    const button = document.createElement("button");
    button.className = "detected-item";
    let fileName = "";
    let hostname = "Website";
    try {
      const parsed = new URL(item.url);
      hostname = parsed.hostname;
      fileName = decodeURIComponent(parsed.pathname.split("/").pop() || "");
      if (/^(?:video(?:playback)?|download|stream|index|\d+)(?:\.[a-z0-9]+)?$/i.test(fileName))
        fileName = "";
    } catch { /* Preserve the provided media title. */ }
    const title = String(item.title || "").trim();
    const name = title && title !== item.url ? title : (fileName || item.mimeType || "Media file");
    button.textContent = `${item.kind === "media" ? "Video / audio" : "File"} · ${name.slice(0, 110)}`;
    const mime=String(item.mimeType||"").toLowerCase();
    button.dataset.mediaKind=/mpegurl|dash/.test(mime)?"stream":mime.startsWith("video/")?"video":mime.startsWith("audio/")?"audio":item.kind==="media"?"stream":"file";
    button.title = `${name}\nSource: ${hostname}\n${item.mimeType || "Media"}`;
    button.setAttribute("aria-label", button.textContent + ". " + button.title);
    button.onclick = () => submit(item.url, item.kind, tab, {
      browserObserved: true,
      frameId: Number.isInteger(item.frameId) ? item.frameId : 0,
    });
    $("detected").appendChild(button);
  }
  filterDetected();
}
function filterDetected(){
  const needle=$("media-search").value.trim().toLowerCase(),kind=$("media-kind").value;
  let shown=0;
  for(const button of $("detected").children){
    button.hidden=(kind!=="all"&&button.dataset.mediaKind!==kind)||!button.title.toLowerCase().includes(needle);
    if(!button.hidden)shown++;
  }
  const total=$("detected").childElementCount;
  $("media-empty").hidden=Boolean(shown||(!total&&!$("download-social").hidden));
  $("media-empty").textContent=total?"No resources match these filters.":"No media detected yet. Play the video or audio, then refresh.";
}
$("media-search").addEventListener("input",filterDetected);
$("media-kind").addEventListener("change",filterDetected);
$("refresh-media").onclick=async()=>{
  const button=$("refresh-media");button.disabled=true;
  try {
    const [tab]=await api.tabs.query({active:true,currentWindow:true});
    if(!tab?.id||tab.incognito||!/^https?:/.test(tab.url||""))throw Error("Open a normal web page to inspect its resources.");
    await renderDetected(tab);
  }catch(error){feedback(error.message,true)}finally{button.disabled=false}
};
refresh();
setInterval(refresh, 2000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
