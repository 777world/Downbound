"use strict";
// Phase 4: the analysed player page travels with its own selected format and
// becomes an origin-only Referer on authorized media hosts only. The real
// http.js request path is used; only the TLS socket layer is simulated.
const test = require("node:test"), assert = require("node:assert/strict");
const https = require("node:https");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const { AdaptivePlaybackDownloader } = require("../src/main/engine/AdaptivePlaybackDownloader");
const { createSourceContext, validateSourceContext, refererFor, markAnalysedPlayback, analysedContext } = require("../src/main/media/source-context");
const { UniversalMediaProvider } = require("../src/main/media/UniversalMediaProvider");
const { MediaDetector } = require("../src/main/media/MediaDetector");
const { PlaybackDownloadRouter } = require("../src/main/media/PlaybackDownloadRouter");
const { request } = require("../src/main/engine/http");

const PAGE = "https://anime.example.org/watch/show/ep-1?token=secret#t=10";
const PLAYER = "https://player.example.net/e/abc?sig=xyz";
const REF = "https://player.example.net/";
const SEG = Buffer.alloc(188, 0x47);

// Simulated HTTPS network: url -> (headers) => {status, headers, body}.
function network(routes) {
  const log = [];
  const original = https.request;
  https.request = (target, options, callback) => {
    const url = String(target.href || target);
    const req = new EventEmitter();
    req.setTimeout = () => req; req.destroy = (e) => e && req.emit("error", e);
    req.end = () => setImmediate(() => {
      if (options.signal?.aborted) return req.emit("error", options.signal.reason);
      log.push({ url, headers: { ...options.headers } });
      const route = routes[url];
      const r = typeof route === "function" ? route(options.headers) : route || { status: 404 };
      const incoming = Readable.from(r.body === undefined ? [] : [Buffer.from(r.body)]);
      incoming.statusCode = r.status || 200;
      incoming.headers = { ...(r.headers || {}), ...(r.body !== undefined ? { "content-length": String(Buffer.byteLength(r.body)) } : {}) };
      req.emit("response", incoming); callback(incoming);
    });
    return req;
  };
  return { log, restore: () => { https.request = original; } };
}
// A route that only answers when the correct Referer is sent.
const guarded = (body, type = "application/vnd.apple.mpegurl") => (h) => h.Referer === REF ? { body, headers: { "content-type": type } } : { status: 403 };
const ctx = (mediaUrl, playerUrl = PLAYER, server = "Vidhost") => ({ ...createSourceContext({ pageUrl: PAGE, playerUrl, mediaUrl, server }) });
function engine(t, url, sourceType, sourceContext, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbctx-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new AdaptivePlaybackDownloader({ url, playbackSite: "universal", playbackSourceType: sourceType, headers: {}, savePath: dir, tempPath: path.join(dir, "w"), ...(sourceContext ? { sourceContext } : {}), ...extra });
}
const vod = (segs) => "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n" + segs.map((s) => "#EXTINF:4,\n" + s + "\n").join("") + "#EXT-X-ENDLIST\n";
const noSecrets = (log) => { for (const { headers } of log) for (const k of Object.keys(headers)) assert.ok(!/cookie|authorization|credential|token/i.test(k), k); };

test("source context keeps page and player separately, strips queries, fragments and credentials", () => {
  const c = createSourceContext({ pageUrl: PAGE, playerUrl: PLAYER, mediaUrl: "https://cdn.example.net/m.m3u8?k=1", server: "Vid\nhost" });
  assert.deepEqual({ ...c }, { pageUrl: "https://anime.example.org/watch/show/ep-1", playerUrl: "https://player.example.net/e/abc", mediaOrigin: "https://cdn.example.net", server: "Vid host" });
  assert.equal(refererFor(c), REF);
  // No player page: no invented referrer.
  const direct = createSourceContext({ pageUrl: PAGE, mediaUrl: "https://cdn.example.net/m.m3u8" });
  assert.equal(direct.playerUrl, null); assert.equal(refererFor(direct), undefined);
  assert.equal(createSourceContext({ pageUrl: "https://127.0.0.1/x", mediaUrl: "https://cdn.example.net/m.m3u8" }), null);
  assert.equal(createSourceContext({ pageUrl: PAGE, playerUrl: "https://u:p@player.example.net/", mediaUrl: "https://cdn.example.net/m" }).playerUrl, null);
  assert.throws(() => validateSourceContext({ ...c, extra: 1 }, "https://cdn.example.net/m.m3u8"));
  assert.throws(() => validateSourceContext({ ...c }, "https://other.example.com/m.m3u8"), /source context/);
  assert.throws(() => validateSourceContext({ ...c, playerUrl: "https://10.0.0.1/" }, "https://cdn.example.net/m.m3u8"));
});

test("HLS: Referer-guarded master, nested playlist, separate audio and cross-CDN segments", async (t) => {
  const master = "https://cdn.example.net/ep1/master.m3u8";
  const net = network({
    [master]: guarded('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="ja",DEFAULT=YES,URI="https://audio.examplecdn.com/ep1/audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720,AUDIO="a"\n720/index.m3u8\n'),
    "https://cdn.example.net/ep1/720/index.m3u8": guarded(vod(["https://seg.examplecdn.com/v0.ts", "https://seg.examplecdn.com/v1.ts"])),
    "https://audio.examplecdn.com/ep1/audio.m3u8": guarded(vod(["a0.ts", "a1.ts"])),
    "https://seg.examplecdn.com/v0.ts": guarded(SEG, "video/mp2t"), "https://seg.examplecdn.com/v1.ts": guarded(SEG, "video/mp2t"),
    "https://audio.examplecdn.com/ep1/a0.ts": guarded(SEG, "video/mp2t"), "https://audio.examplecdn.com/ep1/a1.ts": guarded(SEG, "video/mp2t"),
  });
  t.after(net.restore);
  const e = engine(t, master, "hls", ctx(master));
  await e.prepareTransfer();
  assert.equal(e.completedSegments.size, 4);
  assert.equal(net.log.length, 7);
  for (const r of net.log) assert.equal(r.headers.Referer, REF, r.url);
  noSecrets(net.log);
});

test("DASH: initialization and media segments on a manifest-referenced CDN receive the context", async (t) => {
  const mpd = "https://cdn.example.net/ep1/manifest.mpd";
  const body = `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT2S"><BaseURL>https://dash.examplecdn.com/ep1/</BaseURL><Period>
   <AdaptationSet contentType="video" mimeType="video/mp4"><SegmentTemplate timescale="1" duration="1" initialization="v/init.mp4" media="v/c-$Number$.m4s"/><Representation id="v" bandwidth="500000" width="640" height="360"/></AdaptationSet>
   <AdaptationSet contentType="audio" mimeType="audio/mp4"><SegmentTemplate timescale="1" duration="1" initialization="a/init.mp4" media="a/c-$Number$.m4s"/><Representation id="a" bandwidth="64000"/></AdaptationSet></Period></MPD>`;
  const routes = { [mpd]: guarded(body, "application/dash+xml") };
  for (const k of ["v", "a"]) for (const f of ["init.mp4", "c-1.m4s", "c-2.m4s"]) routes[`https://dash.examplecdn.com/ep1/${k}/${f}`] = guarded(SEG, "video/mp4");
  const net = network(routes); t.after(net.restore);
  const e = engine(t, mpd, "dash", ctx(mpd));
  await e.prepareTransfer();
  assert.equal(e.completedSegments.size, 6);
  assert.ok(net.log.some((r) => r.url.endsWith("/v/init.mp4")) && net.log.some((r) => r.url.endsWith("/a/c-2.m4s")));
  for (const r of net.log) assert.equal(r.headers.Referer, REF, r.url);
});

test("a redirect to an unrelated domain is refused and never receives the Referer", async (t) => {
  const m = "https://cdn.example.net/ep1/index.m3u8";
  const net = network({
    [m]: guarded(vod(["s0.ts"])),
    "https://cdn.example.net/ep1/s0.ts": { status: 302, headers: { location: "https://tracker.evil-example.com/s0.ts" } },
    "https://tracker.evil-example.com/s0.ts": { body: SEG },
  });
  t.after(net.restore);
  const e = engine(t, m, "hls", ctx(m));
  await assert.rejects(e.prepareTransfer(), /outside|redirect/i);
  assert.ok(!net.log.some((r) => r.url.includes("evil-example")));
});

test("http.js drops the Referer on a permitted hop outside its scope", async (t) => {
  const net = network({
    "https://cdn.example.net/a": { status: 302, headers: { location: "https://other.example.com/b" } },
    "https://other.example.com/b": { body: "ok" },
  });
  t.after(net.restore);
  const { response } = await request("https://cdn.example.net/a", { networkPolicy: "universal-public", referer: PLAYER, refererScope: (u) => new URL(u).hostname === "cdn.example.net" });
  response.resume();
  assert.equal(net.log[0].headers.Referer, REF);
  assert.equal(net.log[1].headers.Referer, undefined);
});

test("a Referer supplied through ordinary headers or a forged context is rejected", async (t) => {
  const m = "https://cdn.example.net/ep1/index.m3u8";
  assert.throws(() => engine(t, m, "hls", null, { headers: { Referer: REF } }), /unsupported request header/);
  assert.throws(() => engine(t, m, "hls", { ...ctx(m), mediaOrigin: "https://evil.example.com" }), /source context/);
  assert.throws(() => engine(t, m, "hls", { ...ctx(m), cookie: "x" }), /source context/);
  // Non-universal playback cannot carry a context at all.
  assert.throws(() => new AdaptivePlaybackDownloader({ url: "https://v.redd.it/abc/HLSPlaylist.m3u8", playbackSite: "reddit", playbackSourceType: "hls", savePath: ".", sourceContext: ctx(m) }));
  // The queue only accepts an in-process analysed context, never JSON from IPC.
  const fakeSelection = { url: m, postUrl: m, site: "universal", sourceType: "hls", headers: {}, sourceContext: ctx(m) };
  assert.equal(analysedContext(fakeSelection), undefined);
  let queued; await new PlaybackDownloadRouter().enqueue(fakeSelection, {}, { addDownload: async (d) => { queued = d; return "id"; } });
  assert.equal(queued.sourceContext, undefined);
});

test("the download queue accepts only an analysed context, persists it without secrets and forwards it", async (t) => {
  const fsp = require("node:fs/promises");
  const { Database } = require("../src/main/database/database");
  const { DownloadsRepo } = require("../src/main/database/downloads-repo");
  const { DownloadManager } = require("../src/main/engine/DownloadManager");
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), "dbctx-q-"));
  const database = new Database(folder); await database.initialize();
  const repo = new DownloadsRepo(database);
  let forwarded;
  const manager = new DownloadManager({ settings: { defaultDownloadPath: folder, autoStartDownloads: false }, downloadsRepo: repo, tempPath: path.join(folder, "work"), engineFactory: (_i, o) => { forwarded = o; return new EventEmitter(); } });
  t.after(async () => { manager.stopped = true; database.close(); await fsp.rm(folder, { recursive: true, force: true }); });
  const m = "https://cdn.example.net/ep1/index.m3u8";
  const base = { url: m, playbackUrl: m, playbackRequired: true, playbackSourceType: "hls", playbackSite: "universal", requirePlaybackAudio: true, headers: {}, filename: "ep.mp4" };
  await assert.rejects(manager.addDownload({ ...base, sourceContext: ctx(m) }), /source context/);
  await assert.rejects(manager.addDownload({ ...base, headers: { Referer: REF } }), /header/i);
  const id = await manager.addDownload({ ...base, ...markAnalysedPlayback({ sourceContext: ctx(m) }) });
  const stored = repo.get(id);
  assert.equal(stored.sourceContext.playerUrl, "https://player.example.net/e/abc");
  assert.ok(!JSON.stringify(stored).includes("secret") && !JSON.stringify(stored).includes("sig=xyz"));
  manager.createEngine(manager.requireItem(id));
  assert.equal(forwarded.sourceContext.playerUrl, "https://player.example.net/e/abc");
});

test("two simultaneous downloads keep their own source context", async (t) => {
  const A = "https://cdn-a.example.net/a/index.m3u8", B = "https://cdn-b.example.net/b/index.m3u8";
  const refB = "https://other-player.example.com/";
  const net = network({
    [A]: guarded(vod(["s.ts"])), "https://cdn-a.example.net/a/s.ts": guarded(SEG),
    [B]: (h) => h.Referer === refB ? { body: vod(["s.ts"]) } : { status: 403 },
    "https://cdn-b.example.net/b/s.ts": (h) => h.Referer === refB ? { body: SEG } : { status: 403 },
  });
  t.after(net.restore);
  const ea = engine(t, A, "hls", ctx(A)), eb = engine(t, B, "hls", ctx(B, "https://other-player.example.com/e/9", "Mirror"));
  await Promise.all([ea.prepareTransfer(), eb.prepareTransfer()]);
  for (const r of net.log) assert.equal(r.headers.Referer, r.url.includes("cdn-a") ? REF : refB, r.url);
});

test("no player page: no Referer is invented and the restriction is reported", async (t) => {
  const m = "https://cdn.example.net/ep1/index.m3u8";
  const net = network({ [m]: guarded(vod(["s.ts"])) }); t.after(net.restore);
  const e = engine(t, m, "hls", ctx(m, null));
  await assert.rejects(e.prepareTransfer(), (err) => err.statusCode === 403 || /403|manifest could not be read/i.test(err.message));
  assert.equal(net.log[0].headers.Referer, undefined);
});

test("cancellation stops requests; a failed segment is retried with the same context", async (t) => {
  const m = "https://cdn.example.net/ep1/index.m3u8";
  let failures = 1;
  const net = network({
    [m]: guarded(vod(["s.ts"])),
    "https://cdn.example.net/ep1/s.ts": (h) => (failures-- > 0 ? { status: 503 } : guarded(SEG)(h)),
  });
  t.after(net.restore);
  const e = engine(t, m, "hls", ctx(m));
  await e.prepareTransfer();
  const segs = net.log.filter((r) => r.url.endsWith("s.ts"));
  assert.equal(segs.length, 2); for (const r of segs) assert.equal(r.headers.Referer, REF);
  const c = engine(t, m, "hls", ctx(m)); c.controller.abort();
  const before = net.log.length;
  await assert.rejects(c.prepareTransfer());
  assert.equal(net.log.length, before);
});

test("discovery to queue: the selected server's context reaches the download, direct files are unchanged", async (t) => {
  const { reply } = { reply: (body, url, mime = "text/html") => { const response = Readable.from([Buffer.from(body)]); response.statusCode = 200; response.headers = { "content-type": mime, "content-length": String(Buffer.byteLength(body)) }; return { response, url }; } };
  const routes = {
    "https://anime.example.org/ep-1": `<li class="server" data-video="https://player-a.example.net/e/1">Alpha</li><li class="server" data-video="https://player-b.example.com/e/2">Beta</li><video src="https://files.example.org/trailer.mp4"></video>`,
    "https://player-a.example.net/e/1": `<script>jwplayer("p").setup({file:"https://cdn-a.example.net/a/index.m3u8"})</script>`,
    "https://player-b.example.com/e/2": `<script>jwplayer("p").setup({file:"https://cdn-b.example.net/b/index.m3u8"})</script>`,
    "https://cdn-a.example.net/a/index.m3u8": [vod(["s.ts"]), "application/vnd.apple.mpegurl"],
    "https://cdn-b.example.net/b/index.m3u8": [vod(["s.ts"]), "application/vnd.apple.mpegurl"],
  };
  const binPath = fs.mkdtempSync(path.join(os.tmpdir(), "dbctx-bin-"));
  // Registered immediately so the placeholder is removed even if the test fails.
  t.after(() => fs.rmSync(binPath, { recursive: true, force: true }));
  fs.writeFileSync(path.join(binPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"), "");
  const provider = new UniversalMediaProvider({ binPath, requestImpl: async (url) => { const r = routes[url]; if (!r) throw Object.assign(Error("404"), { statusCode: 404 }); return Array.isArray(r) ? reply(r[0], url, r[1]) : reply(r, url); } });
  const detector = new MediaDetector({ wrapper: {}, universalProvider: provider, logger: { warn() {}, info() {} } });
  const result = await detector.getFormats("https://anime.example.org/ep-1");
  const pick = (label) => result.formats.find((f) => f.quality.startsWith(label));
  const queued = [];
  const manager = { addDownload: async (d) => { queued.push(d); return "id"; } };
  for (const host of ["Alpha", "Beta"]) {
    const { playback } = detector.selection({ analysisId: result.analysisId, formatId: pick(host).formatId });
    await new PlaybackDownloadRouter().enqueue(playback, {}, manager);
  }
  assert.deepEqual(queued.map((q) => [q.sourceContext.playerUrl, q.sourceContext.server, q.sourceContext.pageUrl]), [
    ["https://player-a.example.net/e/1", "Alpha", "https://anime.example.org/ep-1"],
    ["https://player-b.example.com/e/2", "Beta", "https://anime.example.org/ep-1"],
  ]);
  assert.ok(queued.every((q) => !q.headers.Referer && Object.keys(q.headers).length === 0));
  const direct = detector.selection({ analysisId: result.analysisId, formatId: pick("Declared video").formatId });
  assert.ok(direct.directTransfer && direct.directTransfer.sourceContext === undefined);
});
