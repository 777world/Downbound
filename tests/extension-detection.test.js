const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  siteKey,
  offset,
  position,
} = require("../src/extension/overlay-preferences");
const {
  classifyMediaResponse,
  addDetection,
} = require("../src/extension/stream-detection");
const { getBrowser } = require("../src/main/browser-integration/catalog");

test("overlay preferences are scoped to the hostname and clamp saved positions to the viewport", () => {
  assert.equal(
    siteKey("https://video.example/watch?a=1"),
    "downbound-overlay:video.example",
  );
  assert.equal(
    siteKey("https://video.example/another"),
    "downbound-overlay:video.example",
  );
  assert.equal(siteKey("chrome://extensions"), null);
  const saved = position(
    { x: 400, y: -2 },
    { width: 900, height: 700 },
    { width: 100, height: 50 },
  );
  assert.deepEqual(saved, { x: 0.5, y: 0 });
  assert.deepEqual(
    offset(saved, { width: 700, height: 500 }, { width: 100, height: 50 }),
    { x: 300, y: 0 },
  );
});

test("social overlay always offers an in-browser quality panel and queues the chosen source directly", () => {
  const injector = fs.readFileSync(
    path.join(__dirname, "../src/extension/injector.js"),
    "utf8",
  );
  assert.match(
    injector,
    /const count = showQualities\(playback, post, site, video, isCurrentPlayer, localSources, true\)/,
  );
  assert.match(
    injector,
    /links\.browserPlaybackChoices\(post, playback, sources\)/,
  );
  assert.match(injector, /overlaySelection: true/);
  // TikTok must honor the user's per-site cookie preference for both quality
  // analysis and the selected download; other social sites retain their prior opt-out.
  assert.match(injector, /site==="tiktok"\?\{\}:\{includeSiteCookies:false\}/);
  assert.match(injector, /socialSite\(location\.href\)==="tiktok"\?\{\}:\{includeSiteCookies:false\}/);
  assert.doesNotMatch(injector, /autoDownloadSocialMedia\s*===\s*false/);
});

test("late overlay startup attaches only to one visible active player", () => {
  const injector = fs.readFileSync(
    path.join(__dirname, "../src/extension/injector.js"),
    "utf8",
  );
  assert.match(injector, /activateExistingPlayback\(\)/);
  assert.match(
    injector,
    /if \(candidates\.length === 1\) \{\s*activate\(candidates\[0\]\);\s*return;\s*\}/,
  );
  assert.match(
    injector,
    /document\.addEventListener\("scroll", refreshVisiblePlayer/,
  );
  assert.match(
    injector,
    /\(!onReddit\(\) && video\.paused\) \|\| video\.ended \|\| \(!onReddit\(\) && video\.readyState < 2\)/,
  );
});

test("Facebook and Instagram observe post-bound live feed responses before app hydration", () => {
  const manifests = ["manifest.json", "manifest-firefox.json"].map((file) =>
    JSON.parse(
      fs.readFileSync(path.join(__dirname, `../src/extension/${file}`), "utf8"),
    ),
  );
  const observers = manifests.map((manifest) =>
    manifest.content_scripts.find((entry) =>
      entry.js.includes("social-hydration-main.js"),
    ),
  );
  const observer = fs.readFileSync(
    path.join(__dirname, "../src/extension/social-hydration-main.js"),
    "utf8",
  );
  const content = fs.readFileSync(
    path.join(__dirname, "../src/extension/content.js"),
    "utf8",
  );
  const injector = fs.readFileSync(
    path.join(__dirname, "../src/extension/injector.js"),
    "utf8",
  );
  for (const mainWorld of observers) {
    assert.equal(mainWorld.world, "MAIN");
    assert.equal(mainWorld.run_at, "document_start");
    assert.equal(mainWorld.all_frames, false);
    assert.ok(
      mainWorld.matches.some((pattern) => pattern.includes("facebook.com")),
    );
    assert.ok(
      mainWorld.matches.some((pattern) => pattern.includes("instagram.com")),
    );
  }
  assert.match(observer, /metaEmbeddedPlaybackSourcesFromData\(post, data\)/);
  assert.match(observer, /facebookPostMediaSource\(post, url\.href\)/);
  assert.match(observer, /publishFacebookResponse\(/);
  assert.match(observer, /clips\\\/\(\?:media\|user\|reels_media\)/);
  assert.match(observer, /response\.clone\(\)\.body/);
  assert.match(content, /hydratedPlaybackByPost = new Map\(\)/);
  assert.match(content, /previousSources,\s*\.\.\.data\.sources/);
  assert.match(injector, /DownboundHydratedSocialPlaybackSources\?\.\(post\)/);
});

test("Facebook post-bound media capture publishes the original successful player rendition", async () => {
  const vm = require("node:vm");
  const observer = fs.readFileSync(
    path.join(__dirname, "../src/extension/social-hydration-main.js"),
    "utf8",
  );
  const links = require("../src/extension/social-links");
  const post = "https://www.facebook.com/reel/123456789/";
  const efg = Buffer.from(
    JSON.stringify({
      video_id: "123456789",
      vencode_tag: "dash_r2av1-r1gen2vp9-4_q70",
      bitrate: 1405665,
      video_height: 1280,
      video_width: 720,
    }),
  ).toString("base64url");
  const url = `https://video.xx.fbcdn.net/reel.mp4?efg=${efg}&bytestart=100&byteend=200`;
  const messages = [];
  const window = {
    fetch: async (target) => ({
      ok: true,
      status: 200,
      // The browser may report a normalized redirect URL without the post
      // metadata used to bind the original request to this reel.
      url: "https://video.xx.fbcdn.net/redirected.mp4",
      headers: { get: () => "video/mp4" },
    }),
    postMessage: (message) => messages.push(message),
    addEventListener() {},
  };
  class XHR {
    open() {}
    send() {}
    addEventListener() {}
  }
  const location = { href: post, origin: "https://www.facebook.com" };
  vm.runInNewContext(observer, {
    globalThis: { DownboundSocialLinks: links },
    window,
    location,
    document: { querySelectorAll: () => [] },
    XMLHttpRequest: XHR,
    URL,
    TextDecoder,
    Uint8Array,
    atob,
    Promise,
  });
  await window.fetch(url);
  await new Promise(setImmediate);
  const capture = messages.find(
    (message) => message.type === "downbound:social-playback-sources",
  );
  assert.ok(capture);
  assert.equal(capture.postUrl, links.postLink(post, post));
  assert.equal(capture.sources.length, 1);
  assert.equal(
    new URL(capture.sources[0].streamUrl).searchParams.has("bytestart"),
    false,
  );
  assert.equal(capture.sources[0].height, 1280);
});

test("Instagram can resolve a preloaded reel after navigation without a fresh response", async () => {
  const vm = require("node:vm");
  const links = require("../src/extension/social-links");
  const observer = fs.readFileSync(
    path.join(__dirname, "../src/extension/social-hydration-main.js"),
    "utf8",
  );
  const location = {
    href: "https://www.instagram.com/reel/First/",
    origin: "https://www.instagram.com",
  };
  const messages = [];
  let receive;
  const data = JSON.stringify({
    items: [
      {
        code: "First",
        video_versions: [
          {
            url: "https://video.cdninstagram.com/first.mp4",
            width: 720,
            height: 1280,
          },
        ],
      },
      {
        code: "Next",
        video_versions: [
          {
            url: "https://video.cdninstagram.com/next.mp4",
            width: 1080,
            height: 1920,
          },
        ],
      },
    ],
  });
  const window = {
    fetch: async () => ({
      ok: true,
      url: location.origin + "/graphql/query",
      headers: { get: () => "text/javascript; charset=utf-8" },
      clone: () => ({
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(data));
            controller.close();
          },
        }),
      }),
    }),
    postMessage: (message) => messages.push(message),
    addEventListener: (_event, callback) => {
      receive = callback;
    },
  };
  class XHR {
    open() {}
    send() {}
  }
  vm.runInNewContext(observer, {
    globalThis: { DownboundSocialLinks: links },
    window,
    location,
    document: { querySelectorAll: () => [] },
    XMLHttpRequest: XHR,
    URL,
    TextDecoder,
    Uint8Array,
    atob,
    Promise,
    Date,
  });
  await window.fetch(location.origin + "/graphql/query");
  await new Promise(setImmediate);
  assert.equal(messages[0].postUrl, location.href);
  location.href = "https://www.instagram.com/reel/Next/";
  receive({
    source: window,
    origin: location.origin,
    data: { type: "downbound:resolve-social-playback", postUrl: location.href },
  });
  const resolved = messages.at(-1);
  assert.equal(resolved.postUrl, location.href);
  assert.equal(
    resolved.sources[0].streamUrl,
    "https://video.cdninstagram.com/next.mp4",
  );
  const count = messages.length;
  receive({
    source: window,
    origin: "https://untrusted.example",
    data: { type: "downbound:resolve-social-playback", postUrl: location.href },
  });
  assert.equal(messages.length, count);
});

test("MSE social capture maps a CDN response only to one playing visible blob player", () => {
  const content = fs.readFileSync(
    path.join(__dirname, "../src/extension/content.js"),
    "utf8",
  );
  const background = fs.readFileSync(
    path.join(__dirname, "../src/extension/background.js"),
    "utf8",
  );
  assert.match(
    content,
    /playbackResponseSource\(sourceUrl, site, responseMimeType\)/,
  );
  assert.match(content, /playing\.length === 1/);
  assert.match(content, /candidates\.length === 1/);
  assert.match(
    content,
    /video\.currentSrc \|\| video\.src\)\.startsWith\("blob:"\)/,
  );
  assert.match(content, /matchesTikTokPlayback\([\s\S]*?\) !== true/);
  assert.match(background, /mimeType: String\(mimeType\)\.split\(";"\)\[0\]/);
  assert.match(
    background,
    /const facebookByteRange =\s*globalThis\.DownboundSocialLinks\.isFacebookByteRangeRequest\(details\.url\)/,
  );
  assert.match(
    background,
    /if \(!facebookByteRange\)\s*captureResponseMetadata\(details, details\.responseHeaders\)/,
  );
  assert.match(
    background,
    /void captureFacebookPlayerResponse\(details, type\)/,
  );
  assert.match(background, /if \(facebookByteRange\) return/);
  assert.match(content, /downbound:resolve-facebook-request-source/);
  assert.match(content, /facebookPairedPlaybackSources\(/);
});

test("HLS detection promotes manifests and groups matching fragment observations by frame and origin", () => {
  const manifest = "https://cdn.example/watch/master.m3u8?token=fixture";
  const first = "https://cdn.example/watch/0001.ts";
  const second = "https://cdn.example/watch/0002.ts";
  const unrelated = "https://cdn.example/watch/other.ts";
  assert.equal(
    classifyMediaResponse("https://cdn.example/code.ts", "text/typescript"),
    null,
  );
  assert.deepEqual(
    classifyMediaResponse(manifest, "application/octet-stream"),
    { kind: "media", stream: "hls" },
  );
  const fragment = (url, frameId) => ({
    url,
    frameId,
    ...classifyMediaResponse(url, "video/mp2t"),
  });
  let detections = addDetection([], fragment(first, 1), 10);
  detections = addDetection(detections, fragment(unrelated, 2), 10);
  detections = addDetection(
    detections,
    { url: manifest, frameId: 1, kind: "file" },
    10,
  );
  detections = addDetection(
    detections,
    { url: manifest, frameId: 1, ...classifyMediaResponse(manifest, "") },
    10,
  );
  detections = addDetection(detections, fragment(second, 1), 10);
  assert.equal(detections[0].kind, "media");
  assert.equal(detections[0].fragmentCount, 2);
  assert.deepEqual(
    detections.map((item) => item.url),
    [manifest, unrelated],
  );
});

test("Comet has a distinct Chromium package and can be provisioned through its own catalog entry", () => {
  const browser = getBrowser("comet");
  assert.equal(browser.family, "chromium");
  assert.equal(browser.page, "chrome://extensions");
  assert.ok(browser.win.some((file) => file.endsWith("/comet.exe")));
});

test("HLS retries are deduplicated and variant playlists take precedence over root playlists", () => {
  const root = {
    url: "https://cdn.example/master.m3u8",
    frameId: 0,
    stream: "hls",
  };
  const variant = {
    url: "https://cdn.example/720p/index.m3u8",
    frameId: 0,
    stream: "hls",
  };
  const fragment = {
    url: "https://cdn.example/720p/0001.ts",
    frameId: 0,
    stream: "hls-fragment",
  };
  const inOtherFrame = { ...fragment, frameId: 2 };
  let list = addDetection([], root, 10);
  list = addDetection(list, fragment, 10);
  assert.equal(list[0].fragmentCount, 1);
  list = addDetection(list, variant, 10);
  const original = list;
  list = addDetection(list, fragment, 10);
  assert.equal(list, original);
  list = addDetection(list, inOtherFrame, 10);
  assert.equal(
    list.find((entry) => entry.url === variant.url).fragmentCount,
    1,
  );
  assert.equal(list.find((entry) => entry.url === root.url).fragmentCount, 0);
  assert.equal(list.find((entry) => entry.url === fragment.url).frameId, 2);
});

test("content script recovers dropped initial HTML5 media reports without duplicate events", async () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const source = fs.readFileSync("src/extension/content.js", "utf8");
  const background = fs.readFileSync("src/extension/background.js", "utf8");
  const listeners = [];
  const events = [];
  class MediaNode {
    constructor(url) {
      this.src = url;
      this.currentSrc = url;
    }
    matches(selector) {
      return selector === "video,audio";
    }
    querySelectorAll() {
      return [];
    }
  }
  const video = new MediaNode("https://media.example/video.mp4");
  const document = {
    title: "Downbound fixture",
    documentElement: {},
    addEventListener() {},
    querySelectorAll() {
      return [video];
    },
  };
  const api = {
    storage: {
      local: { get: async () => ({ downboundExtensionEnabled: true }) },
      onChanged: { addListener() {} },
    },
    runtime: {
      id: "downbound@test",
      sendMessage(message) {
        events.push(message);
        return Promise.resolve({ success: true });
      },
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        },
      },
    },
  };
  const window = {};
  window.top = window;
  vm.runInNewContext(source, {
    globalThis: {
      browser: api,
      DownboundSiteDownloads: {
        providerFor() {
          return false;
        },
      },
      DownboundSocialLinks: {
        socialSite() {
          return false;
        },
      },
      DownboundDownloadPreferences: { enabledKey: "downboundExtensionEnabled" },
    },
    window,
    document,
    location: { href: "https://media.example/watch.html" },
    Element: MediaNode,
    MutationObserver: class {
      observe() {}
    },
    Node: { ELEMENT_NODE: 1 },
    URL,
    setTimeout,
    clearTimeout,
  });
  await new Promise(setImmediate); // Wait for the asynchronous, fail-closed master preference check.
  assert.equal(events.filter((e) => e.type === "media-detected").length, 1);
  let response;
  for (const listener of listeners)
    listener(
      { type: "downbound:scan-media" },
      { id: api.runtime.id },
      (result) => (response = result),
    );
  assert.equal(response.items.length, 1);
  assert.equal(response.items[0].url, "https://media.example/video.mp4");
  assert.equal(response.items[0].title, "Downbound fixture");
  assert.equal(events.length, 1, "Recovery must not send a duplicate event");
  assert.match(background, /api\.tabs\.sendMessage\(tabId/);
  assert.match(background, /downbound:scan-media/);
});

// A media blob does not identify a TikTok post: the feed's generic /en/
// URL must never be queued as though it were an individual video.
test("TikTok content, overlay and popup never submit a generic feed URL", async () => {
  const fs = require("node:fs/promises");
  const content = await fs.readFile("src/extension/content.js", "utf8");
  const overlay = await fs.readFile("src/extension/injector.js", "utf8");
  const popup = await fs.readFile("src/extension/popup.js", "utf8");
  const html = await fs.readFile("src/extension/popup.html", "utf8");
  assert.match(content, /postForMediaElement\(video, location\.href/);
  assert.match(content, /downbound:active-post/);
  assert.match(overlay, /if \(!post\)/);
  assert.match(overlay, /url:\s*playback\?\.streamUrl\s*\|\|\s*post/);
  assert.match(popup, /downbound:active-post/);
  assert.match(html, /<script src="social-links\.js"><\/script>/);
});

test("TikTok source elements do not replace a canonical post with a transient rendition URL", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync("src/extension/content.js", "utf8");
  const overlay = fs.readFileSync("src/extension/injector.js", "utf8");
  assert.match(
    source,
    /if \(isTikTok && root\.parentElement\.matches\("video"\)\) return/,
  );
  assert.match(source, /send\(\{ url: playback\.postUrl, kind: "media" \}\)/);
  assert.match(overlay, /type: "downbound:resolve-playback"/);
  assert.match(overlay, /url:\s*playback\?\.streamUrl\s*\|\|\s*post/);
});
