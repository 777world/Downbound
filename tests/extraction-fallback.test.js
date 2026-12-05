"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { MediaDetector } = require("../src/main/media/MediaDetector");
const { UniversalMediaProvider } = require("../src/main/media/UniversalMediaProvider");
const { publicMediaSite, extractorMediaSite, publicExtractorArgs } = require("../src/extension/site-downloads");

const PORNHUB = "https://www.pornhub.com/view_video.php?viewkey=ph0123456789abc";
const quiet = { warn() {}, info() {} };
const format = { formatId: "720p", height: 720, group: "video", hasVideo: true, hasAudio: true, ext: "mp4", quality: "720p" };
function page(body, url) {
  const response = Readable.from([Buffer.from(body)]);
  response.statusCode = 200;
  response.headers = { "content-type": "text/html", "content-length": String(Buffer.byteLength(body)) };
  return { response, url };
}
function setup({ getFormats, html = "<title>Empty</title>" } = {}) {
  const calls = { ytdlp: [], universal: [] };
  const universal = new UniversalMediaProvider({ requestImpl: async (url) => { calls.universal.push(url); return page(html, url); } });
  const wrapper = {
    async getFormats(url, request) { calls.ytdlp.push(url); return getFormats(url, request); },
    async availability() { return { ytdlp: true, ffmpeg: true }; },
  };
  return { calls, detector: new MediaDetector({ wrapper, universalProvider: universal, logger: quiet }) };
}
const ids = (detector, url) => detector.providers.candidatesDetailed(url).candidates.map((p) => p.id);

test("eligible extractor sites use an explicit host and media-route policy", () => {
  assert.equal(extractorMediaSite(PORNHUB), "pornhub");
  assert.equal(extractorMediaSite("https://pornhub.com/embed/ph0123456789abc"), "pornhub");
  assert.deepEqual(publicExtractorArgs(PORNHUB), ["--use-extractors", "PornHub"]);
  // Not added to publicMediaSite: the extension's Website scan stays available.
  assert.equal(publicMediaSite(PORNHUB), null);
  assert.equal(extractorMediaSite("https://www.bilibili.com/video/BV1xx411c7mD"), "bilibili");
  assert.equal(extractorMediaSite("https://www.xvideos.com/video.abc123/title"), "xvideos");
  for (const url of [
    "http://www.pornhub.com/view_video.php?viewkey=ph0123456789abc",
    "https://www.pornhub.com.attacker.example/view_video.php?viewkey=ph0123456789abc",
    "https://www.pornhub.com/users/someone",
    "https://www.pornhub.com/view_video.php?viewkey=../../x",
    "https://user:pw@www.pornhub.com/view_video.php?viewkey=ph0123456789abc",
    "https://www.pornhub.com:8443/view_video.php?viewkey=ph0123456789abc",
    "https://unknown-video-site.example.org/watch/1",
  ]) {
    assert.equal(extractorMediaSite(url), null, url);
    assert.deepEqual(publicExtractorArgs(url), [], url);
  }
  // Existing dedicated platforms keep their arguments.
  assert.deepEqual(publicExtractorArgs("https://www.dailymotion.com/video/x8abc12"), ["--use-extractors", "dailymotion"]);
});

test("routing: Pornhub tries yt-dlp then the generic analyzer; existing platforms are unchanged", () => {
  const { detector } = setup({ getFormats: () => ({}) });
  assert.deepEqual(ids(detector, PORNHUB), ["public-media", "universal-public"]);
  assert.deepEqual(ids(detector, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"), ["youtube"]);
  assert.deepEqual(ids(detector, "https://www.dailymotion.com/video/x8abc12"), ["public-media"]);
  assert.deepEqual(ids(detector, "https://vimeo.com/123456"), ["public-media"]);
  assert.deepEqual(ids(detector, "https://media.example.org/page"), ["universal-public"]);
  assert.deepEqual(ids(detector, "https://www.tiktok.com/@user/video/7300000000000000000"), ["tiktok"]);
  assert.deepEqual(ids(detector, "https://127.0.0.1/video.mp4"), []);
  assert.equal(detector.providers.resolveDetailed(PORNHUB).provider.id, "public-media");
});

test("a Pornhub URL reaches yt-dlp and returns its real formats without generic fetching", async () => {
  const { detector, calls } = setup({ getFormats: () => ({ title: "Fixture", extractor: "PornHub", formats: [format] }) });
  const result = await detector.getFormats(PORNHUB);
  assert.deepEqual(result.formats.map((f) => f.formatId), ["720p"]);
  assert.deepEqual(calls.ytdlp, [PORNHUB]);
  assert.deepEqual(calls.universal, []);
  const selection = detector.selection({ analysisId: result.analysisId, formatId: "720p" });
  assert.equal(selection.url, PORNHUB);
  assert.equal(detector.analysis(result.analysisId).providerId, "public-media");
});

test("an extractor failure falls back once to the generic analyzer", async () => {
  const { detector, calls } = setup({
    getFormats: () => { throw new Error("ERROR: [PornHub] ph0123456789abc: Unable to extract flashvars"); },
    html: '<title>Clip</title><video src="https://cdn.example.org/clip.mp4"></video>',
  });
  const result = await detector.getFormats(PORNHUB);
  assert.equal(result.extractor, "Universal Website Grabber");
  assert.equal(result.formats.length, 1);
  assert.equal(calls.ytdlp.length, 1);
  assert.equal(calls.universal.length, 1);
  assert.equal(detector.analysis(result.analysisId).providerId, "universal-public");
  const selection = detector.selection({ analysisId: result.analysisId, formatId: result.formats[0].formatId });
  assert.equal(selection.directTransfer.url, "https://cdn.example.org/clip.mp4");
});

test("when every method fails, the user receives every reason, not only 'no media'", async () => {
  const { detector } = setup({ getFormats: () => { throw new Error("ERROR: Unsupported URL: " + PORNHUB); } });
  await assert.rejects(detector.getFormats(PORNHUB), (error) => {
    assert.match(error.message, /media extractor could not read this page/);
    assert.match(error.message, /No explicit downloadable media was found/);
    assert.equal(error.code, "PROVIDER_EXTRACTION_FAILED");
    assert.deepEqual(error.attempts, [
      { providerId: "public-media", code: "PROVIDER_EXTRACTION_FAILED" },
      { providerId: "universal-public", code: "MEDIA_NOT_FOUND" },
    ]);
    return true;
  });
});

for (const [name, message, code] of [
  ["access-restricted", "ERROR: [PornHub] x: HTTP Error 403: Forbidden", "PROVIDER_ACCESS_REQUIRED"],
  ["age-gated", "ERROR: This video is age-restricted; sign in to confirm your age", "PROVIDER_ACCESS_REQUIRED"],
  ["removed", "ERROR: [PornHub] x: Video unavailable", "PROVIDER_MEDIA_UNAVAILABLE"],
  ["DRM-protected", "ERROR: This video is DRM protected", "PROVIDER_DRM_PROTECTED"],
]) {
  test(`${name} media stops without an extra generic attempt`, async () => {
    const { detector, calls } = setup({ getFormats: () => { throw new Error(message); } });
    await assert.rejects(detector.getFormats(PORNHUB), (error) => error.code === code);
    assert.deepEqual(calls.universal, []);
  });
}

test("an unexpected extractor identity or empty format list does not fall back", async () => {
  for (const output of [{ extractor: "Generic", formats: [format] }, { extractor: "PornHub", formats: [] }]) {
    const { detector, calls } = setup({ getFormats: () => output });
    await assert.rejects(detector.getFormats(PORNHUB));
    assert.deepEqual(calls.universal, []);
  }
});

test("existing platform failures never fall back to the generic analyzer", async () => {
  const { detector, calls } = setup({ getFormats: () => { throw new Error("ERROR: Unsupported URL"); } });
  await assert.rejects(detector.getFormats("https://www.dailymotion.com/video/x8abc12"), /Unsupported URL/);
  assert.deepEqual(calls.universal, []);
});

test("cancelling analysis stops the fallback chain", async () => {
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const { detector, calls } = setup({
    getFormats: (_url, request) => new Promise((_resolve, reject) => {
      started();
      request.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  const pending = detector.getFormats(PORNHUB, { requestId: "req-1" });
  await ready;
  assert.equal(detector.cancelAnalysis("req-1"), true);
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.deepEqual(calls.universal, []);
});

test("a missing yt-dlp lets the generic analyzer try, with private-network URLs still rejected", async () => {
  const { detector, calls } = setup({
    getFormats: () => { throw new Error("yt-dlp is missing. Install it from Settings → Media / Tools."); },
    html: '<video src="https://127.0.0.1/secret.mp4"></video><video src="https://cdn.example.org/ok.mp4"></video>',
  });
  const result = await detector.getFormats(PORNHUB);
  assert.equal(calls.universal.length, 1);
  assert.deepEqual(result.formats.length, 1);
  const selection = detector.selection({ analysisId: result.analysisId, formatId: result.formats[0].formatId });
  assert.equal(selection.directTransfer.url, "https://cdn.example.org/ok.mp4");
});
