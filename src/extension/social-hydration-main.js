// Observe only same-platform GraphQL and reel-feed JSON. The isolated content
// script validates every resulting media URL and keeps the short-lived cache.
(() => {
  const links = globalThis.DownboundSocialLinks;
  const site = links?.socialSite(location.href);
  if (!links || !["facebook", "instagram", "tiktok"].includes(site)) return;

  const messageType = "downbound:social-playback-sources";
  const maximumBodyBytes = 8_000_000;
  const jsonContentType =
    /^(?:application\/(?:[\w.-]+\+)?json|application\/x-javascript|text\/javascript)(?:\s*;|$)/i;
  const recentResponses = [];
  const replayMessage = "downbound:resolve-social-playback";
  let tiktokRecords = [];
  let tiktokRecordsAt = 0;
  const graphPath = site === "tiktok"
    ? /^\/api\/(?:recommend|post|favorite|related)\/item_list\/?$/i
    : /\/(?:graphql(?:\/query)?|api\/graphql|api\/v1\/(?:feed\/reels_media|clips\/(?:media|user|reels_media)))(?:\/|$)/i;

  function isPlatformHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    const domain = site === "tiktok" ? "tiktok.com" : site === "facebook" ? "facebook.com" : "instagram.com";
    return host === domain || host.endsWith("." + domain);
  }

  function requestUrl(input) {
    try {
      const raw =
        typeof input === "string" || input instanceof URL
          ? String(input)
          : input?.url;
      return new URL(raw, location.href);
    } catch {
      return null;
    }
  }

  function shouldObserve(input) {
    const url = requestUrl(input);
    return Boolean(
      url &&
      url.origin === location.origin &&
      isPlatformHost(url.hostname) &&
      graphPath.test(url.pathname),
    );
  }

  function visibleArea(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected) return 0;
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
  }

  function activePost() {
    const route = links.postLink(location.href, location.href);
    if (route) return route;
    const videos = [...document.querySelectorAll("video")].filter(
      (video) =>
        !video.paused &&
        !video.ended &&
        video.readyState >= 2 &&
        visibleArea(video) > 0,
    );
    if (videos.length !== 1) return null;
    return links.postForMediaElement(videos[0], location.href);
  }

  function publishSources(post, sources) {
    const canonical = links.postLink(post, location.href);
    if (!canonical || !Array.isArray(sources) || !sources.length) return;
    window.postMessage(
      { type: messageType, postUrl: canonical, sources },
      location.origin,
    );
  }

  function publish(data) {
    if (typeof data !== "string" || data.length > maximumBodyBytes) return;
    if (site === "tiktok") {
      const records=links.tiktokFeedRecordsFromData(data);
      if(!records.length)return;
      const previous=Date.now()-tiktokRecordsAt<120000?tiktokRecords:[];
      tiktokRecords=[...new Map([...previous,...records].map(record=>[record.post,record])).values()].slice(-40);
      tiktokRecordsAt=Date.now();
      window.postMessage({type:"downbound:tiktok-feed-records",records:tiktokRecords},location.origin);
      return;
    }
    const now = Date.now();
    recentResponses.push({ data, expiresAt: now + 120000 });
    let total = recentResponses.reduce(
      (size, entry) => size + entry.data.length,
      0,
    );
    while (recentResponses.length > 4 || total > maximumBodyBytes) {
      total -= recentResponses.shift().data.length;
    }
    const post = activePost();
    if (!post) return;
    const sources = links.metaEmbeddedPlaybackSourcesFromData(post, data);
    publishSources(post, sources);
  }

  // Reel feeds preload several posts in one response. Resolve the selected
  // post again after navigation instead of discarding its earlier evidence.
  window.addEventListener("message", (event) => {
    if(site==="tiktok") {
      if(event.source===window&&event.origin===location.origin&&event.data?.type==="downbound:request-tiktok-feed-records"&&Date.now()-tiktokRecordsAt<120000)
        window.postMessage({type:"downbound:tiktok-feed-records",records:tiktokRecords},location.origin);
      return;
    }
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      event.data?.type !== replayMessage ||
      typeof event.data.postUrl !== "string" ||
      event.data.postUrl.length > 8192
    )
      return;
    const post = links.postLink(event.data.postUrl, location.href);
    if (!post || post !== event.data.postUrl || links.socialSite(post) !== site)
      return;
    const now = Date.now();
    for (let index = recentResponses.length - 1; index >= 0; index--) {
      const entry = recentResponses[index];
      if (entry.expiresAt <= now) {
        recentResponses.splice(index, 1);
        continue;
      }
      publishSources(
        post,
        links.metaEmbeddedPlaybackSourcesFromData(post, entry.data),
      );
    }
  });

  function facebookMediaRequest(input) {
    if (site !== "facebook") return null;
    const url = requestUrl(input);
    if (!url || !/\.mp4$/i.test(url.pathname)) return null;

    const posts = new Set();
    const route = links.postLink(location.href, location.href);
    if (route) posts.add(route);
    for (const video of document.querySelectorAll("video")) {
      if (
        video.paused ||
        video.ended ||
        video.readyState < 1 ||
        visibleArea(video) <= 0
      )
        continue;
      const post = links.postForMediaElement(video, location.href);
      if (post) posts.add(post);
      if (posts.size >= 12) break;
    }

    for (const post of posts) {
      const source = links.facebookPostMediaSource(post, url.href);
      if (source) {
        return { post, source };
      }
    }
    return null;
  }

  function publishFacebookResponse(candidate, status, contentType) {
    if (
      !candidate?.source ||
      status !== 200 ||
      (contentType && !/^video\/mp4(?:\s*;|$)/i.test(contentType))
    )
      return;
    // `candidate.source` was validated against the exact post before the
    // request. Keep that signed representation URL: a CDN redirect may strip
    // the metadata query that established ownership from Response.url.
    publishSources(candidate.post, [candidate.source]);
  }

  async function readResponse(response) {
    if (
      !response?.ok ||
      !response.url ||
      (site === "tiktok" && !shouldObserve(response.url)) ||
      new URL(response.url).origin !== location.origin ||
      !jsonContentType.test(response.headers.get("content-type") || "")
    )
      return;
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > maximumBodyBytes) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    const chunks = [];
    let size = 0;
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBodyBytes) {
        await reader.cancel();
        return;
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    publish(chunks.join(""));
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (...args) {
      const result = Reflect.apply(originalFetch, this, args);
      const facebookCandidate = facebookMediaRequest(args[0]);
      if (facebookCandidate)
        Promise.resolve(result).then(
          (response) =>
            publishFacebookResponse(
              facebookCandidate,
              response.status,
              response.headers?.get("content-type") || "",
            ),
          () => {},
        );
      if (shouldObserve(args[0]))
        Promise.resolve(result).then(
          (response) => {
            void readResponse(response).catch(() => {});
          },
          () => {},
        );
      return result;
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const observedRequests = new WeakMap();
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    observedRequests.set(this, {
      json: shouldObserve(url),
      facebookMedia: facebookMediaRequest(url),
    });
    return Reflect.apply(originalOpen, this, [method, url, ...args]);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const request = observedRequests.get(this);
    if (request?.json || request?.facebookMedia) {
      this.addEventListener(
        "load",
        () => {
          try {
            const contentType = this.getResponseHeader("content-type") || "";
            if (request.facebookMedia)
              publishFacebookResponse(
                request.facebookMedia,
                this.status,
                contentType,
              );
            if (!request.json || (site==="tiktok" && !shouldObserve(this.responseURL))) return;
            if (
              this.status < 200 ||
              this.status >= 300 ||
              !jsonContentType.test(contentType)
            )
              return;
            const data =
              typeof this.responseText === "string"
                ? this.responseText
                : JSON.stringify(this.response);
            if (data && data.length <= maximumBodyBytes) publish(data);
          } catch {
            // Ignore opaque, binary, and inaccessible response bodies.
          }
        },
        { once: true },
      );
    }
    return Reflect.apply(originalSend, this, args);
  };
})();
