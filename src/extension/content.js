(() => {
  const api = globalThis.browser || globalThis.chrome;
  const pref = globalThis.DownboundDownloadPreferences;
  let extensionEnabled = false;
  let captureDownloads = false;
  let preferenceRead = 0;
  let lastDownloadGestureAt = 0;
  const seen = new Set();
  const observedMedia = new Map();
  const socialLinks = new Set();
  let fallbackNotice;

  const refreshCapture = async () => {
    const read = ++preferenceRead;
    captureDownloads = false;
    try {
      const settings = await pref.get(api, location.href);
      if (read === preferenceRead) {
        captureDownloads = settings.automatic && !settings.keepInBrowser;
        notifyGeneratedBlobCapture?.();
      }
    } catch {
      /* Leave downloads in the browser when preferences are unavailable. */
    }
  };

  void api.storage.local
    .get([pref.enabledKey])
    .then((data) => {
      extensionEnabled = data[pref.enabledKey] !== false;
      if (extensionEnabled) scan();
    })
    .catch(() => {
      extensionEnabled = false;
    });
  void refreshCapture();

  // Main-world page scripts can create and click detached Blob anchors. Their
  // clicks never bubble into a content script. This bridge passes only the Blob
  // URL and filename; the actual bytes still travel through browser-payload.
  const generatedBlobType = "downbound:generated-blob";
  const notifyGeneratedBlobCapture = () => {
    if (typeof window.postMessage !== "function") return;
    window.postMessage(
      {
        type: generatedBlobType + ":enable",
        enabled: captureDownloads,
      },
      location.origin,
    );
  };
  if (typeof window.addEventListener === "function") {
    window.addEventListener("message", (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.type === generatedBlobType + ":fallback") {
        let fallbackUrl;
        try {
          fallbackUrl = new URL(data.url);
        } catch {
          return;
        }
        if (
          fallbackUrl.protocol !== "blob:" ||
          fallbackUrl.origin !== location.origin
        )
          return;
        const fallbackName =
          typeof data.filename === "string"
            ? data.filename.slice(0, 220)
            : "browser-file";
        showFallbackNotice(
          "Downbound could not capture this generated file. It has not been saved to your browser.",
          () => fallbackAnchor(fallbackUrl.href, fallbackName),
        );
        return;
      }
      if (
        !data ||
        data.type !== generatedBlobType ||
        typeof data.id !== "string" ||
        data.id.length > 80
      )
        return;
      const ack = (state, extra = {}) =>
        window.postMessage(
          {
            type: generatedBlobType + ":ack",
            id: data.id,
            state,
            ...extra,
          },
          location.origin,
        );
      let url;
      try {
        url = new URL(data.url);
      } catch {
        ack("complete", { accepted: false });
        return;
      }
      if (
        !captureDownloads ||
        url.protocol !== "blob:" ||
        url.origin !== location.origin ||
        Date.now() - lastDownloadGestureAt > 30000
      ) {
        ack("complete", { accepted: false });
        return;
      }
      const filename =
        typeof data.filename === "string"
          ? data.filename.slice(0, 220)
          : "browser-file";
      lastDownloadGestureAt = 0;
      ack("received");
      void transferBlob(url.href, filename).then(
        () => ack("complete", { accepted: true }),
        (error) => {
          ack("complete", {
            accepted: false,
            ambiguous: Boolean(error.ambiguous),
          });
          if (error.ambiguous)
            showFallbackNotice(
              "Downbound did not confirm whether this file was accepted. Check your downloads before retrying.",
              null,
            );
        },
      );
    });
  }

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[pref.enabledKey]) {
      extensionEnabled = changes[pref.enabledKey].newValue !== false;
      if (extensionEnabled) scan();
    }
    if (
      changes[pref.enabledKey] ||
      changes[pref.automaticKey] ||
      changes[pref.siteKey("keep", location.href)]
    )
      void refreshCapture();
  });

  function responseError(response, fallback) {
    const error = new Error(response?.error || fallback);
    if (response?.ambiguous) error.ambiguous = true;
    if (["AUTH_REQUIRED", "VERIFICATION_PAGE"].includes(response?.code))
      error.unusableResponse = true;
    return error;
  }

  async function downloadInBrowser(url, filename) {
    const response = await api.runtime.sendMessage({
      type: "browser-download-fallback",
      url,
      filename,
    });
    if (!response || response.success === false)
      throw responseError(
        response,
        "The browser could not start this download.",
      );
    return response;
  }

  function fallbackAnchor(url, filename, blob) {
    const native = document.createElement("a");
    const fallbackUrl = blob && URL.createObjectURL?.(blob);
    native.href = fallbackUrl || url;
    native.download = filename || "browser-file";
    native.rel = "noopener";
    document.body.append(native);
    native.click();
    native.remove();
    if (fallbackUrl) setTimeout(() => URL.revokeObjectURL(fallbackUrl), 30000);
  }

  function showFallbackNotice(message, onBrowser) {
    if (!document.documentElement) return;
    fallbackNotice?.remove();
    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed;right:18px;bottom:18px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>
      :host{all:initial}
      .panel{box-sizing:border-box;display:flex;align-items:center;gap:12px;max-width:min(440px,calc(100vw - 36px));padding:13px 14px;border:1px solid #3c4854;border-radius:12px;background:#151b22;color:#eef2f6;box-shadow:0 12px 36px #0006;font:500 12px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
      .message{flex:1;min-width:0}
      button{border:1px solid #43515f;border-radius:8px;background:#202a35;color:#f7fafc;padding:8px 10px;font:600 11px system-ui,-apple-system,sans-serif;cursor:pointer;white-space:nowrap}
      button:hover{background:#2b3948}
      button:focus-visible{outline:2px solid #9bd8c0;outline-offset:2px}
      button:disabled{opacity:.6;cursor:wait}
      .close{padding:4px 7px;font-size:16px;font-weight:400}
      @media(prefers-reduced-motion:reduce){*{transition:none!important}}
    </style><div class="panel" role="status" aria-live="polite"><span class="message"></span><button class="save" type="button">Save with browser</button><button class="close" type="button" aria-label="Dismiss">×</button></div>`;
    const messageNode = shadow.querySelector(".message");
    messageNode.textContent = String(
      message || "Downbound could not capture this file.",
    );
    const save = shadow.querySelector(".save");
    if (typeof onBrowser !== "function") save.remove();
    else
      save.addEventListener("click", async () => {
        save.disabled = true;
        try {
          await onBrowser();
          host.remove();
          if (fallbackNotice === host) fallbackNotice = null;
        } catch (error) {
          messageNode.textContent =
            error?.message || "The browser could not save this file.";
          save.disabled = false;
        }
      });
    shadow.querySelector(".close").addEventListener("click", () => {
      host.remove();
      if (fallbackNotice === host) fallbackNotice = null;
    });
    document.documentElement.append(host);
    fallbackNotice = host;
  }

  async function captureDownloadLink(url, filename, kind = "file") {
    const settings = await pref.get(api, location.href, url);
    if (!settings.automatic || settings.keepInBrowser) {
      await downloadInBrowser(url, filename);
      return;
    }
    const response = await api.runtime.sendMessage({
      type: "download",
      url,
      kind,
      filename,
      includeSiteCookies: settings.includeSiteCookies,
    });
    if (!response || response.success === false)
      throw responseError(response, "Downbound did not accept this download.");
  }

  function handoffDownload(url, filename, kind = "file") {
    if (url.startsWith("blob:")) {
      void transferBlob(url, filename || "browser-file").catch((error) => {
        if (error.ambiguous) {
          showFallbackNotice(
            "Downbound did not confirm whether this file was accepted. Check your downloads before retrying.",
            null,
          );
          return;
        }
        showFallbackNotice(
          error.message || "Downbound could not capture this generated file.",
          () => fallbackAnchor(url, filename),
        );
      });
      return;
    }
    void captureDownloadLink(url, filename, kind).catch(async (error) => {
      if (error.browserAssistedAttempted) {
        showFallbackNotice(
          error.message || "The browser could not send this file to Downbound.",
          null,
        );
        return;
      }
      if (error.ambiguous) {
        showFallbackNotice(
          "Downbound did not confirm whether this download was accepted. Check your downloads before retrying.",
          null,
        );
        return;
      }
      try {
        await transferInBrowser(url, filename);
      } catch (browserError) {
        if (browserError.unusableResponse) return;
        if (browserError.ambiguous) {
          showFallbackNotice(
            "The browser transfer may already have reached Downbound. Check your downloads before retrying.",
            null,
          );
          return;
        }
        showFallbackNotice(
          browserError.message ||
            error.message ||
            "Downbound could not capture this download.",
          () => downloadInBrowser(url, filename),
        );
      }
    });
  }

  // ChatGPT can stop click events before they reach the normal bubble-phase
  // handoff. Catch only explicit file/media links on ChatGPT pages; every other
  // site keeps the normal page-first click behavior below.
  function captureChatGPTDownload(event) {
    if (
      !captureDownloads ||
      event.defaultPrevented ||
      event.isTrusted !== true ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      globalThis.DownboundSiteDownloads?.providerFor(location.href) !== "ChatGPT"
    )
      return;
    const path = event.composedPath?.() || [];
    const selector = "a[href],button,[role='button']";
    const link =
      path.find((node) => node?.matches?.(selector)) ||
      event.target?.closest?.(selector);
    if (!link) return;
    const downloadAttribute = Boolean(
      link.hasAttribute?.("download") ||
      (typeof link.download === "string" && link.download.length > 0),
    );
    const label = [
      link.textContent,
      link.getAttribute?.("aria-label"),
      link.getAttribute?.("title"),
      link.getAttribute?.("data-testid"),
      link.getAttribute?.("data-action"),
      link.getAttribute?.("data-tooltip"),
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 320);
    const downloadIntent =
      /\b(?:download|export|save\s+(?:file|image|video|audio|original))\b/i.test(
        label,
      ) ||
      /(?:descargar|baixar|t[eé]l[eé]charger|herunterladen|scarica|ダウンロード|下载|다운로드|تنزيل|تحميل)/i.test(
        label,
      );
    const href =
      link.href ||
      link.getAttribute?.("data-download-url") ||
      link.getAttribute?.("data-url") ||
      link.getAttribute?.("data-href") ||
      link.getAttribute?.("href");
    if (!href) {
      // ChatGPT may create a detached Blob link after its download button is
      // clicked, then stop propagation before the normal page listener.
      // Record the explicit intent and leave the site's handler untouched.
      if (downloadIntent) lastDownloadGestureAt = Date.now();
      return;
    }
    let target;
    try {
      target = new URL(href, location.href);
    } catch {
      return;
    }
    const blob =
      target.protocol === "blob:" && target.origin === location.origin;
    const safeHttp = ["http:", "https:"].includes(target.protocol);
    if (!blob && !safeHttp) return;
    const mediaOrFilePath =
      /\.(?:mp4|webm|mov|m4v|mkv|mp3|m4a|wav|flac|png|jpe?g|webp|avif|gif|pdf|zip|7z|rar|tar|gz|bz2|xz|iso|exe|msi|apk|dmg|docx?|xlsx?|pptx?|epub)(?:$)/i.test(
        target.pathname,
      );
    const chatGPTFileHost =
      /^(?:[a-z0-9-]+\.)*oaiusercontent\.com$|^(?:[a-z0-9-]+\.)*oaistatic\.com$/i.test(
        target.hostname,
      );
    const chatGPTFileRoute =
      target.hostname === new URL(location.href).hostname &&
      /^\/backend-api\/files\/[^/]+\/download(?:\/|$)/i.test(target.pathname);
    const explicitExternalDownload =
      safeHttp && target.origin !== location.origin && downloadIntent;
    const directExternalFile =
      safeHttp && target.origin !== location.origin && mediaOrFilePath;
    if (!(
      downloadAttribute ||
      chatGPTFileRoute ||
      (blob && downloadIntent) ||
      chatGPTFileHost ||
      explicitExternalDownload ||
      directExternalFile
    ))
      return;
    const filename = String(
      link.download ||
        link.getAttribute?.("download") ||
        link.getAttribute?.("data-filename") ||
        link.getAttribute?.("data-name") ||
        "",
    )
      .trim()
      .slice(0, 220);
    event.preventDefault();
    event.stopPropagation?.();
    lastDownloadGestureAt = 0;
    const kind =
      safeHttp && globalThis.DownboundSocialLinks.socialSite(target.href)
        ? "media"
        : "file";
    handoffDownload(target.href, filename, kind);
  }

  // Direct torrent metadata links can open Chromium's native Save As before
  // downloads.onCreated is emitted. Capture explicit same-origin unsigned downloads
  // and torrent anchors only; ordinary navigations remain browser-owned.
  function captureExplicitDownload(event) {
    if (!captureDownloads || event.defaultPrevented || event.isTrusted !== true ||
        event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.altKey || event.shiftKey) return;
    const link = (event.composedPath?.() || []).find(node => node?.matches?.("a[href]")) ||
      event.target?.closest?.("a[href]");
    if (!link || link.hasAttribute?.("ping") || link.hasAttribute?.("onclick") || link.hasAttribute?.("target") || link.hasAttribute?.("referrerpolicy") || link.hasAttribute?.("rel")) return;
    let target;
    try { target = new URL(link.href, location.href); } catch { return; }
    if (!["http:", "https:"].includes(target.protocol) || target.username ||
        target.password) return;
    const torrent = /\.torrent$/i.test(target.pathname);
    const explicit = target.origin === location.origin && !target.search && !target.hash && link.hasAttribute?.("download");
    if (!torrent && !explicit) return;
    const filename = String(link.download || link.getAttribute?.("download") || "").trim().slice(0, 220);
    event.preventDefault();
    event.stopImmediatePropagation?.();
    event.stopPropagation?.();
    handoffDownload(target.href, filename, "file");
  }
  document.addEventListener("click", (event) => {
    captureExplicitDownload(event);
    if (!event.defaultPrevented &&
        globalThis.DownboundSiteDownloads?.providerFor(location.href) === "ChatGPT")
      captureChatGPTDownload(event);
  }, true);

  // HTTP(S) downloads are captured from the browser's own downloads.onCreated
  // event. Taking over the click before the browser creates that event breaks
  // sites whose Download control opens a page or builds the request itself.
  // Pre-click capture is limited to generated Blob files and controls that
  // explicitly expose a download URL; ordinary navigation is never cancelled.
  document.addEventListener("click", (event) => {
    if (
      !captureDownloads ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    const path = event.composedPath?.() || [];
    const selector = "a[href],button,[role='button']";
    const link =
      path.find((node) => node?.matches?.(selector)) ||
      event.target?.closest?.(selector);
    if (!link) return;
    const downloadAttribute = Boolean(
      link.hasAttribute?.("download") ||
      (typeof link.download === "string" && link.download.length > 0),
    );
    const label = [
      link.textContent,
      link.getAttribute?.("aria-label"),
      link.getAttribute?.("title"),
      link.getAttribute?.("data-testid"),
      link.getAttribute?.("data-action"),
      link.getAttribute?.("data-tooltip"),
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 320);
    const downloadIntent =
      downloadAttribute ||
      /\b(?:download|export|save\s+(?:file|image|video|audio|original))\b/i.test(
        label,
      ) ||
      /(?:descargar|baixar|t[eé]l[eé]charger|herunterladen|scarica|ダウンロード|下载|다운로드|تنزيل|تحميل)/i.test(
        label,
      );
    const declaredDownloadUrl = String(
      link.getAttribute?.("data-download-url") || "",
    );
    const trusted = event.isTrusted === true;
    const recentGesture =
      !trusted && Date.now() - lastDownloadGestureAt <= 10000;
    if (!trusted && !recentGesture) return;
    const href = link.href || declaredDownloadUrl || link.getAttribute?.("href");
    if (!href) {
      // AI sites often generate detached Blob links after this button click.
      // The MAIN-world bridge and isolated listener share this gesture window.
      if (trusted && downloadIntent) lastDownloadGestureAt = Date.now();
      return;
    }
    let target;
    try {
      target = new URL(href, location.href);
    } catch {
      return;
    }
    const isBlob =
      target.protocol === "blob:" && target.origin === location.origin;
    if (!isBlob && !["http:", "https:"].includes(target.protocol)) return;
    // A normal HTTP(S) link must reach the browser: its download event carries
    // the real final URL, cookies and referrer. Record the gesture instead so a
    // site-generated detached Blob can still be captured.
    if (!isBlob && !declaredDownloadUrl) {
      if (trusted && downloadIntent) lastDownloadGestureAt = Date.now();
      return;
    }
    const url = target.href;
    const filename = String(
      link.download ||
        link.getAttribute?.("download") ||
        link.getAttribute?.("data-filename") ||
        link.getAttribute?.("data-name") ||
        "",
    )
      .trim()
      .slice(0, 220);
    event.preventDefault();
    if (recentGesture) lastDownloadGestureAt = 0;
    handoffDownload(url, filename || (isBlob ? "browser-file" : ""));
  });

  async function transferInBrowser(url, filename) {
    const result = await api.runtime.sendMessage({
      type: "browser-fetch",
      url,
      filename,
    });
    if (!result || result.success === false)
      throw responseError(result, "The browser could not retry this download.");
    return result;
  }

  async function transferBlob(url, filename) {
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok)
      throw new Error("The generated browser file is no longer available.");
    return globalThis.DownboundBrowserTransfer.streamResponse(response, {
      page: location.href,
      filename: filename || "browser-file",
      send: async (message) => {
        const result = await api.runtime.sendMessage({
          type: "browser-payload",
          ...message,
        });
        if (!result || result.success === false)
          throw responseError(result, "Downbound desktop is unavailable.");
        return result;
      },
      // Some Blob URL responses report Content-Length: 0 despite containing bytes.
      // Treat zero as unknown and count the actual stream instead.
      trustContentLength: response.headers.get("content-length") !== "0",
    });
  }
  const isTikTok =
    globalThis.DownboundSocialLinks.socialSite(location.href) === "tiktok";
  const social =
    window === window.top &&
    globalThis.DownboundSocialLinks.socialSite(location.href);
  let socialPage = location.href;
  const cardLinks = globalThis.DownboundSocialLinks;
  let contextTarget;
  const hydratedPlaybackByPost = new Map();
  const facebookTracksByPost = new Map();
  const hydrationMessage = "downbound:social-playback-sources";
  if (social === "tiktok") {
    window.addEventListener("message",event=>{
      if(event.source!==window||event.origin!==location.origin||event.data?.type!=="downbound:tiktok-feed-records")return;
      cardLinks.rememberTikTokFeedRecords(event.data.records);
    });
    window.postMessage({type:"downbound:request-tiktok-feed-records"},location.origin);
  }
  globalThis.DownboundHydratedSocialPlaybackSources = (post) => {
    if (
      ["instagram", "facebook"].includes(social) &&
      cardLinks.postLink(post, location.href) === post
    )
      window.postMessage(
        { type: "downbound:resolve-social-playback", postUrl: post },
        location.origin,
      );
    const entry = hydratedPlaybackByPost.get(post);
    if (!entry || entry.expiresAt <= Date.now()) {
      hydratedPlaybackByPost.delete(post);
      return [];
    }
    return entry.sources;
  };
  if (social && ["facebook", "instagram"].includes(social)) {
    window.addEventListener("message", (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (
        !data ||
        data.type !== hydrationMessage ||
        typeof data.postUrl !== "string" ||
        !Array.isArray(data.sources) ||
        data.sources.length > 48
      )
        return;
      const post = cardLinks.postLink(data.postUrl, location.href);
      if (
        !post ||
        post !== data.postUrl ||
        cardLinks.socialSite(post) !== social
      )
        return;
      const previous = hydratedPlaybackByPost.get(post);
      const previousSources =
        previous?.expiresAt > Date.now() ? previous.sources : [];
      const sources = cardLinks
        .browserPlaybackChoices(post, null, [
          ...previousSources,
          ...data.sources,
        ])
        .slice(0, 48);
      if (!sources.length) return;
      hydratedPlaybackByPost.set(post, {
        sources,
        expiresAt: Date.now() + 2 * 60 * 1000,
      });
      while (hydratedPlaybackByPost.size > 40)
        hydratedPlaybackByPost.delete(
          hydratedPlaybackByPost.keys().next().value,
        );
    });
  }
  if (["youtube", "tiktok", "dribbble"].includes(social)) {
    document.addEventListener(
      "contextmenu",
      (event) => {
        contextTarget = {
          node: event.composedPath()[0],
          page: location.href,
          time: Date.now(),
        };
      },
      true,
    );
  }

  function showCardVideos(urls, page, message) {
    const dialog = document.createElement("dialog");
    dialog.id = "downbound-card-videos";
    document.getElementById(dialog.id)?.remove();
    Object.assign(dialog.style, {
      color: "#f5f5f5",
      background: "#181818",
      border: "1px solid #666",
      borderRadius: "12px",
      padding: "20px",
      maxWidth: "min(400px, 90vw)",
      font: "15px system-ui",
      zIndex: "2147483647",
    });
    dialog.setAttribute("aria-label", "Downbound video download");
    const status = document.createElement("p");
    status.textContent = message;
    status.setAttribute("role", "status");
    dialog.append(status);
    const button = (label, action) => {
      const element = document.createElement("button");
      Object.assign(element.style, {
        display: "block",
        marginTop: "10px",
        padding: "8px 12px",
        color: "#171717",
        background: "#fff",
        borderRadius: "6px",
        cursor: "pointer",
      });
      element.textContent = label;
      element.addEventListener("click", action);
      dialog.append(element);
    };
    for (const [index, url] of urls.entries()) {
      const extension = new URL(url).pathname.split(".").at(-1).toUpperCase();
      button(`Download video ${index + 1} (${extension})`, async () => {
        status.textContent = "Sending video to Downbound…";
        try {
          await sendCardVideo(url, page);
          dialog.close();
        } catch (error) {
          status.textContent = error.message;
        }
      });
    }
    button("Close", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  async function sendCardVideo(url, page) {
    const result = await api.runtime.sendMessage({
      type: "downbound:dribbble-video",
      url,
      page,
    });
    if (!result?.success)
      throw new Error(
        result?.error || "Downbound could not accept this video.",
      );
  }

  async function downloadDribbbleCard(shot, target, mediaUrl) {
    const urls = new Set();
    const add = (value) => {
      const url = cardLinks.dribbbleAsset(value, shot);
      if (url && urls.size < 12) urls.add(url);
    };
    const scanVideo = (root) => {
      for (const video of root.querySelectorAll("video")) {
        add(video.currentSrc);
        add(video.getAttribute("src"));
        for (const source of video.querySelectorAll("source[src]"))
          add(source.getAttribute("src"));
      }
    };
    const shotId = new URL(shot).pathname.match(/^\/shots\/(\d+)/)[1];
    const card = target?.closest?.(
      `[data-shot-id="${shotId}"],a[href*="/shots/${shotId}-"]`,
    );
    if (card) scanVideo(card);
    add(mediaUrl);
    try {
      const local = new URL(new URL(shot).pathname, location.origin);
      const response = await fetch(local.href, {
        mode: "same-origin",
        signal: AbortSignal.timeout(5000),
      });
      if (
        response.ok &&
        cardLinks.postLink(response.url, location.href) === shot
      ) {
        const document = new DOMParser().parseFromString(
          await response.text(),
          "text/html",
        );
        for (const meta of document.querySelectorAll(
          'meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"]',
        ))
          add(meta.content);
        const shotContent = document.querySelector(
          `[data-shot-id="${shotId}"]`,
        );
        if (shotContent) scanVideo(shotContent);
        else
          for (const gallery of document.querySelectorAll(
            ".shot-media, .shot-images, [data-testid='shot-media']",
          ))
            scanVideo(gallery);
      }
    } catch {
      /* A loaded card can still offer a public source. */
    }
    if (urls.size === 1) await sendCardVideo([...urls][0], shot);
    else
      showCardVideos(
        [...urls],
        shot,
        urls.size
          ? "Choose a video from this Dribbble shot."
          : "Downbound couldn’t find a downloadable video on this Dribbble shot.",
      );
  }
  function rememberPosts(root) {
    if (!social) return;
    if (location.href !== socialPage) {
      socialPage = location.href;
      socialLinks.clear();
    }
    const anchors = root.matches?.("a[href]")
      ? [root]
      : root.querySelectorAll?.("a[href]") || [];
    for (const anchor of anchors) {
      try {
        const url = globalThis.DownboundSocialLinks.postLink(
          anchor.href,
          location.href,
        );
        if (url) socialLinks.add(url);
      } catch {}
      if (socialLinks.size >= 500) break;
    }
  }
  if (social)
    api.runtime.onMessage.addListener((message, sender, respond) => {
      if (sender.id !== api.runtime.id || message.type !== "social-links")
        return;
      rememberPosts(document);
      respond({ links: [...socialLinks] });
    });
  const send = (media) => {
    if (!media.url || seen.has(media.url)) return;
    try {
      const url = new URL(media.url, location.href);
      if (!["http:", "https:"].includes(url.protocol)) return;
      observedMedia.set(url.href, {
        ...media,
        url: url.href,
        title: document.title,
      });
      if (observedMedia.size > 100)
        observedMedia.delete(observedMedia.keys().next().value);
      if (seen.has(url.href)) return;
      seen.add(url.href);
      // Media-heavy long-lived pages must not grow this cache indefinitely.
      if (seen.size > 100) seen.delete(seen.values().next().value);
      api.runtime
        .sendMessage({
          type: "media-detected",
          media: { ...media, url: url.href, title: document.title },
        })
        .catch(() => {});
    } catch {
      /* non-downloadable URL */
    }
  };
  function activeTikTokPost() {
    const video = cardLinks.activeSocialFeedVideo(
      document.querySelectorAll("video"),
      location.href,
      { width: innerWidth, height: innerHeight, allowPaused: true },
    );
    return (video && cardLinks.postForMediaElement(video, location.href)) ||
      cardLinks.postLink(location.href, location.href);
  }
  const visibleVideoArea = (video) => {
    const rect = video.getBoundingClientRect();
    const style = getComputedStyle(video);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) <= 0
    )
      return 0;
    return (
      Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)) *
      Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0))
    );
  };
  const playbackSessionByVideo = new WeakMap();
  const playbackReports = new Map();
  const playbackReportAttempts = new WeakMap();
  function adaptiveType(url, hint) {
    if (hint === "hls" || hint === "dash") return hint;
    try {
      const path = new URL(url).pathname.toLowerCase();
      if (path.endsWith(".m3u8")) return "hls";
      if (path.endsWith(".mpd")) return "dash";
    } catch {}
    return null;
  }
  function activeSocialPlayback(
    sourceUrl,
    {
      allowPausedTikTokMetadata = false,
      allowPausedSocialMetadata = false,
      inspectWorkerMetadata = false,
      targetVideo,
      sourceType: sourceTypeHint,
      mimeType: responseMimeType,
    } = {},
  ) {
    const site = cardLinks.socialSite(location.href);
    if (!["tiktok", "instagram", "facebook"].includes(site)) return null;
    const responseSource = sourceUrl
      ? cardLinks.playbackResponseSource(sourceUrl, site, responseMimeType)
      : null;
    const videos = targetVideo
      ? [targetVideo]
      : [...document.querySelectorAll("video")];
    const playerArea = site === "tiktok"
      ? video => cardLinks.socialPlayerVisibleArea(video, location.href, { width: innerWidth, height: innerHeight })
      : visibleVideoArea;
    const playing = videos.filter(
      (video) =>
        !video.paused &&
        !video.ended &&
        video.readyState >= 2 &&
        playerArea(video) > 0,
    );
    const requestedAdaptive =
      (responseSource &&
        ["hls", "dash"].includes(responseSource.sourceType) &&
        responseSource.sourceType) ||
      (sourceUrl && adaptiveType(sourceUrl, sourceTypeHint));
    let candidates = sourceUrl
      ? playing.filter((video) => {
          const current = video.currentSrc || video.src;
          return (
            current === sourceUrl ||
            (requestedAdaptive && current.startsWith("blob:"))
          );
        })
      : playing;
    if (!candidates.length && (requestedAdaptive || responseSource))
      candidates = videos.filter(
        (video) =>
          !video.paused &&
          !video.ended &&
          video.readyState >= 2 &&
          (video.currentSrc || video.src).startsWith("blob:") &&
          playerArea(video) > 0,
      );
    if (!candidates.length && allowPausedTikTokMetadata && site === "tiktok") {
      candidates = videos.filter(
        (video) =>
          playerArea(video) > 0 &&
          (!sourceUrl || (video.currentSrc || video.src) === sourceUrl),
      );
    }
    if (!candidates.length && allowPausedSocialMetadata && site !== "tiktok") {
      const selected = cardLinks.activeSocialFeedVideo(videos, location.href, {
        width: innerWidth, height: innerHeight, allowPaused: true,
      });
      if (selected && (!sourceUrl || (selected.currentSrc || selected.src) === sourceUrl))
        candidates = [selected];
    }
    if (!candidates.length && site !== "tiktok") {
      candidates = videos.filter((video) => {
        const source = video.currentSrc || video.src;
        return (
          video.readyState >= 1 &&
          /^https:\/\//i.test(source) &&
          (!sourceUrl || sourceUrl === source) &&
          playerArea(video) > 0
        );
      });
    }
    if (candidates.length !== 1) return null;
    const video = candidates[0];
    const postUrl = cardLinks.postForMediaElement(video, location.href);
    if (!postUrl || video.mediaKeys || video.ended) return null;
    const playerSource = video.currentSrc || video.src || "";
    // A worker-owned Facebook MediaSourceHandle is an identity, not a URL.
    // Resolve only complete, independently post-bound renditions. Preserve
    // the paired audio track and use a stable per-player capture identity.
    if (site === "facebook" && !playerSource &&
        typeof cardLinks.socialPlayerSourceIdentity(video, location.href) === "object" &&
        cardLinks.socialPlayerSourceIdentity(video, location.href)) {
      const cached = hydratedPlaybackByPost.get(postUrl);
      const sources = [
        ...(cached?.expiresAt > Date.now() ? cached.sources : []),
        ...(inspectWorkerMetadata ? cardLinks.metaEmbeddedPlaybackSources(postUrl, document) : []),
        ...(inspectWorkerMetadata ? cardLinks.metaPlaybackSources(postUrl, location.href, document) : []),
      ];
      const choice = cardLinks.browserPlaybackChoices(postUrl, null, sources)[0];
      if (!choice) return null;
      const key = `${postUrl}\n${choice.streamUrl}\n${choice.audioStreamUrl || ""}`;
      const previous = playbackSessionByVideo.get(video);
      const session = previous?.key === key ? previous : {key, captureId: crypto.randomUUID()};
      playbackSessionByVideo.set(video, session);
      return {...choice, captureId:session.captureId};
    }
    const previous = playbackSessionByVideo.get(video);
    let streamUrl = playerSource;
    let sourceType = null;
    const associatedResponse =
      responseSource &&
      playerSource.startsWith("blob:") &&
      playing.length === 1 &&
      candidates.length === 1
        ? responseSource
        : null;
    if (
      associatedResponse &&
      site === "tiktok" &&
      cardLinks.matchesTikTokPlayback(
        associatedResponse.streamUrl,
        cardLinks.postForMediaElement(video, location.href),
        document,
      ) !== true
    )
      return null;
    if (associatedResponse) {
      streamUrl = associatedResponse.streamUrl;
      sourceType = associatedResponse.sourceType;
    } else if (
      requestedAdaptive &&
      (playerSource === sourceUrl || playerSource.startsWith("blob:"))
    ) {
      streamUrl = sourceUrl;
      sourceType = requestedAdaptive;
    } else if (
      playerSource.startsWith("blob:") &&
      previous?.postUrl === postUrl &&
      previous.playerSource === playerSource &&
      previous.sourceType &&
      Date.now() - previous.time < 3 * 60 * 1000
    ) {
      streamUrl = previous.streamUrl;
      sourceType = previous.sourceType;
    } else {
      sourceType = adaptiveType(streamUrl);
    }
    const metadataSource =
      site === "tiktok" &&
      (streamUrl.startsWith("blob:") || allowPausedTikTokMetadata)
        ? cardLinks.tiktokPlaybackSource(postUrl, document)
        : site !== "tiktok" && streamUrl.startsWith("blob:")
          ? cardLinks.metaPlaybackSources(postUrl, location.href, document)[0]
          : null;
    if (metadataSource) {
      streamUrl = metadataSource.streamUrl;
      sourceType = "progressive";
    }
    if (site === "tiktok" && !playing.includes(video) && !metadataSource)
      return null;
    if (
      site === "tiktok" &&
      sourceType === "progressive" &&
      cardLinks.matchesTikTokPlayback(streamUrl, postUrl, document) === false
    )
      return null;
    const key = `${postUrl}\n${streamUrl}`;
    let session = playbackSessionByVideo.get(video);
    if (session?.key !== key) session = { key, captureId: crypto.randomUUID() };
    Object.assign(session, {
      postUrl,
      streamUrl,
      sourceType,
      playerSource,
      time: Date.now(),
    });
    playbackSessionByVideo.set(video, session);
    return {
      captureBinding: "social-playback-v1",
      captureId: session.captureId,
      postUrl,
      streamUrl,
      sourceType,
      mimeType: metadataSource
        ? "video/mp4"
        : associatedResponse
          ? associatedResponse.mimeType
          : sourceType === "hls"
            ? "application/vnd.apple.mpegurl"
            : sourceType === "dash"
              ? "application/dash+xml"
              : "",
      width: metadataSource?.width || Number(video.videoWidth) || null,
      height: metadataSource?.height || Number(video.videoHeight) || null,
      duration:
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : null,
      title: document.title,
      thumbnailUrl: video.poster || video.getAttribute("poster") || undefined,
      active: true,
    };
  }
  globalThis.DownboundResolveSocialPlayback = (video) => {
    const site = cardLinks.socialSite(location.href);
    if (
      !extensionEnabled ||
      !(video instanceof HTMLVideoElement) ||
      !video.isConnected ||
      !["tiktok", "instagram", "facebook"].includes(site)
    )
      return null;
    return cardLinks.validatePlaybackSelection(
      activeSocialPlayback(video.currentSrc || video.src, {
        allowPausedTikTokMetadata: site === "tiktok",
        allowPausedSocialMetadata: true,
        inspectWorkerMetadata: true,
        targetVideo: video,
      }),
      location.href,
    );
  };
  // Keep the previous name for extension components from an older package.
  globalThis.DownboundResolveTikTokPlayback =
    globalThis.DownboundResolveSocialPlayback;
  function reportPlayback(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    if (!extensionEnabled) return;
    const facebook = cardLinks.socialSite(location.href) === "facebook";
    if (facebook) {
      const now = Date.now();
      if (now - (playbackReportAttempts.get(video) || 0) < 1000) return;
      playbackReportAttempts.set(video, now);
    }
    if (facebook && cardLinks.activeSocialFeedVideo(document.querySelectorAll("video"), location.href,
        {width:innerWidth,height:innerHeight,allowPaused:true}) !== video) return;
    const playback = activeSocialPlayback(video.currentSrc || video.src, {
      allowPausedTikTokMetadata: true,
      allowPausedSocialMetadata: facebook,
      targetVideo: isTikTok || facebook ? video : undefined,
    });
    if (!playback) return;
    const previous = playbackReports.get(playback.captureId) || 0;
    if (Date.now() - previous < 1000) return;
    playbackReports.delete(playback.captureId);
    const reportedAt = Date.now();
    playbackReports.set(playback.captureId, reportedAt);
    while (playbackReports.size > 100)
      playbackReports.delete(playbackReports.keys().next().value);
    Promise.resolve()
      .then(() => api.runtime.sendMessage({ type: "downbound:playback-captured", playback }))
      .then((result) => {
        if (
          !result?.success &&
          playbackReports.get(playback.captureId) === reportedAt
        )
          playbackReports.set(playback.captureId, 0);
      })
      .catch((error) => {
        if (/extension context invalidated/i.test(error?.message || "")) extensionEnabled = false;
        if (playbackReports.get(playback.captureId) === reportedAt)
          playbackReports.set(playback.captureId, 0);
      });
  }
  function activeTikTokPlayback() {
    const video = cardLinks.activeSocialFeedVideo(
      document.querySelectorAll("video"),
      location.href,
      { width: innerWidth, height: innerHeight, allowPaused: true },
    );
    const playback = video
      ? activeSocialPlayback(video.currentSrc || video.src, { allowPausedTikTokMetadata: true, targetVideo: video })
      : null;
    return playback && cardLinks.socialSite(location.href) === "tiktok"
      ? { ...playback, captureBinding: "social-playback-v1" }
      : null;
  }
  function element(root) {
    if (!(root instanceof Element)) return;
    if (root.matches("video,audio")) {
      if (
        root.matches("video") &&
        ["tiktok", "instagram", "facebook"].includes(
          cardLinks.socialSite(location.href),
        )
      ) {
        const playback = activeSocialPlayback(root.currentSrc || root.src);
        if (playback) send({ url: playback.postUrl, kind: "media" });
        reportPlayback(root);
        return;
      }
      const url = root.currentSrc || root.src;
      if (url && !url.startsWith("blob:")) send({ url, kind: "file" });
      else send({ url: location.href, kind: "media" });
    }
    if (root.matches("source") && root.parentElement?.matches("video,audio")) {
      // Some TikTok players expose low-quality transient CDN sources. Prefer
      // the post permalink, which allows Media Studio to inspect all formats.
      if (isTikTok && root.parentElement.matches("video")) return;
      send({
        url: root.src,
        mimeType: root.type,
        kind: /mpegurl|dash/.test(root.type) ? "media" : "file",
      });
    }
  }
  let lastWebsiteFrameRegistration=0;
  function registerWebsiteFrame(){if(!extensionEnabled||!/^https?:$/.test(location.protocol)||Date.now()-lastWebsiteFrameRegistration<15000)return;lastWebsiteFrameRegistration=Date.now();Promise.resolve().then(()=>api.runtime.sendMessage({type:"website-frame-ready"})).catch(error=>{if(/extension context invalidated/i.test(error?.message||""))extensionEnabled=false})}
  window.addEventListener?.("pageshow",registerWebsiteFrame);document.addEventListener("visibilitychange",()=>{if(!document.hidden)registerWebsiteFrame()});
  function scan(root = document) {
    if (!extensionEnabled) return;
    registerWebsiteFrame();
    element(root);
    rememberPosts(root);
    if (root.querySelectorAll)
      for (const node of root.querySelectorAll("video,audio,source"))
        element(node);
  }
  // The extension popup may ask the page for another scan if the initial
  // media report was dropped. Do not service messages from other extensions.
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id) return;
    if (message?.type === "downbound:scan-resources") {
      const engine=globalThis.DownboundAttributionEngine;
      if(!extensionEnabled||!engine){respond({page:location.href,items:[],sessions:[],disabled:true});return;}
      const page=location.href;
      globalThis.DownboundMediaAttribution.readMseEvidence(window).then(records=>{if(page!==location.href||!extensionEnabled){respond({page:location.href,items:[],sessions:[],disabled:true});return;}const snapshot=engine.scan(document,page);respond(globalThis.DownboundMediaAttribution.associateMse(snapshot,records,document,page,engine))}).catch(()=>respond(engine.scan(document,location.href)));
      return true;
    }
    if (message?.type === "downbound:collect-images") {
      respond(extensionEnabled && window === window.top
        ? {page:location.href,...globalThis.DownboundImageCollection.collectImages(document),nextPage:globalThis.DownboundImageCollection.nextGalleryPage(document)}
        : {page:location.href,items:[],disabled:true});
      return;
    }
    if (message?.type === "downbound:card-context") {
      const target =
        contextTarget?.page === location.href &&
        Date.now() - contextTarget.time < 60000
          ? contextTarget.node
          : null;
      let post = null;
      try {
        if (target) post = cardLinks.postForCard(target, location.href);
      } catch {}
      respond({ post });
      return;
    }
    if (message?.type === "downbound:resolve-card-playback" ||
        message?.type === "downbound:resolve-open-post-playback") {
      const page = location.href;
      const post = cardLinks.postLink(message.post, page);
      const site = cardLinks.socialSite(page);
      if (
        !extensionEnabled ||
        !post ||
        !["instagram", "facebook"].includes(site)
      ) {
        respond({ playback: null });
        return;
      }
      const openPost = message.type === "downbound:resolve-open-post-playback";
      if (openPost && (window !== window.top || cardLinks.postLink(page,page)!==post)) {
        respond({playback:null});
        return;
      }
      const node =
        contextTarget?.page === page && Date.now() - contextTarget.time < 60000
          ? contextTarget.node
          : null;
      // Require one visible, playing element bound to this post. No feed-wide guessing.
      const snapshot = openPost ? cardLinks.activePostSnapshot(
        document.querySelectorAll("video"), page, post, visibleVideoArea
      ) : null;
      if(openPost && !snapshot){respond({playback:null});return;}
      const video = openPost ? snapshot.video : node?.closest?.("video");
      const local = video
        ? globalThis.DownboundResolveSocialPlayback(video)
        : null;
      const resolve = async () => {
        const choices = (sources) =>
          cardLinks.browserPlaybackChoices(
            post,
            local?.postUrl === post ? local : null,
            sources,
          );
        const sources = [
          ...(globalThis.DownboundHydratedSocialPlaybackSources?.(post) || []),
          ...cardLinks.metaEmbeddedPlaybackSources(post, document),
          ...cardLinks.metaPlaybackSources(post, page, document),
        ];
        let playback = choices(sources)[0];
        if (!playback) {
          const fetched = await cardLinks.fetchPostPlaybackSources(post, page);
          playback = choices([
            ...fetched,
            ...(globalThis.DownboundHydratedSocialPlaybackSources?.(post) || []),
          ])[0];
        }
        const unchanged = location.href === page && (!openPost ||
          cardLinks.matchesActivePostSnapshot(
            snapshot, document.querySelectorAll("video"), page, post, visibleVideoArea
          ));
        return { playback: unchanged ? playback || null : null };
      };
      resolve().then(respond, () => respond({ playback: null }));
      return true;
    }
    if (message?.type === "downbound:resolve-facebook-request-source") {
      const page = location.href;
      if (
        window !== window.top ||
        !extensionEnabled ||
        cardLinks.socialSite(page) !== "facebook" ||
        typeof message.sourceUrl !== "string" ||
        message.sourceUrl.length > 8192
      ) {
        respond({ playback: null });
        return;
      }
      const posts = new Set();
      const routePost = cardLinks.postLink(page, page);
      if (routePost) posts.add(routePost);
      else {
        for (const video of document.querySelectorAll("video")) {
          if (video.paused || video.ended || video.readyState < 1) continue;
          const post = cardLinks.postForMediaElement(video, page);
          if (post) posts.add(post);
          if (posts.size >= 24) break;
        }
      }
      for (const post of posts) {
        if (
          ![200, 206].includes(Number(message.statusCode)) ||
          !/^(?:video|audio)\/mp4(?:;|$)/i.test(message.contentType || "")
        )
          continue;
        if (
          !cardLinks.facebookPostMediaSource(post, message.sourceUrl) &&
          !cardLinks.facebookPostMediaSource(post, message.sourceUrl, true)
        )
          continue;
        const oldTracks = facebookTracksByPost.get(post);
        const tracks =
          oldTracks?.expiresAt > Date.now() ? oldTracks.urls : new Set();
        tracks.add(message.sourceUrl);
        while (tracks.size > 48) tracks.delete(tracks.values().next().value);
        facebookTracksByPost.set(post, {
          urls: tracks,
          expiresAt: Date.now() + 120000,
        });
        while (facebookTracksByPost.size > 40)
          facebookTracksByPost.delete(facebookTracksByPost.keys().next().value);
        const paired = cardLinks.facebookPairedPlaybackSources(post, [
          ...tracks,
        ]);
        const playback = paired[0];
        if (!playback) {
          respond({ playback: null });
          return;
        }
        const previous = hydratedPlaybackByPost.get(post);
        const previousSources =
          previous?.expiresAt > Date.now() ? previous.sources : [];
        const sources = cardLinks
          .browserPlaybackChoices(post, null, [...paired, ...previousSources])
          .slice(0, 48);
        if (sources.length)
          hydratedPlaybackByPost.set(post, {
            sources,
            expiresAt: Date.now() + 2 * 60 * 1000,
          });
        respond({ playback });
        return;
      }
      respond({ playback: null });
      return;
    }
    if (
      message?.type === "downbound:card-dribbble" &&
      social === "dribbble" &&
      cardLinks.postLink(message.url, location.href) === message.url
    ) {
      const target =
        contextTarget?.page === location.href &&
        Date.now() - contextTarget.time < 60000
          ? contextTarget.node
          : null;
      respond({ accepted: true });
      void downloadDribbbleCard(message.url, target, message.mediaUrl).catch(
        (error) => showCardVideos([], message.url, error.message),
      );
      return;
    }
    if (message?.type === "downbound:card-error") {
      showCardVideos(
        [],
        null,
        message.unavailable
          ? "Downbound couldn’t find a complete stream for this video. Open the individual reel and try its quality menu."
          : "Downbound couldn’t identify the video on this card.",
      );
      respond({ accepted: true });
      return;
    }
    if (message?.type === "downbound:reddit-manifest") {
      respond({url:extensionEnabled && window === window.top
        ? globalThis.DownboundSiteDownloads.redditPostManifest(document,location.href)
        : null});
      return;
    }
    if (message?.type === "downbound:vimeo-options") {
      respond({items: extensionEnabled && window === window.top
        ? globalThis.DownboundSiteDownloads.visibleVimeoOptions(document,location.href)
        : []});
      return;
    }
    if (message?.type === "downbound:active-post") {
      const site = cardLinks.socialSite(location.href);
      respond({ url: ["tiktok","instagram","facebook"].includes(site) ? activeTikTokPost() : null });
      return;
    }
    if (message?.type === "downbound:active-playback") {
      const playback = activeSocialPlayback(message.sourceUrl, {
        allowPausedTikTokMetadata:
          cardLinks.socialSite(location.href) === "tiktok",
        allowPausedSocialMetadata: true,
        sourceType: message.sourceType,
        mimeType: message.mimeType,
      });
      respond({
        playback,
        postUrl: playback?.postUrl || null,
      });
      return;
    }
    if (message?.type !== "downbound:scan-media") return;
    scan();
    respond({ items: [...observedMedia.values()] });
  });
  const pending = new Set();
  let timer;
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        // Only newly inserted subtrees are scanned, never the whole document on
        // every mutation. Coalesce framework bursts into one inexpensive pass.
        if (pending.size < 100) pending.add(node);
      }
    if (!pending.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const node of pending) scan(node);
      pending.clear();
    }, 300);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  for (const type of ["play", "playing", "pause", "loadedmetadata", "timeupdate"])
    document.addEventListener(
      type,
      (event) => {
        scan(event.target);
        reportPlayback(event.target);
      },
      true,
    );
  scan();
})();
