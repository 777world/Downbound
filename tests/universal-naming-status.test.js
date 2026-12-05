"use strict";
// F2: live/adaptive filenames never collapse to a bare extension.
// F3: unverified manifests carry a short, fixed reason and stay unavailable.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { Readable } = require("node:stream");
const { UniversalMediaProvider, unavailableReason } = require("../src/main/media/UniversalMediaProvider");
const { MediaDetector } = require("../src/main/media/MediaDetector");

const HLS = "application/vnd.apple.mpegurl";
const LIVE = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:2,\ns5.ts\n#EXTINF:2,\ns6.ts\n";
const VOD = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\ns0.ts\n#EXT-X-ENDLIST\n";
const reply = (body, url, mime = "text/html", status = 200) => {
  const response = Readable.from([Buffer.from(body)]);
  response.statusCode = status;
  response.headers = { "content-type": mime, "content-length": String(Buffer.byteLength(body)) };
  return { response, url };
};
function setup(t, routes) {
  const binPath = fs.mkdtempSync(path.join(os.tmpdir(), "dbname-bin-"));
  t.after(() => fs.rmSync(binPath, { recursive: true, force: true }));
  fs.writeFileSync(path.join(binPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"), "");
  const provider = new UniversalMediaProvider({ binPath, requestImpl: async (url) => {
    const r = routes[url];
    if (r instanceof Error) throw r;
    if (!r) return reply("", url, "text/plain", 404);
    return Array.isArray(r) ? reply(r[0], url, r[1], r[2]) : reply(r, url);
  } });
  const detector = new MediaDetector({ wrapper: {}, universalProvider: provider, logger: { warn() {}, info() {} } });
  detector.provider = provider;
  return detector;
}
// Formats sent to the renderer omit `transfer`; read names from the provider.
const names = async (detector, url) => (await detector.provider.getFormats(url)).result.formats.map((f) => f.transfer.filename);

test("F2: a live manifest at '/.m3u8' gets a host-based name, never a bare extension", async (t) => {
  const url = "https://live.example.org/k8s/live/stable/live.isml/.m3u8";
  const detector = setup(t, { [url]: [LIVE, HLS] });
  const result = await detector.getFormats(url);
  const format = result.formats[0];
  assert.equal(format.liveRecording, true);
  const { playback } = detector.selection({ analysisId: result.analysisId, formatId: format.formatId, liveRecordingSeconds: 60 });
  assert.equal(playback.filename, "live.example.org - live.mp4");
  assert.ok(!/^\.?mp4$/i.test(playback.filename));
});

test("F2: the page title is preferred and sanitized; query strings are never used", async (t) => {
  const page = "https://news.example.org/watch";
  const m = "https://cdn.example.org/a/.m3u8?token=SECRET";
  const detector = setup(t, {
    [page]: `<title>Evening: News / Live?</title><video src="${m}"></video>`,
    [m]: [LIVE, HLS],
  });
  const [name] = await names(detector, page);
  assert.equal(name, "Evening_ News _ Live_.mp4");
  assert.ok(!name.includes("SECRET"));
});

test("F2: ordinary MP4, HLS and DASH names are unchanged", async (t) => {
  const page = "https://site.example.org/v";
  const detector = setup(t, {
    [page]: `<video src="https://cdn.example.org/clip.mp4"></video><video src="https://cdn.example.org/show/master.m3u8"></video><video src="https://cdn.example.org/d/manifest.mpd"></video>`,
    "https://cdn.example.org/show/master.m3u8": [VOD, HLS],
  });
  assert.deepEqual((await names(detector, page)).sort(), ["clip.mp4", "manifest.mp4", "master.mp4"]);
});

test("F3: probe failures are classified into short fixed reasons", () => {
  const e = (props, message = "x") => Object.assign(new Error(message), props);
  const table = [
    [e({ code: "ENOTFOUND" }, "getaddrinfo ENOTFOUND secret-host.example"), "DNS lookup failed"],
    [e({ code: "EAI_AGAIN" }), "DNS lookup failed"],
    [e({}, "Connection setup timed out. Check your connection or retry."), "connection timed out"],
    [e({}, "The server did not respond for 30 seconds."), "connection timed out"],
    [e({ code: "ECONNREFUSED" }), "connection failed"],
    [e({ code: "ECONNRESET" }), "connection failed"],
    [e({ statusCode: 403 }), "access refused"],
    [e({ statusCode: 401 }), "access refused"],
    [e({ statusCode: 404 }), "not found"],
    [e({ statusCode: 503 }), "server error"],
    [e({}, "The server redirected outside the allowed download hosts."), "blocked by network policy"],
    [e({}, "The provider host did not resolve exclusively to public addresses."), "blocked by network policy"],
    [e({}, "The source did not return a valid HLS playlist."), "invalid source"],
    [null, "invalid source"],
  ];
  for (const [error, reason] of table) assert.equal(unavailableReason(error), reason, error?.message);
});

test("F3: each unavailable server shows its reason, stays unavailable and leaks nothing", async (t) => {
  const page = "https://anime.example.org/ep-1";
  const dead = "https://gone.example.net/live/a.m3u8?token=SECRET1";
  const refused = "https://cdn-b.example.net/b.m3u8?sig=SECRET2";
  const bogus = "https://cdn-c.example.net/c.m3u8";
  const ok = "https://cdn-d.example.net/d.m3u8";
  const detector = setup(t, {
    [page]: `<video src="${dead}"></video><video src="${refused}"></video><video src="${bogus}"></video><video src="${ok}"></video>`,
    [dead]: Object.assign(new Error("getaddrinfo ENOTFOUND gone.example.net"), { code: "ENOTFOUND" }),
    [refused]: ["denied", "text/plain", 403],
    [bogus]: ["<html>not a playlist</html>", "text/html"],
    [ok]: [VOD, HLS],
  });
  const result = await detector.getFormats(page);
  const raw = (await detector.provider.getFormats(page)).result.formats;
  const byUrl = (u) => result.formats.find((f) => f.formatId === raw.find((r) => r.transfer.url === u).formatId);
  const expect = [[dead, "DNS lookup failed"], [refused, "access refused"], [bogus, "invalid source"]];
  for (const [u, reason] of expect) {
    const f = byUrl(u);
    assert.equal(f.available, false);
    assert.equal(f.requiresDirectAnalysis, true);
    assert.equal(f.unavailableReason, reason);
    assert.equal(f.quality, `HLS - analyze manifest directly (${reason})`);
    assert.throws(() => detector.selection({ analysisId: result.analysisId, formatId: f.formatId }), (err) =>
      err.message.includes(reason) && !/SECRET|token|sig=|gone\.example|ENOTFOUND/.test(err.message));
  }
  const good = byUrl(ok);
  assert.equal(good.available, true);
  assert.equal(good.unavailableReason, undefined);
  const visible = JSON.stringify(result.formats.map(({ transfer, ...rest }) => rest));
  assert.ok(!/SECRET|ENOTFOUND|getaddrinfo/.test(visible));
});
