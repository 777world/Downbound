"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { AdaptivePlaybackDownloader } = require("./AdaptivePlaybackDownloader");
const { temporary } = require("../../../tests/helpers");

async function fixtureServer(t, routes, { delayMs = 0 } = {}) {
  const state = { requests: [], active: 0, peak: 0 };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const item = routes[url.pathname];
    state.requests.push({ path: url.pathname, range: request.headers.range || null });
    if (!item) {
      response.writeHead(404).end();
      return;
    }
    let body = Buffer.isBuffer(item.body) ? item.body : Buffer.from(item.body);
    let status = 200;
    const headers = { "content-type": item.type || "application/octet-stream" };
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || "");
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      body = body.subarray(start, end + 1);
      status = 206;
      headers["content-range"] = `bytes ${start}-${end}/${Buffer.byteLength(item.body)}`;
    }
    headers["content-length"] = String(body.length);
    state.active++;
    state.peak = Math.max(state.peak, state.active);
    const send = () => {
      state.active--;
      response.writeHead(status, headers);
      response.end(body);
    };
    if (delayMs) setTimeout(send, delayMs);
    else send();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const prefix = `http://127.0.0.1:${address.port}`;
  const origin = `https://v16.tiktokcdn.com`;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (url, options = {}) => new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = http.request(`${prefix}${target.pathname}${target.search}`, {
      method: "GET",
      headers: options.headers,
      signal: options.signal,
    }, (response) => resolve({ response, url }));
    request.once("error", reject);
    request.end();
  });
  return { state, origin, request };
}

function allowFixture(site, value) {
  return site === "tiktok" && new URL(value).hostname === "v16.tiktokcdn.com";
}

test("Facebook captured tracks produce a playable MP4 with sound without a manifest request", async (t) => {
  const folder = await temporary(t);
  const binPath = path.resolve(__dirname, "../../../bin");
  const tool = (name) => path.join(binPath, name + (process.platform === "win32" ? ".exe" : ""));
  if (!(await fs.access(tool("ffmpeg")).then(() => true, () => false))) {
    t.skip("FFmpeg fixture tool is missing");
    return;
  }
  const video = path.join(folder, "fixture-video.mp4");
  const audio = path.join(folder, "fixture-audio.m4a");
  execFileSync(tool("ffmpeg"), ["-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=160x96:rate=15", "-t", "1", "-c:v", "libx264", video]);
  execFileSync(tool("ffmpeg"), ["-v", "error", "-f", "lavfi", "-i",
    "sine=frequency=440", "-t", "1", "-c:a", "aac", audio]);
  const fixture = await fixtureServer(t, {
    "/video.mp4": { type: "video/mp4", body: await fs.readFile(video) },
    "/audio.m4a": { type: "audio/mp4", body: await fs.readFile(audio) },
  });
  const engine = new AdaptivePlaybackDownloader({
    id: "facebook-paired", url: "https://video.fbcdn.net/video.mp4",
    playbackAudioUrl: "https://audio.fbcdn.net/audio.m4a",
    playbackSourceType: "dash", playbackSite: "facebook",
    sourcePage: "https://www.facebook.com/watch/?v=123",
    headers: { Cookie: "fixture=test" },
    savePath: folder, filename: "facebook.mp4", binPath,
  }, {
    request: (url, options) => {
      if (new URL(url).hostname === "audio.fbcdn.net")
        assert.equal(options.headers.Cookie, undefined);
      return fixture.request(url, options);
    },
  });
  let failure;
  engine.on("error", (_id, error) => { failure = error; });
  await engine.start();
  if (failure) throw failure;
  assert.equal(engine.status, "completed");
  const probe = JSON.parse(execFileSync(tool("ffprobe"), ["-v", "error",
    "-show_entries", "stream=codec_type", "-of", "json", path.join(folder, "facebook.mp4")]));
  assert.deepEqual(probe.streams.map((stream) => stream.codec_type).sort(), ["audio", "video"]);
  assert.deepEqual(fixture.state.requests.map((request) => request.path).sort(), ["/audio.m4a", "/video.mp4"]);
});

async function adaptiveEngine(t, options, fixture, folder, { finalize } = {}) {
  const engine = new AdaptivePlaybackDownloader(
    {
      id: options.id,
      url: options.url,
      playbackSourceType: options.sourceType,
      playbackSite: "tiktok",
      sourcePage: "https://www.tiktok.com/@creator/video/7234567890123456789",
      headers: { Referer: "https://www.tiktok.com/" },
      savePath: folder,
      tempPath: path.join(folder, `work-${options.id}`),
      filename: `${options.id}.mp4`,
      connections: 4,
    },
    {
      request: fixture.request,
      isAllowedResource: allowFixture,
      finalize,
      validateOutput: async (file) => {
        const output = await fs.readFile(file);
        assert.ok(output.length > 0);
        return { hasVideo: true };
      },
    },
  );
  const events = [];
  let failure;
  engine.on("status", (_id, status) => events.push(status));
  engine.on("error", (_id, error) => { failure = error; });
  await engine.start();
  if (failure) throw failure;
  return { engine, events };
}

test("HLS VOD downloads segments through the HTTP worker, reassembles in order and publishes atomically", async (t) => {
  const folder = await temporary(t);
  const body1 = Buffer.from("segment-one");
  const body2 = Buffer.from("segment-two");
  const fixture = await fixtureServer(t, {
    "/master.m3u8": { type: "application/vnd.apple.mpegurl", body: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nvideo.m3u8\n` },
    "/video.m3u8": { type: "application/vnd.apple.mpegurl", body: `#EXTM3U\n#EXTINF:1,\nseg-1.ts\n#EXTINF:1,\nseg-2.ts\n#EXT-X-ENDLIST\n` },
    "/seg-1.ts": { body: body1 },
    "/seg-2.ts": { body: body2 },
  });
  let expected = Buffer.alloc(0);
  const result = await adaptiveEngine(t, {
    id: "hls-local-test",
    url: `${fixture.origin}/master.m3u8?sig=test`,
    sourceType: "hls",
  }, fixture, folder, {
    finalize: async (_plan, output) => {
      const playlist = await fs.readFile(path.join(folder, "work-hls-local-test", "adaptive-segments", "video.m3u8"), "utf8");
      const files = playlist.split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
      const chunks = await Promise.all(files.map((name) => fs.readFile(path.join(folder, "work-hls-local-test", "adaptive-segments", name))));
      expected = Buffer.concat(chunks);
      await fs.writeFile(output, expected);
    },
  });
  assert.equal(result.engine.status, "completed");
  assert.deepEqual(await fs.readFile(path.join(folder, "hls-local-test.mp4")), Buffer.concat([body1, body2]));
  assert.ok(result.events.includes("processing"));
  assert.equal(fixture.state.requests.filter((item) => item.path.startsWith("/seg-")).length, 2);
  assert.equal(result.engine.failure, undefined);
});

test("DASH VOD downloads initialization and timeline segments with bounded parallel requests", async (t) => {
  const folder = await temporary(t);
  const fixture = await fixtureServer(t, {
    "/manifest.mpd": { type: "application/dash+xml", body: `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT2S"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><SegmentTemplate timescale="1" duration="1" initialization="init.mp4" media="chunk-$Number$.m4s"/><Representation id="v" bandwidth="500000" width="640" height="360"/></AdaptationSet></Period></MPD>` },
    "/init.mp4": { body: "init" },
    "/chunk-1.m4s": { body: "video-1" },
    "/chunk-2.m4s": { body: "video-2" },
  }, { delayMs: 10 });
  const result = await adaptiveEngine(t, {
    id: "dash-local-test",
    url: `${fixture.origin}/manifest.mpd?sig=test`,
    sourceType: "dash",
  }, fixture, folder, {
    finalize: async (_plan, output) => {
      const track = await fs.readFile(path.join(folder, "work-dash-local-test", "adaptive-segments", "video-track.mp4"));
      await fs.writeFile(output, track);
    },
  });
  assert.equal(result.engine.status, "completed");
  assert.deepEqual(await fs.readFile(path.join(folder, "dash-local-test.mp4")), Buffer.from("initvideo-1video-2"));
  assert.ok(fixture.state.peak >= 2, `expected parallel segment requests, peak=${fixture.state.peak}`);
});

test("a redirect outside the captured social CDN is blocked before the second request", async (t) => {
  const folder = await temporary(t);
  const fixture = await fixtureServer(t, {
    "/master.m3u8": { body: "#EXTM3U\n#EXTINF:1,\nseg.ts\n#EXT-X-ENDLIST\n" },
    "/seg.ts": { body: "ok" },
  });
  const engine = new AdaptivePlaybackDownloader({
    id: "redirect-local-test",
    url: `${fixture.origin}/master.m3u8`,
    playbackSourceType: "hls",
    playbackSite: "tiktok",
    sourcePage: "https://www.tiktok.com/@creator/video/7234567890123456789",
    savePath: folder,
    tempPath: path.join(folder, "redirect-work"),
    filename: "redirect.mp4",
  }, {
    request: async (url, options) => {
      if (new URL(url).pathname === "/seg.ts") {
        assert.equal(options.allowRedirect("https://example.com/evil.ts"), false);
        throw new Error("The server redirected outside the allowed download hosts.");
      }
      return fixture.request(url, options);
    },
    isAllowedResource: allowFixture,
    validateOutput: async () => ({}),
    finalize: async () => {},
  });
  let failure;
  engine.on("error", (_id, error) => { failure = error; });
  await engine.start();
  assert.equal(engine.status, "failed");
  assert.match(failure.message, /redirected outside/);
  assert.equal(fixture.state.requests.length, 1);
});
