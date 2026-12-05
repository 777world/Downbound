"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { UniversalMediaProvider, parseMarkup } = require("../src/main/media/UniversalMediaProvider");
const { extractPlayerConfig, parseLiteral, unpack, ADAPTERS } = require("../src/main/media/player-config");
const { MediaDetector } = require("../src/main/media/MediaDetector");
const { request } = require("../src/main/engine/http");
const { rankManifestCandidates } = require("../src/extension/media-attribution");

const PAGE = "https://anime.example.org/watch/show/episode-1";
const VOD = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n#EXTINF:4,\nseg1.ts\n#EXT-X-ENDLIST\n";
function reply(body, url, mime = "text/html") {
  const response = Readable.from([Buffer.from(body)]);
  response.statusCode = 200;
  response.headers = { "content-type": mime, "content-length": String(Buffer.byteLength(body)) };
  return { response, url };
}
// A fixture "web": url -> body | {redirect} | {mime, body}.
function site(routes) {
  const calls = [];
  const provider = new UniversalMediaProvider({
    requestImpl: async (url, options) => {
      calls.push({ url, options });
      let route = routes[url];
      if (route === undefined) throw Object.assign(new Error("HTTP 404"), { statusCode: 404 });
      let final = url;
      if (route.redirect) { final = route.redirect; route = routes[final]; }
      if (typeof route === "string") return reply(route, final);
      return reply(route.body, final, route.mime);
    },
  });
  return { provider, calls };
}
// Minimal p,a,c,k,e,d packer used only to build fixtures.
function pack(source) {
  const words = [...new Set(source.match(/\b\w+\b/g))];
  const radix = 36, encode = (n) => n.toString(36);
  const payload = source.replace(/\b\w+\b/g, (w) => encode(words.indexOf(w))).replace(/'/g, "\\'");
  return `eval(function(p,a,c,k,e,d){return p}('${payload}',${radix},${words.length},'${words.join("|")}'.split('|'),0,{}))`;
}

test("adapters declare identity, contract version, strategy and media types", () => {
  for (const adapter of ADAPTERS) {
    assert.match(adapter.id, /^[a-z][a-z-]+$/);
    assert.equal(adapter.contractVersion, 1);
    assert.match(adapter.version, /^\d+\.\d+\.\d+$/);
    assert.equal(adapter.strategy, "script-literal");
    assert.ok(adapter.mediaTypes.length);
  }
});

test("literal parsing never evaluates code and drops non-literal values", () => {
  const value = parseLiteral(`{file: makeUrl(), "label": '720p', n: 2, list: [a.b, "x", {y: function(){ return 1 }}], __proto__: {polluted: true}, t: \`ok\`}`, 0);
  assert.deepEqual({ ...value }, { label: "720p", n: 2, list: ["x", {}], t: "ok" });
  assert.equal({}.polluted, undefined);
  assert.equal(parseLiteral("`${process.exit()}`", 0), undefined);
  assert.equal(parseLiteral("alert(1)", 0), undefined);
});

test("static JW Player setup: sources, labels and HLS/DASH/progressive types", () => {
  const html = `<title>Episode 1</title><div id="player"></div><script>
    var p = jwplayer("player");
    p.setup({ playlist: [{ image: "https://img.example.org/poster.jpg", sources: [
      { file: "https://cdn.example.net/ep1/master.m3u8", label: "Auto", type: "hls" },
      { file: "https://cdn.example.net/ep1/720.mp4", label: "720p", type: "video/mp4" },
      { file: "https://cdn.example.net/ep1/manifest.mpd" } ],
      tracks: [{ file: "https://cdn.example.net/ep1/en.vtt", kind: "captions" }] }], autostart: false });
  </script>`;
  const r = parseMarkup(html, PAGE);
  assert.deepEqual(r.items.map((i) => [i.url, i.stream || i.ext]), [
    ["https://cdn.example.net/ep1/master.m3u8", "hls"],
    ["https://cdn.example.net/ep1/720.mp4", "mp4"],
    ["https://cdn.example.net/ep1/manifest.mpd", "dash"],
  ]);
  assert.match(r.items[1].label, /Player configuration · 720p/);
  assert.ok(r.adapters.includes("jwplayer-setup"));
});

test("JavaScript-generated (packed) configuration and generated iframes are read as data", () => {
  const packed = pack(`var player=jwplayer('vplayer');player.setup({sources:[{file:'https://media.example.net/hls/abc/index.m3u8'}],width:'100%'})`);
  const config = extractPlayerConfig(packed);
  assert.ok(config.adapters.includes("packed-script"));
  assert.deepEqual(config.sources.map((s) => s.url), ["https://media.example.net/hls/abc/index.m3u8"]);
  assert.equal(unpack("not packed"), null);
  const r = parseMarkup(`<script>${packed}</script><script>
    document.getElementById("box").innerHTML = '<iframe src="https://player.example.net/embed/xyz" allowfullscreen></iframe>';
    var f = document.createElement("iframe"); f.src = "https://videos.example.com/player/42";
    f.setAttribute("src", "https://ads.example.com/banner.html");
  </script>`, PAGE);
  assert.deepEqual(r.items.map((i) => i.url), ["https://media.example.net/hls/abc/index.m3u8"]);
  // Only player-like generated iframes are followed; unrelated ones are ignored.
  assert.deepEqual(r.embeds, ["https://player.example.net/embed/xyz", "https://videos.example.com/player/42"]);
});

test("script strings that merely contain markup or invalid sources are not media", () => {
  const r = parseMarkup(`<script>
    var html = "<video src=\\"/fake.mp4\\">";
    jwplayer("p").setup({ file: buildSource(), sources: [{ file: "javascript:alert(1)" }, { file: "https://127.0.0.1/x.m3u8" }, { file: "https://example.org/page.html" }] });
  </script>`, PAGE);
  assert.deepEqual(r.items, []);
  assert.equal(r.protected, false);
});

test("multiple streaming servers are labelled separately, followed across a validated nested chain", async () => {
  const encoded = Buffer.from("https://mirror.example.com/e/77").toString("base64");
  const { provider, calls } = site({
    [PAGE]: `<title>Show - Episode 1</title>
      <ul class="server-list">
        <li class="server" data-video="https://player.example.net/embed/ep1">Vidhost</li>
        <li class="server" data-video="${encoded}" data-server-name="Mirror HD">ignored</li>
        <li class="episode" data-video="https://unrelated.example.com/embed/x">Next</li>
      </ul>
      <iframe src="https://ads.example.com/banner"></iframe>`,
    // Validated cross-domain redirect of the first player page.
    "https://player.example.net/embed/ep1": { redirect: "https://vidhost.example.io/e/ep1" },
    "https://vidhost.example.io/e/ep1": `<iframe src="https://stream.example.io/player/ep1"></iframe>`,
    "https://stream.example.io/player/ep1": `<script>jwplayer("v").setup({file:"https://cdn.example.io/ep1/index.m3u8"})</script>`,
    "https://cdn.example.io/ep1/index.m3u8": { body: VOD, mime: "application/vnd.apple.mpegurl" },
    "https://mirror.example.com/e/77": `<video><source src="https://files.example.com/ep1-720.mp4" type="video/mp4"></video>`,
  });
  const { result } = await provider.getFormats(PAGE);
  assert.deepEqual(result.formats.map((f) => f.quality).sort(), [
    "Mirror HD · Embedded player · Declared video · ep1-720.mp4",
    "Vidhost · HLS · automatic tracks",
  ]);
  assert.deepEqual(result.formats.find((f) => f.protocol === "hls").source, { server: "Vidhost", host: "cdn.example.io", chain: ["anime.example.org", "player.example.net", "stream.example.io"] });
  // Embedded pages: cross-origin redirects allowed (validated by http.js),
  // parent page as origin-only referrer, never credentials or cookies.
  const nested = calls.find((c) => c.url === "https://stream.example.io/player/ep1");
  assert.equal(nested.options.referer, "https://vidhost.example.io/e/ep1");
  assert.equal(nested.options.sameOriginOnly, false);
  // The referrer is scoped to the embed's own origin, not redirect targets.
  assert.equal(nested.options.refererScope("https://stream.example.io/other"), true);
  assert.equal(nested.options.refererScope("https://tracker.example.com/x"), false);
  assert.deepEqual(nested.options.headers, { Accept: "*/*" });
  assert.equal(calls[0].options.sameOriginOnly, true);
  for (const url of ["https://ads.example.com/banner", "https://unrelated.example.com/embed/x"])
    assert.ok(!calls.some((c) => c.url === url), url);
});

test("nested embeds stop at the fixed depth", async () => {
  const routes = { [PAGE]: `<iframe src="https://p1.example.net/embed/1"></iframe>` };
  for (let i = 1; i <= 6; i++) routes[`https://p${i}.example.net/embed/${i}`] = `<iframe src="https://p${i + 1}.example.net/embed/${i + 1}"></iframe>`;
  const { provider, calls } = site(routes);
  await assert.rejects(provider.getFormats(PAGE), (e) => e.code === "MEDIA_NOT_FOUND");
  assert.deepEqual(calls.map((c) => c.url), [PAGE, "https://p1.example.net/embed/1", "https://p2.example.net/embed/2", "https://p3.example.net/embed/3"]);
});

test("private-network and malformed player URLs are never requested", async () => {
  const { provider, calls } = site({
    [PAGE]: `<li class="server" data-video="https://127.0.0.1/embed/1">Local</li>
      <li class="server" data-video="${Buffer.from("https://192.168.1.10/embed/2").toString("base64")}">LAN</li>
      <iframe src="http://player.example.net/embed/plain-http"></iframe>
      <iframe src="https://localhost/embed/3"></iframe>
      <script>jwplayer("p").setup({file:"https://10.0.0.5/v.m3u8"})</script>`,
  });
  await assert.rejects(provider.getFormats(PAGE), (e) => e.code === "MEDIA_NOT_FOUND");
  assert.deepEqual(calls.map((c) => c.url), [PAGE]);
});

test("the HTTP layer only accepts an origin-only discovery referrer for public page analysis", async () => {
  await assert.rejects(request("https://media.example.org/x", { referer: PAGE }), /only permitted for public page analysis/);
  await assert.rejects(request("https://media.example.org/x", { networkPolicy: "universal-public", referer: "https://127.0.0.1/page" }));
  await assert.rejects(request("https://media.example.org/x", { networkPolicy: "universal-public", headers: { Referer: PAGE } }), /unsupported request header/);
});

test("a DRM-configured player is rejected and does not fall back", async () => {
  const html = `<script>jwplayer("p").setup({ file: "https://cdn.example.net/protected.mpd", drm: { widevine: { url: "https://license.example.net/wv" } } })</script>`;
  assert.equal(parseMarkup(html, PAGE).protected, true);
  assert.deepEqual(parseMarkup(html, PAGE).items, []);
  const { provider } = site({ [PAGE]: html });
  const detector = new MediaDetector({ wrapper: {}, universalProvider: provider, logger: { warn() {}, info() {} } });
  await assert.rejects(detector.getFormats(PAGE), (e) => e.code === "MEDIA_DRM_PROTECTED" && /DRM-protected/.test(e.message));
});

test("an embedded player that fails or is missing does not hide other servers", async () => {
  const { provider } = site({
    [PAGE]: `<a class="server" data-embed="https://down.example.net/embed/1" title="Broken">1</a>
      <a class="server" data-embed="https://ok.example.net/embed/2" title="Working">2</a>`,
    "https://ok.example.net/embed/2": `<script>var sources = [{"file":"https://cdn.example.net/ep.mp4","label":"1080p"}];</script>`,
  });
  const { result } = await provider.getFormats(PAGE);
  assert.deepEqual(result.formats.map((f) => f.quality), ["Working · Embedded player · Player configuration · 1080p · ep.mp4"]);
});

test("browser evidence: unrelated manifests are dropped by segment relationship, ambiguity stays ineligible", () => {
  const seg = ["https://cdn.example.net/v/abc/720/seg-1.m4s", "https://cdn.example.net/v/abc/720/seg-2.m4s"];
  const ads = Array.from({ length: 5 }, (_, i) => ({ url: `https://ads${i}.example.com/ad/master.m3u8`, type: "hls" }));
  const content = [{ url: "https://cdn.example.net/v/abc/master.m3u8", type: "hls" }, { url: "https://cdn.example.net/v/abc/720/index.m3u8", type: "hls" }];
  assert.deepEqual(rankManifestCandidates([...ads, ...content], seg), content);
  // Nothing related: unchanged (and therefore still rejected by the > 4 rule).
  assert.equal(rankManifestCandidates(ads, seg).length, 5);
  // Small sets are untouched; exact matching remains the desktop's job.
  assert.deepEqual(rankManifestCandidates(content, seg), content);
});
