(() => {
  const api = globalThis.browser || globalThis.chrome;
  const ENABLED_KEY = "downboundExtensionEnabled";
  let globallyEnabled = false;
  void api.storage.local
    .get([ENABLED_KEY])
    .then((data) => {
      globallyEnabled = data[ENABLED_KEY] !== false;
        if (globallyEnabled) {
          schedule();
          activateExistingPlayback();
        }
    })
    .catch(() => {
      globallyEnabled = false;
    });
  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[ENABLED_KEY]) return;
    globallyEnabled = changes[ENABLED_KEY].newValue !== false;
    if (globallyEnabled) schedule();
    else hide();
  });
  const provider =
    /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|twitch\.tv|kick\.com|reddit\.com|dailymotion\.com|dai\.ly|soundcloud\.com|bandcamp\.com)$/i.test(
      location.hostname,
    );
  const dismissed = new Set();
  const preferences = globalThis.DownboundOverlayPreferences;
  const storage = api.storage.sync || api.storage.local;
  let preferenceKey = preferences.siteKey(location.href);
  let preference = {};
  let current, host, button, close, frame, playbackFrame, theme, drag, qualityPanel;
  let currentPost, currentSource, currentFeedId;
  const size = () => ({ width: host.offsetWidth, height: host.offsetHeight });
  const viewport = () => ({ width: innerWidth, height: innerHeight });
  async function loadPreference() {
    try {
      const response = await api.runtime
        .sendMessage({ type: "overlay-site" })
        .catch(() => null);
      preferenceKey = preferences.siteKey(response?.site) || preferenceKey;
      if (preferenceKey)
        preference = (await storage.get(preferenceKey))[preferenceKey] || {};
    } catch {
      // The overlay remains usable if storage or the background is unavailable.
    }
    if (host) schedule();
  }
  void loadPreference();
  api.storage.onChanged.addListener((changes, area) => {
    if (
      area === (api.storage.sync ? "sync" : "local") &&
      changes[preferenceKey]
    ) {
      preference = changes[preferenceKey].newValue || {};
      if (host) schedule();
    }
  });
  async function savePosition(position) {
    if (!preferenceKey) return;
    try {
      const latest = (await storage.get(preferenceKey))[preferenceKey] || {};
      await storage.set({ [preferenceKey]: { ...latest, position } });
    } catch {
      // Keep the new coordinates for the current session.
    }
  }
  // The floating button mirrors the desktop palette. Custom properties
  // inherit into the shadow root, so painting the host is enough.
  const paint = (value) => {
    if (!value || typeof value !== "object" || !value.colors) return;
    theme = value;
    if (!host) return;
    const tokens = {
      "--ga-bg": "--panel",
      "--ga-raised": "--raised",
      "--ga-border": "--line",
      "--ga-close-bg": "--sidebar",
      "--ga-text": "--text",
      "--ga-close-text": "--secondary",
      "--ga-accent": "--accent",
      "--ga-accent-text": "--accent-text",
    };
    for (const [name, token] of Object.entries(tokens)) {
      const color = value.colors?.[token];
      if (color) host.style.setProperty(name, color);
    }
  };
  try {
    api.storage.local
      .get(["downboundTheme"])
      .then((saved) => paint(saved.downboundTheme));
    api.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.downboundTheme)
        paint(changes.downboundTheme.newValue);
    });
  } catch {
    /* theme sync is optional when storage is unavailable */
  }
  const key = () => {
    const url = new URL(location.href);
    const video = url.searchParams.get("v");
    return /(^|\.)youtube\.com$/i.test(location.hostname) && video
      ? `youtube:${video}`
      : `${url.origin}${url.pathname}`;
  };
  const isDismissed = () => {
    const id = key();
    if (dismissed.has(id)) return true;
    try {
      return sessionStorage.getItem(`downbound-overlay:${id}`) === "1";
    } catch {
      return false;
    }
  };
  function ensure() {
    if (host) return;
    let logo = "icons/icon48.png";
    let wordmark = "icons/wordmark.png";
    try {
      logo = api.runtime.getURL("icons/icon48.png");
      wordmark = api.runtime.getURL("icons/wordmark.png");
    } catch {
      /* keep a relative resource path if the API is unavailable */
    }
    host = document.createElement("div");
    host.style.cssText =
      "position:fixed;z-index:2147483646;display:none;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>
      .wrap{display:flex;align-items:center;gap:4px;pointer-events:auto;font-family:system-ui,-apple-system,sans-serif}
      button{all:initial;box-sizing:border-box;display:flex;align-items:center;justify-content:center;height:28px;background:var(--ga-bg,#151d24ef);color:var(--ga-text,#e8f0f2);border:1px solid var(--ga-border,#40515c);cursor:pointer;font:600 11px/1 system-ui,-apple-system,sans-serif;transition:background .12s,border-color .12s,color .12s}
      .send{gap:5px;padding:0 8px;border-radius:6px;box-shadow:0 2px 8px #0004;white-space:nowrap}
      .logo{width:15px;height:15px;object-fit:contain;display:block;flex:none}
      .send[data-brand]{background:#1a1a1a;border-color:#666}
      .wordmark{width:66px;height:15px;object-fit:contain}
      .send [hidden]{display:none}
      .move{width:22px;border-radius:6px;touch-action:none;cursor:grab}
      .move:active{cursor:grabbing}
      .dismiss{width:22px;height:22px;margin-inline-start:1px;border-radius:50%;background:var(--ga-close-bg,#151d24d9);color:var(--ga-close-text,#b9c5cc);font-size:14px;font-weight:400}
      button:hover{background:var(--ga-raised,#24323b);border-color:var(--ga-accent,#a2dfc2);color:var(--ga-text,#fff)}
      button:focus-visible{outline:2px solid var(--ga-accent,#a2dfc2);outline-offset:2px}
      button:disabled{opacity:.65;cursor:wait}
      .qualities{position:absolute;inset-inline-end:0;top:calc(100% + 8px);width:min(260px,92vw);max-height:55vh;overflow:auto;box-sizing:border-box;pointer-events:auto;padding:9px;border:1px solid var(--ga-border,#40515c);border-radius:14px;background:var(--ga-bg,#151d24ef);color:var(--ga-text,#e8f0f2);box-shadow:0 12px 40px #0007;backdrop-filter:blur(14px);transform-origin:top right;animation:ga-open .17s ease-out}
      .qualities[hidden]{display:none}
      .qualities strong{display:block;padding:5px 8px 8px;font:650 13px/1.3 system-ui}
      .qualities button{width:100%;height:auto;min-height:36px;justify-content:space-between;padding:7px 9px;border-color:transparent;border-radius:7px;background:transparent;text-align:start}
      .qualities button:hover,.qualities button:focus-visible{background:var(--ga-raised,#24323b)}
      .qualities small{color:var(--ga-accent,#a2dfc2);font:500 10px/1.2 system-ui;margin-inline-start:8px}
      .qualities .quality-status{display:block;margin:0;padding:8px;font:500 11px/1.4 system-ui}
      .qualities input{box-sizing:border-box;width:100%;padding:9px;border:1px solid var(--ga-border,#40515c);border-radius:7px;color:var(--ga-text,#e8f0f2);background:var(--ga-raised,#24323b);font:500 11px/1.4 system-ui}
      .qualities input:focus-visible{outline:2px solid var(--ga-accent,#a2dfc2);outline-offset:1px}
      @keyframes ga-open{from{opacity:0;transform:translateY(-5px) scale(.98)}to{opacity:1;transform:none}}
      @media(prefers-reduced-motion:reduce){button{transition:none}.qualities{animation:none}}
    </style><div class="wrap"><button class="move" type="button" aria-label="Move Downbound" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight" title="Drag to move">⠿</button><button class="send" type="button" aria-label="Send media to Downbound" data-brand><img class="logo" alt="" src="${logo}" draggable="false"><img class="wordmark" alt="" src="${wordmark}" draggable="false"><span class="label" hidden></span></button><button class="dismiss" type="button" aria-label="Dismiss Downbound for this video" title="Dismiss for this video">×</button></div>`;
    document.documentElement.appendChild(host);
    paint(theme);
    button = shadow.querySelector(".send");
    button.setAttribute("aria-expanded", "false");
    qualityPanel = document.createElement("div");
    qualityPanel.className = "qualities";
    qualityPanel.hidden = true;
    qualityPanel.setAttribute("role", "group");
    qualityPanel.setAttribute("aria-label", "Video quality");
    shadow.appendChild(qualityPanel);
    shadow.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !qualityPanel.hidden) {
        event.stopPropagation();
        hideQualities();
        button.focus();
      }
    });
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!event.composedPath().includes(host)) hideQualities();
      },
      true,
    );
    close = shadow.querySelector(".dismiss");
    button.addEventListener("click", send);
    const move = shadow.querySelector(".move");
    const setPosition = (point) => {
      preference = {
        ...preference,
        position: preferences.position(point, viewport(), size()),
      };
      schedule();
    };
    move.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      const box = host.getBoundingClientRect();
      drag = {
        id: event.pointerId,
        x: event.clientX - box.left,
        y: event.clientY - box.top,
        previous: preference.position,
      };
      move.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    move.addEventListener("pointermove", (event) => {
      if (event.pointerId === drag?.id)
        setPosition({ x: event.clientX - drag.x, y: event.clientY - drag.y });
    });
    move.addEventListener("pointerup", (event) => {
      if (event.pointerId !== drag?.id) return;
      drag = null;
      if (preference.position) void savePosition(preference.position);
    });
    move.addEventListener("pointercancel", () => {
      if (!drag) return;
      preference = { ...preference, position: drag.previous };
      drag = null;
      schedule();
    });
    move.addEventListener("keydown", (event) => {
      const delta = {
        ArrowLeft: [-12, 0],
        ArrowRight: [12, 0],
        ArrowUp: [0, -12],
        ArrowDown: [0, 12],
      }[event.key];
      if (!delta) return;
      event.preventDefault();
      const box = host.getBoundingClientRect();
      setPosition({ x: box.left + delta[0], y: box.top + delta[1] });
      void savePosition(preference.position);
    });
    close.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = key();
      dismissed.add(id);
      try {
        sessionStorage.setItem(`downbound-overlay:${id}`, "1");
      } catch {
        /* in-memory dismissal still covers this viewing session */
      }
      hide();
    });
  }
  function hide() {
    if (host) host.style.display = "none";
    hideQualities();
  }
  function hideQualities() {
    if (!qualityPanel) return;
    qualityPanel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
  function showTikTokShareFallback(page, isCurrent, feedId = null) {
    const heading = document.createElement("strong");
    heading.textContent = "Open this video";
    const note = document.createElement("p");
    note.className = "quality-status";
    note.textContent = "Use TikTok's Share > Copy, then reopen Downbound and paste the video link here.";
    const input = document.createElement("input");
    input.type = "url";
    input.maxLength = 2048;
    input.placeholder = "Paste TikTok video link";
    input.setAttribute("aria-label", "TikTok video link");
    input.autocomplete = "off";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Open video post";
    open.disabled = true;
    const resolve = () => globalThis.DownboundSocialLinks.tiktokSharePost(input.value, page);
    input.addEventListener("input", () => { open.disabled = !resolve() || !isCurrent(); });
    open.addEventListener("click", event => {
      const post = resolve();
      if (!event.isTrusted || !post || !isCurrent()) { hideQualities(); return; }
      // Explicit user-specified navigation, not a guessed playback binding.
      window.open(post, "_blank", "noopener,noreferrer");
      hideQualities();
      button.focus();
    });
    qualityPanel.replaceChildren(heading);
    if (/^\d{15,25}$/.test(feedId || "") && new URL(page).origin === "https://www.tiktok.com") {
      const direct=document.createElement("button");
      direct.type="button";direct.textContent="Open selected video";
      direct.addEventListener("click",event=>{
        if(!event.isTrusted||!isCurrent()){hideQualities();return}
        window.open("https://www.tiktok.com/@/video/"+feedId,"_blank","noopener,noreferrer");
        hideQualities();button.focus();
      });
      qualityPanel.append(direct);
      note.textContent="If the video page is unavailable, use TikTok's Share > Copy and paste its exact link.";
    }
    qualityPanel.append(note, input, open);
    qualityPanel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    input.focus();
  }
  function showQualities(playback, post, site, video, isCurrent, extraSources = [], pending = false, metadataOnly = false) {
    const heading = document.createElement("strong");
    heading.textContent = "Video quality";
    qualityPanel.replaceChildren(heading);
    const addOption = (label, detail, onClick) => {
      const option = document.createElement("button");
      option.type = "button";
      const text = document.createElement("span");
      text.textContent = label;
      option.append(text);
      if (detail) {
        const caption = document.createElement("small");
        caption.textContent = detail;
        option.append(caption);
      }
      option.addEventListener("click", event => {
        if (metadataOnly && !event.isTrusted) return;
        hideQualities();
        button.focus();
        if (isCurrent()) void onClick();
        else {
          shadowLabel("Video changed");
          button.title = "The selected player changed. Open the quality menu again.";
          setTimeout(() => shadowLabel("Downbound"), 2500);
        }
      });
      qualityPanel.append(option);
    };
    const links = globalThis.DownboundSocialLinks;
    const sources = [];
    const addSource = (source, fallbackMimeType = "") => {
      const streamUrl =
        typeof source === "string"
          ? source
          : source?.currentSrc || source?.src || source?.getAttribute?.("src");
      if (!streamUrl || streamUrl.startsWith("blob:")) return;
      const current = streamUrl === (video.currentSrc || video.src);
      const width =
        Number(source?.width || source?.getAttribute?.("width")) ||
        (current ? Number(video.videoWidth) : null);
      const height =
        Number(source?.height || source?.getAttribute?.("height")) ||
        (current ? Number(video.videoHeight) : null);
      sources.push({
        streamUrl,
        mimeType: source?.type || fallbackMimeType || "",
        width,
        height,
        duration: playback?.duration || Number(video.duration) || null,
        title: playback?.title || document.title,
        thumbnailUrl: playback?.thumbnailUrl || video.poster || undefined,
      });
    };
    if (!metadataOnly) {
      addSource(video.currentSrc || video.src);
      addSource(video.getAttribute("src"));
      for (const source of video.querySelectorAll("source[src]"))
        addSource(source);
    }
    if (site === "tiktok") {
      sources.push(
        ...[...(metadataOnly ? [] : links.tiktokPlaybackSources(post, document)), ...extraSources].map((rendition) => ({
          ...rendition,
          mimeType: "video/mp4",
          title: playback?.title || document.title,
          duration: playback?.duration || Number(video.duration) || null,
          thumbnailUrl: playback?.thumbnailUrl || video.poster || undefined,
        })),
      );
    } else {
      sources.push(...extraSources);
    }
    const choices = links.browserPlaybackChoices(post, playback, sources);
    let requireAudio;
    if (["tiktok", "instagram", "facebook"].includes(site) && choices.length) {
      const label = document.createElement("label");
      label.style.cssText = "display:grid;gap:4px;padding:6px 8px;font:500 11px/1.4 system-ui";
      label.append(document.createTextNode("Audio"));
      requireAudio = document.createElement("select");
      requireAudio.style.cssText = "width:100%;padding:6px;border:1px solid var(--ga-border,#40515c);border-radius:6px;background:var(--ga-raised,#24323b);color:var(--ga-text,#e8f0f2);font:inherit";
      for (const [value, text] of [["default", "Use Downbound setting"], ["required", "Require audio"], ["optional", "Allow silent video"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        requireAudio.append(option);
      }
      label.append(requireAudio);
      qualityPanel.append(label);
    }
    const duplicateHeights = new Map();
    for (const choice of choices) {
      const height = choice.height || 0;
      duplicateHeights.set(height, (duplicateHeights.get(height) || 0) + 1);
    }
    const seenHeights = new Map();
    for (const choice of choices) {
      const height = choice.height || 0;
      const sameHeightIndex = (seenHeights.get(height) || 0) + 1;
      seenHeights.set(height, sameHeightIndex);
      const label = choice.audioStreamUrl
        ? height ? `${height}p` : "Available video"
        : choice.sourceType !== "progressive"
        ? `Auto · ${choice.sourceType.toUpperCase()}`
        : height
        ? `${height}p${duplicateHeights.get(height) > 1 ? ` · ${sameHeightIndex}` : ""}`
        : choice.qualityLabel || (choice.streamUrl === playback?.streamUrl
          ? "Current playback"
          : "Available video");
      addOption(
        label,
        choice.audioStreamUrl
          ? "Video with audio"
          : choice.sourceType === "progressive"
          ? `Quick download · ${choice.mimeType.split("/").at(-1).toUpperCase()}`
          : `${choice.sourceType.toUpperCase()} · Downbound selects the highest available stream`,
        () =>
          sendRequest({
            playback: { ...choice, ...(requireAudio && requireAudio.value !== "default" ? { requirePlaybackAudio: requireAudio.value === "required" } : {}) },
            post,
            media: true,
            overlaySelection: true,
          }),
      );
    }
    if (!choices.length) {
      const status = document.createElement("p");
      status.className = "quality-status";
      status.setAttribute("role", "status");
      status.textContent = pending
        ? "Checking this post for video qualities…"
        : "No complete downloadable video source is available for this player yet.";
      qualityPanel.append(status);
    }
    qualityPanel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    qualityPanel.querySelector("button")?.focus();
    return choices.length;
  }
  function place() {
    frame = null;
    if (!globallyEnabled || !host) {
      hide();
      return;
    }
    if (
      !current?.isConnected ||
      preference.hidden ||
      isDismissed() ||
      document.fullscreenElement
    ) {
      hide();
      return;
    }
    const box = current.getBoundingClientRect();
    if (
      box.width < 180 ||
      box.height < 100 ||
      box.bottom < 40 ||
      box.top > innerHeight - 40
    ) {
      hide();
      return;
    }
    host.style.display = "block";
    if (preference.position) {
      const offset = preferences.offset(
        preference.position,
        viewport(),
        size(),
      );
      host.style.top = `${offset.y}px`;
      host.style.left = `${offset.x}px`;
      return;
    }
    const width = host.offsetWidth || 112;
    host.style.top = `${Math.max(6, box.top + 8)}px`;
    host.style.left = `${Math.max(6, Math.min(innerWidth - width - 6, box.right - width - 8))}px`;
  }
  function schedule() {
    if (!globallyEnabled) {
      hide();
      return;
    }
    if (!frame) frame = requestAnimationFrame(place);
  }
  function activate(video) {
    if (!globallyEnabled || isDismissed()) return;
    const source = globalThis.DownboundSocialLinks.socialPlayerSourceIdentity(video,location.href);
    const post=onReddit()?globalThis.DownboundSiteDownloads.redditVideoPost(video,location.href):globalThis.DownboundSocialLinks.postForMediaElement(video,location.href);
    if(onReddit()&&!post)return;
    const feedId = globalThis.DownboundSocialLinks.tiktokFeedPlayerId(video, location.href);
    const changed =
      video !== current || source !== currentSource || post !== currentPost || feedId !== currentFeedId;
    if (!changed && host?.style.display === "block") return;
    ensure();
    if (changed) hideQualities();
    current = video;
    currentSource = source;
    currentPost = post;
    currentFeedId = feedId;
    schedule();
  }
  function redditVideos(){
    const videos=new Set(document.querySelectorAll("video"));
    const roots=[...document.querySelectorAll("shreddit-post,shreddit-player,shreddit-player-2,shreddit-player-static,shreddit-player-static-hlsjs")].slice(0,120);
    for(let i=0;i<roots.length&&i<240;i++){
      const shadow=roots[i].shadowRoot;if(!shadow)continue;
      for(const v of shadow.querySelectorAll("video"))videos.add(v);
      for(const el of shadow.querySelectorAll("shreddit-player,shreddit-player-2,shreddit-player-static,shreddit-player-static-hlsjs"))if(roots.length<240)roots.push(el);
    }
    // Closed Reddit player shadow roots may expose only the player host.
    // Prefer the inner video where it exists, otherwise use its exact host.
    const belongs=(child,host)=>{
      for(let node=child,i=0;node&&i<24;i++,node=node.parentElement||node.getRootNode?.()?.host)if(node===host)return true;
      return false;
    };
    for(const root of roots){
      if(!/^shreddit-player/.test(root.localName||""))continue;
      if(![...videos].some(video=>belongs(video,root)))videos.add(root);
    }
    return [...videos];
  }
  const onReddit=()=>/(^|\.)reddit\.com$/i.test(location.hostname);
  // Vimeo may already be paused before document_idle, with the video covered by
  // its own controls. Do not depend on pointer events reaching the video node.
  // Only a unique, visible player with a media source on an exact Vimeo video page is
  // eligible; never infer a player from a generic landing page or a poster.
  function exactVisibleVimeoPlayer() {
    const links=globalThis.DownboundSiteDownloads;
    if(!links?.vimeoOverlaySource(location.href,location.href))return null;
    // This is public page analysis, not capture of the player's media bytes.
    // An exact Vimeo document with one visible attached player can expose
    // qualities before playback metadata is ready. The desktop still checks
    // the exact URL, availability, non-DRM formats and download selection.
    // Count all visible players first so an unready second player is ambiguous.
    const players=[...document.querySelectorAll("video")].filter(video=>{
      const r=video.getBoundingClientRect(),style=getComputedStyle(video);
      return video.isConnected&&r.width>=180&&r.height>=100&&
        style.display!=="none"&&style.visibility!=="hidden"&&Number(style.opacity)>0&&
        Math.min(r.right,innerWidth)>Math.max(r.left,0)&&Math.min(r.bottom,innerHeight)>Math.max(r.top,0);
    });
    if(players.length!==1)return null;
    const player=players[0];
    return !player.ended&&!player.mediaKeys&&!!(player.currentSrc||player.src)?player:null;
  }
  function activateExistingPlayback() {
    if(globalThis.DownboundSiteDownloads?.vimeoOverlaySource(location.href,location.href)){
      const player=exactVisibleVimeoPlayer();
      if(player)activate(player);
      else if(current){current=null;hide();}
      return;
    }
    const socialSite = globalThis.DownboundSocialLinks?.socialSite(location.href);
    if (["tiktok", "instagram", "facebook"].includes(socialSite)) {
      const player = globalThis.DownboundSocialLinks.activeSocialFeedVideo(
        document.querySelectorAll("video"), location.href, { width: innerWidth, height: innerHeight, allowPaused: true },
      );
      if (player) activate(player);
      else if (current) { current = null; hide(); }
      return;
    }
    const candidates = (onReddit()?redditVideos():[...document.querySelectorAll("video")]).filter(
      (video) => {
        if ((!onReddit() && video.paused) || video.ended || (!onReddit() && video.readyState < 2)) return false;
        if(onReddit()&&!globalThis.DownboundSiteDownloads.redditVideoPost(video,location.href))return false;
        const rect = video.getBoundingClientRect();
        const style = getComputedStyle(video);
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0 &&
          Math.min(rect.right, innerWidth) > Math.max(rect.left, 0) &&
          Math.min(rect.bottom, innerHeight) > Math.max(rect.top, 0)
        );
      },
    );
    if (candidates.length === 1) {
      activate(candidates[0]);
      return;
    }
    if (
      candidates.length > 1 &&
      ["facebook", "instagram"].includes(
        globalThis.DownboundSocialLinks.socialSite(location.href),
      )
    ) {
      const ranked = candidates
        .map((video) => {
          const rect = video.getBoundingClientRect();
          const area = Math.max(
            0,
            Math.min(rect.right, innerWidth) - Math.max(rect.left, 0),
          ) * Math.max(
            0,
            Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0),
          );
          return { video, area };
        })
        .sort((a, b) => b.area - a.area);
      if (
        ranked[0].area > 0 &&
        (!ranked[1] || ranked[0].area > ranked[1].area * 1.2)
      )
        activate(ranked[0].video);
    }
  }
  function refreshVisiblePlayer() {
    if (playbackFrame) return;
    playbackFrame = requestAnimationFrame(() => {
      playbackFrame = null;
      activateExistingPlayback();
      schedule();
    });
  }
  document.addEventListener(
    "pointerover",
    (event) => {
      const video=event.composedPath?.().find(node=>node instanceof HTMLVideoElement||(onReddit()&&/^shreddit-player/.test(node?.localName||"")));
      const social = globalThis.DownboundSocialLinks?.socialSite(location.href);
      if(globalThis.DownboundSiteDownloads?.vimeoOverlaySource(location.href,location.href)) refreshVisiblePlayer();
      else if(["tiktok","instagram","facebook"].includes(social)) {
        const player=globalThis.DownboundSocialLinks.activeSocialFeedVideo(
          document.querySelectorAll("video"),location.href,{width:innerWidth,height:innerHeight,allowPaused:true},
        );
        if(player)activate(player); else refreshVisiblePlayer();
      }
      else if(video)activate(video);
      else if(onReddit())refreshVisiblePlayer();
    },
    true,
  );
  for (const eventName of ["play", "playing", "pause", "timeupdate", "loadedmetadata", "loadeddata", "seeked"])
    document.addEventListener(
      eventName,
      (event) => {
        if (!(event.target instanceof HTMLVideoElement)) return;
        const social = globalThis.DownboundSocialLinks?.socialSite(location.href);
        if (globalThis.DownboundSiteDownloads?.vimeoOverlaySource(location.href,location.href) ||
            ["tiktok","instagram","facebook"].includes(social) ||
            eventName === "timeupdate" || eventName === "loadedmetadata")
          activateExistingPlayback();
        else activate(event.target);
      },
      true,
    );
  document.addEventListener("scroll", refreshVisiblePlayer, {
    passive: true,
    capture: true,
  });
  addEventListener("resize", schedule, { passive: true });
  document.addEventListener("fullscreenchange", schedule);
  document.addEventListener("yt-navigate-finish", () => {
    current = null;
    hide();
  });
  async function send() {
    if (qualityPanel && !qualityPanel.hidden) {
      hideQualities();
      return;
    }
    const video = current;
    if (!video) return;
    const page = location.href;
    if(onReddit()){await redditQualityPicker(video,page);return;}
    if (globalThis.DownboundSiteDownloads?.publicMediaSite(page) === "vimeo") {
      const source = globalThis.DownboundSiteDownloads.vimeoOverlaySource(page, page);
      const initialSource = video.currentSrc || video.src;
      const valid = () => Boolean(source && globallyEnabled && current === video && video.isConnected &&
        location.href === page && (video.currentSrc || video.src) === initialSource && exactVisibleVimeoPlayer() === video);
      if (!valid()) { shadowLabel("Unavailable"); return; }
      await publicQualityPicker(source, valid);
      return;
    }
    const source = video.currentSrc || video.src;
    const links = globalThis.DownboundSocialLinks;
    const site = links.socialSite(page);
    const feedIdAtClick = links.tiktokFeedPlayerId(video, page);
    const postMatchesFeed = post => !feedIdAtClick || links.postLink(post, page)?.endsWith("/video/" + feedIdAtClick);
    let playerPost = links.postForMediaElement(video, page);
    if (video.mediaKeys) { shadowLabel("Protected video"); return; }
    const playerIdentity = links.socialPlayerSourceIdentity(video,page);
    if (site === "facebook" && typeof playerIdentity === "object" && !playerPost) {
      shadowLabel("Open video post"); return;
    }
    const isCurrentPost = () =>
      globallyEnabled &&
      current === video &&
      video.isConnected && !video.mediaKeys &&
      location.href === page &&
      (links.postForMediaElement(video, page) === playerPost || (site === "tiktok" && feedIdAtClick && !playerPost && postMatchesFeed(links.postForMediaElement(video, page)))) &&
      links.tiktokFeedPlayerId(video, page) === feedIdAtClick;
    const isCurrent = () => isCurrentPost() && links.socialPlayerSourceIdentity(video,page) === playerIdentity;
    const isSupportedSocial = ["tiktok", "instagram", "facebook"].includes(
      site,
    );
    const manifest =
      /^https?:\/\//.test(source) && /\.(?:m3u8|mpd)(?:$|[?#])/i.test(source);
    const media =
      isSupportedSocial || manifest || provider || !/^https?:\/\//.test(source);
    button.disabled = true;
    shadowLabel("Sending…");
    try {
      let playback;
      let post;
      const localTikTokSources = site === "tiktok" && playerPost && postMatchesFeed(playerPost)
        ? links.tiktokPlaybackSources(playerPost, document, false)
        : [];
      if (isSupportedSocial) {
        const local =
          globalThis.DownboundResolveSocialPlayback?.(video) ||
          (site === "tiktok"
            ? globalThis.DownboundResolveTikTokPlayback?.(video)
            : null);
        const active = local
          ? { playback: local }
          : localTikTokSources.length ? null
          : await api.runtime
              .sendMessage({
                type: "downbound:resolve-playback",
                sourceUrl: source,
              })
              .catch(() => null);
        if (!isCurrentPost()) return;
        if (!playerPost && site === "tiktok") playerPost = links.postForMediaElement(video, page);
        playback = isCurrent() ? active?.playback || null : null;
        if (playback && ((playerPost && playback.postUrl !== playerPost) || !postMatchesFeed(playback.postUrl))) playback = null;
        post =
          (postMatchesFeed(playerPost) ? playerPost : null) || playback?.postUrl ||
          (site !== "tiktok" ? links.postLink(page, page) : null);
        if (!post) {
          if (site === "tiktok" && isCurrent()) {
            const feedId = links.tiktokFeedPlayerId(video,page);
            const sameFeedPlayer = () => {
              if(!isCurrent() || links.tiktokFeedPlayerId(video,page)!==feedId) return false;
              return !video.mediaKeys && !video.ended &&
                links.socialPlayerVisibleArea(video,page,{width:innerWidth,height:innerHeight})>0;
            };
            if (feedId) {
              shadowLabel("Checking video...");
              const resolved = await links.resolveTikTokFeedPost(video,page,{isCurrent:sameFeedPlayer});
              if (!sameFeedPlayer()) return;
              if (resolved?.id === feedId) {
                const count=showQualities(null,resolved.post,site,video,sameFeedPlayer,resolved.sources,false,true);
                if(count)return;
                // The exact post is proven, but the page has no complete local
                // rendition. Ask the authenticated desktop for its captured
                // formats without leaving the feed or guessing a stream.
                if (sameFeedPlayer()) {
                  await publicQualityPicker(resolved.post, sameFeedPlayer, true);
                }
                return;
              }
            }
            if(isCurrent())showTikTokShareFallback(page,feedId?sameFeedPlayer:isCurrent,feedId);
            return;
          }
          shadowLabel("Open video post");
          button.title =
            "Downbound could not tie this player to an individual social post. Open the video post and try again.";
          setTimeout(() => shadowLabel("Downbound"), 3000);
          return;
        }
      }
      if (isSupportedSocial) {
        const localSources = site === "tiktok" ? localTikTokSources : [
          ...(globalThis.DownboundHydratedSocialPlaybackSources?.(post) || []),
          ...links.metaEmbeddedPlaybackSources(post, document),
          ...links.metaPlaybackSources(post, page, document),
        ];
        const isCurrentPlayer = isCurrent;
        if (!isCurrentPlayer()) return;
        const count = showQualities(playback, post, site, video, isCurrentPlayer, localSources, true);
        if (!count) {
          const fetched = links.fetchPostPlaybackSources(post, page);
          // Hydration is a message round trip, not a synchronous cache read.
          // Wait briefly for exact-post renditions before falling back to desktop
          // analysis. Never reuse another card's source on navigation.
          let sources = await fetched;
          if (site === "facebook" && !sources.length) {
            for (let attempt = 0; attempt < 6 && isCurrentPlayer() && !qualityPanel.hidden; attempt++) {
              const hydrated = globalThis.DownboundHydratedSocialPlaybackSources?.(post) || [];
              if (hydrated.length) { sources = hydrated; break; }
              await new Promise(resolve => setTimeout(resolve, 250));
            }
          }
          if (isCurrentPlayer() && !qualityPanel.hidden) {
            showQualities(
              null,
              post,
              site,
              video,
              isCurrentPlayer,
              [
                ...sources,
                ...(globalThis.DownboundHydratedSocialPlaybackSources?.(post) ||
                  []),
              ],
            );
          }
          else hideQualities();
          // The browser may have already forwarded an exact active capture to
          // the desktop even when the local rendition list was unavailable.
          // Keep the user in the in-browser picker; never analyze a feed URL.
          if (isCurrentPlayer() && !qualityPanel.hidden && !qualityPanel.querySelector("button") &&
              links.postLink(post, post) === post && postMatchesFeed(post)) {
            await publicQualityPicker(post, isCurrentPlayer, true);
          }
        }
        return;
      }
      await sendRequest({ playback, post, media, source, manifest });
    } catch (error) {
      shadowLabel("Unavailable");
      button.title = error.message;
    } finally {
      button.disabled = false;
      if (!qualityPanel?.hidden) shadowLabel("Downbound");
      else setTimeout(() => shadowLabel("Downbound"), 2500);
    }
  }
  async function redditQualityPicker(video,page){
    const links=globalThis.DownboundSiteDownloads,post=links.redditVideoPost(video,page);
    const manifest=links.redditVideoManifest(video,page),source=manifest||post;
    const valid=()=>globallyEnabled&&current===video&&video.isConnected&&location.href===page&&links.redditVideoPost(video,page)===post&&(!manifest||links.redditVideoManifest(video,page)===manifest);
    if(!post||!valid())return;
    await publicQualityPicker(source, valid);
  }
  async function publicQualityPicker(source, valid, allowMediaStudio = false) {
    const status=document.createElement("p");status.className="quality-status";status.textContent="Checking available qualities...";
    qualityPanel.replaceChildren(status);qualityPanel.hidden=false;button.setAttribute("aria-expanded","true");button.disabled=true;
    try{
      const site=globalThis.DownboundSocialLinks?.socialSite(location.href);
      const result=await api.runtime.sendMessage({type:"download",kind:"media",url:source,overlayFormats:true,...(site==="tiktok"?{}:{includeSiteCookies:false})});
      if(!valid()||qualityPanel.hidden)return;
      if(!result?.success||!result.analysisId||!Array.isArray(result.formats)||!result.formats.length)throw Error(result?.error||"No downloadable qualities were returned.");
      const heading=document.createElement("strong");heading.textContent="Video quality";qualityPanel.replaceChildren(heading);
      for(const format of result.formats.slice(0,16)){
        const option=document.createElement("button");option.type="button";
        option.textContent=format.height?format.height+"p":String(format.quality||"Original");
        const detail=document.createElement("small");detail.textContent=String(format.ext||"").toUpperCase();option.append(detail);
        option.addEventListener("click",event=>{if(!event.isTrusted||!valid()){hideQualities();return;}hideQualities();void sendRequest({post:source,media:true,overlayAnalysisId:result.analysisId,overlayFormatId:format.formatId});});
        qualityPanel.append(option);
      }
    }catch(e){
      if(valid()&&!qualityPanel.hidden){
        status.textContent=e.message||"Quality analysis failed.";
        qualityPanel.replaceChildren(status);
        if(allowMediaStudio){
          const review=document.createElement("button");
          review.type="button";
          review.textContent="Open this post in Media Studio";
          review.addEventListener("click",event=>{
            if(!event.isTrusted||!valid()){hideQualities();return;}
            hideQualities();
            void sendRequest({post:source,media:true});
          });
          qualityPanel.append(review);
        }
      }
    }
    finally{button.disabled=false;}
  }
  async function sendRequest({
    playback,
    post,
    media,
    source,
    manifest,
    overlaySelection,
    overlayAnalysisId,
    overlayFormatId,
  }) {
    button.disabled = true;
    shadowLabel("Sending…");
    try {
      const result = await api.runtime.sendMessage({
        type: "download",
        url:
          playback?.streamUrl ||
          post ||
          (manifest ? source : media ? location.href : source),
        kind: media ? "media" : "file",
        ...(playback ? { playback } : {}),
        ...(overlaySelection ? { overlaySelection: true } : {}),
        ...(overlayAnalysisId ? { overlayAnalysisId, overlayFormatId, ...(globalThis.DownboundSocialLinks?.socialSite(location.href)==="tiktok"?{}:{includeSiteCookies:false}) } : {}),
      });
      shadowLabel(
        result?.success
          ? result.id
            ? "Added to downloads ✓"
            : "Sent for analysis"
          : "Unavailable",
      );
      button.title =
        result?.error ||
        (result?.id
          ? "Downbound added this video to your downloads."
          : ["facebook", "instagram", "tiktok"].includes(
                globalThis.DownboundSocialLinks.socialSite(location.href),
              )
            ? "No complete active playback source was captured. Continue with this post in Media Studio."
            : "Open Downbound to manage this request.");
    } catch (error) {
      shadowLabel(error?.ambiguous ? "Check downloads" : "Open Downbound");
      button.title = error.message;
    } finally {
      button.disabled = false;
      setTimeout(() => shadowLabel("Downbound"), 2500);
    }
  }
  function shadowLabel(text) {
    if (!button) return;
    const idle = text === "Downbound";
    button.toggleAttribute("data-brand", idle);
    button.querySelector(".wordmark").hidden = !idle;
    const label = button.querySelector(".label");
    label.hidden = idle;
    label.textContent = idle ? "" : text;
  }
})();
