"use strict";
// F1: generic DASH on-demand profile (SegmentBase). Each representation is a
// single fragmented MP4 whose initialization and index ranges are declared in
// the MPD. The real http.js path is used; only the TLS socket is simulated.
const test = require("node:test"), assert = require("node:assert/strict");
const https = require("node:https");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const { parseDashMpd } = require("../src/main/engine/adaptive-manifest");
const { AdaptivePlaybackDownloader } = require("../src/main/engine/AdaptivePlaybackDownloader");

const MPD = "https://media.example.org/angel/dash.mpd";
const FILE = Buffer.alloc(2048, 0x11);
// The generic SegmentBase path is enabled only for the website grabber.
const GENERIC = { genericSegmentBase: true };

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

// Shaka-packager style on-demand MPD, including a text track.
const mpd = ({ video = "video_720.mp4", audio = "audio_en.mp4", init = 'range="0-799"', index = 'indexRange="800-999"', extra = "" } = {}) =>
  `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT60S"><Period id="0">
  <AdaptationSet contentType="text" lang="el"><Representation id="t" mimeType="application/mp4" codecs="wvtt"><BaseURL>text_el.mp4</BaseURL><SegmentBase indexRange="727-950"><Initialization range="0-726"/></SegmentBase></Representation></AdaptationSet>
  <AdaptationSet contentType="video" mimeType="video/mp4">${extra}<Representation id="v" bandwidth="900000" width="1280" height="720" codecs="avc1.4d401f"><BaseURL>${video}</BaseURL><SegmentBase ${index} timescale="1000">${init === null ? "" : `<Initialization ${init}/>`}</SegmentBase></Representation></AdaptationSet>
  <AdaptationSet contentType="audio" mimeType="audio/mp4"><Representation id="a" bandwidth="128000" codecs="mp4a.40.2"><BaseURL>${audio}</BaseURL><SegmentBase indexRange="700-899"><Initialization range="0-699"/></SegmentBase></Representation></AdaptationSet>
</Period></MPD>`;

function engine(t, url = MPD) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbsb-"));
  // Retries cover Windows releasing handles of a just-failed transfer.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return new AdaptivePlaybackDownloader({ url, playbackSite: "universal", playbackSourceType: "dash", headers: {}, savePath: dir, tempPath: path.join(dir, "w") });
}

test("a valid on-demand MPD becomes one complete file per track; text tracks are ignored", () => {
  const parsed = parseDashMpd(mpd(), MPD, GENERIC);
  assert.equal(parsed.video.fullFile, true);
  assert.equal(parsed.video.height, 720);
  assert.deepEqual(parsed.video.segments, [{ url: "https://media.example.org/angel/video_720.mp4", range: null, minLength: 1000 }]);
  assert.deepEqual(parsed.audio.segments, [{ url: "https://media.example.org/angel/audio_en.mp4", range: null, minLength: 900 }]);
});

test("WebM on-demand alternatives are skipped; the MP4 representations are used", () => {
  const webm = `<AdaptationSet contentType="video" mimeType="video/webm"><Representation id="w" bandwidth="9000000" width="1920" height="1080" codecs="vp9"><BaseURL>video_1080_vp9.webm</BaseURL><SegmentBase indexRange="300-400"><Initialization range="0-299"/></SegmentBase></Representation></AdaptationSet>`;
  const parsed = parseDashMpd(mpd().replace("</Period>", webm + "</Period>"), MPD, GENERIC);
  assert.equal(parsed.video.segments[0].url, "https://media.example.org/angel/video_720.mp4");
  assert.equal(parsed.videos.length, 1);
  const onlyWebm = `<MPD type="static" mediaPresentationDuration="PT5S"><Period>${webm}</Period></MPD>`;
  assert.throws(() => parseDashMpd(onlyWebm, MPD, GENERIC), /no supported audio or video/);
});

test("scope: SegmentBase stays refused outside the website grabber (browser captures, default parse)", async (t) => {
  assert.throws(() => parseDashMpd(mpd(), MPD), /unsupported segment/);
  // Default callers keep the original strict parse of every representation.
  assert.throws(() => parseDashMpd(mpd().replace(/<AdaptationSet contentType="video"[\s\S]*<\/Period>/, "</Period>"), MPD), /unsupported segment/);
  const net = network({ [MPD]: { body: mpd() }, "https://media.example.org/angel/video_720.mp4": { body: FILE }, "https://media.example.org/angel/audio_en.mp4": { body: FILE } });
  t.after(net.restore);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbsb-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const capture = new AdaptivePlaybackDownloader({ url: MPD, playbackSite: "tiktok", playbackSourceType: "dash", headers: {}, savePath: dir, tempPath: path.join(dir, "w") },
    // A browser-capture engine whose host check accepts the fixture CDN, so
    // only the manifest addressing decides the outcome.
    { isAllowedResource: (_site, u) => new URL(u).hostname === "media.example.org" });
  await assert.rejects(capture.prepareTransfer(), /unsupported segment|outside/);
  assert.ok(!net.log.some((r) => r.url.endsWith(".mp4")));
});

test("malformed ranges, missing initialization data and unsupported layouts are refused", () => {
  const cases = [
    [{ init: 'range="abc"' }, /invalid byte range/],
    [{ index: 'indexRange="999-800"' }, /unsupported byte range/],
    [{ init: 'range="10-799"' }, /invalid byte range/],
    [{ index: 'indexRange="500-999"' }, /invalid byte range/],
    [{ init: null }, /unsupported segment/],
    [{ init: "" }, /unsupported segment/],
    [{ index: "" }, /unsupported segment/],
    [{ init: 'sourceURL="other.mp4" range="0-799"' }, /unsupported segment/],
    [{ video: "video_720" }, /unsupported segment/],
    [{ video: "video_720.webm" }, /unsupported segment/],
    [{ extra: '<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>' }, /Protected/],
  ];
  for (const [options, error] of cases) assert.throws(() => parseDashMpd(mpd(options), MPD, GENERIC), error, JSON.stringify(options));
  assert.throws(() => parseDashMpd(mpd().replace("</SegmentBase></Representation></AdaptationSet>\n  <AdaptationSet contentType=\"audio\"", "<RepresentationIndex sourceURL=\"i.sidx\"/></SegmentBase></Representation></AdaptationSet>\n  <AdaptationSet contentType=\"audio\""), MPD, GENERIC), /unsupported segment/);
});

test("both complete representations are downloaded once, within the authorized origin", async (t) => {
  const net = network({
    [MPD]: { body: mpd(), headers: { "content-type": "application/dash+xml" } },
    "https://media.example.org/angel/video_720.mp4": { body: FILE },
    "https://media.example.org/angel/audio_en.mp4": { body: FILE },
  });
  t.after(net.restore);
  const e = engine(t);
  await e.prepareTransfer();
  assert.equal(e.completedSegments.size, 2);
  assert.deepEqual(net.log.map((r) => r.url).sort(), ["https://media.example.org/angel/audio_en.mp4", MPD, "https://media.example.org/angel/video_720.mp4"]);
  assert.ok(net.log.every((r) => !r.headers.Range && !r.headers.Referer && !r.headers.Cookie));
  assert.ok(!net.log.some((r) => r.url.includes("text_el")));
});

test("a response shorter than the declared init+index data is rejected", async (t) => {
  const net = network({
    [MPD]: { body: mpd() },
    "https://media.example.org/angel/video_720.mp4": { body: Buffer.alloc(500) },
    "https://media.example.org/angel/audio_en.mp4": { body: FILE },
  });
  t.after(net.restore);
  await assert.rejects(engine(t).prepareTransfer(), /shorter than its declared/);
});

test("invalid responses: HTTP errors and unexpected encodings fail the transfer", async (t) => {
  for (const bad of [{ status: 404 }, { status: 403 }, { body: FILE, headers: { "content-encoding": "gzip" } }]) {
    const net = network({ [MPD]: { body: mpd() }, "https://media.example.org/angel/video_720.mp4": bad, "https://media.example.org/angel/audio_en.mp4": { body: FILE } });
    try { await assert.rejects(engine(t).prepareTransfer(), /could not be downloaded|encoded|40[34]/i, JSON.stringify(bad)); }
    finally { net.restore(); }
  }
});

test("unsafe URLs: private, plaintext and redirected media hosts are refused", async (t) => {
  for (const video of ["https://127.0.0.1/v.mp4", "http://media.example.org/angel/v.mp4", "https://user:pw@media.example.org/v.mp4"]) {
    const net = network({ [MPD]: { body: mpd({ video }) } });
    try {
      await assert.rejects(engine(t).prepareTransfer());
      assert.deepEqual(net.log.map((r) => r.url), [MPD], video);
    } finally { net.restore(); }
  }
  const net = network({
    [MPD]: { body: mpd() },
    "https://media.example.org/angel/video_720.mp4": { status: 302, headers: { location: "https://tracker.evil-example.com/v.mp4" } },
    "https://media.example.org/angel/audio_en.mp4": { body: FILE },
    "https://tracker.evil-example.com/v.mp4": { body: FILE },
  });
  t.after(net.restore);
  await assert.rejects(engine(t).prepareTransfer(), /outside|redirect/i);
  assert.ok(!net.log.some((r) => r.url.includes("evil-example")));
});

test("a transient failure is retried; cancellation sends nothing", async (t) => {
  let failures = 1;
  const net = network({
    [MPD]: { body: mpd() },
    "https://media.example.org/angel/video_720.mp4": () => (failures-- > 0 ? { status: 503 } : { body: FILE }),
    "https://media.example.org/angel/audio_en.mp4": { body: FILE },
  });
  t.after(net.restore);
  const e = engine(t);
  await e.prepareTransfer();
  assert.equal(net.log.filter((r) => r.url.endsWith("video_720.mp4")).length, 2);
  const c = engine(t); c.controller.abort();
  const before = net.log.length;
  await assert.rejects(c.prepareTransfer());
  assert.equal(net.log.length, before);
});
