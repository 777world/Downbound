"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const { temporary, fixtureServer, waitFor, checksum } = require("./helpers");
const { createServices } = require("../src/main/services");
const { LiveStreamDownloader } = require("../src/main/engine/LiveStreamDownloader");
const binPath = path.resolve("bin");
const exe = (name) => path.join(binPath, name + (process.platform === "win32" ? ".exe" : ""));
const hashFile = async (file) => {
  const h = createHash("sha256");
  for await (const chunk of fsSync.createReadStream(file, { highWaterMark: 1024 * 1024 })) h.update(chunk);
  return h.digest("hex");
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function manifestFor(start, count) {
  return ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:1", "#EXT-X-MEDIA-SEQUENCE:" + start,
    ...Array.from({ length: count }, (_, i) => "#EXTINF:1.0,\ns" + (start + i) + ".ts"), ""].join("\n");
}
async function createLiveFixture(t, root, count = 12) {
  const dir = path.join(root, "live-source");
  await fs.mkdir(dir, { recursive: true });
  execFileSync(exe("ffmpeg"), [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=10",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", String(count), "-c:v", "libx264", "-g", "10", "-sc_threshold", "0",
    "-c:a", "aac", "-f", "hls", "-hls_time", "1", "-hls_list_size", "0",
    "-hls_flags", "independent_segments", "-hls_segment_filename",
    path.join(dir, "s%d.ts"), path.join(dir, "source.m3u8"),
  ], { windowsHide: true, timeout: 60000 });
  const segments = [];
  for (let i = 0; i < count; i++) segments.push(await fs.readFile(path.join(dir, "s" + i + ".ts")));
  const nextSequence = new Map();
  const state = { requests: 0, active: 0, maxActive: 0 };
  const server = http.createServer((req, res) => {
    state.requests++;
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    const manifestMatch = pathname.match(/^\/live-(\d+)\/index\.m3u8$/);
    if (manifestMatch) {
      const id = manifestMatch[1];
      const start = nextSequence.get(id) || 0;
      if (start >= count) { res.writeHead(404).end(); return; }
      nextSequence.set(id, start + 1);
      const body = Buffer.from(manifestFor(start, Math.min(3, count - start)));
      res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl", "content-length": body.length });
      res.end(body);
      return;
    }
    const match = pathname.match(/^\/live-(\d+)\/s(\d+)\.ts$/);
    const body = match ? segments[Number(match[2])] : null;
    if (!body) { res.writeHead(404).end(); return; }
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    res.once("close", () => { state.active--; });
    res.writeHead(200, { "content-type": "video/mp2t", "content-length": body.length });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const request = async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://live.example.org");
    assert.equal(options.networkPolicy, "universal-public");
    assert.equal(options.sameOriginOnly, true);
    await sleep(10);
    return new Promise((resolve, reject) => {
      const req = http.get("http://127.0.0.1:" + port + parsed.pathname,
        { signal: options.signal, headers: options.headers },
        (response) => resolve({ response, url }));
      req.on("error", reject);
    });
  };
  return { request, state };
}
function verifyPlayable(file, minimumSeconds) {
  const info = JSON.parse(execFileSync(exe("ffprobe"),
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", file],
    { windowsHide: true, timeout: 30000 }));
  assert.deepEqual(info.streams.map((stream) => stream.codec_type).sort(), ["audio", "video"]);
  const duration = Number(info.format.duration);
  assert.ok(Number.isFinite(duration) && duration >= minimumSeconds, "Unexpected duration: " + duration);
  execFileSync(exe("ffmpeg"), ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"],
    { windowsHide: true, timeout: 30000 });
  return duration;
}
test("mixed HTTP, torrent and live-HLS workloads overlap through Downbound engines without data corruption",
  { timeout: 180000 }, async (t) => {
    const root = await temporary(t, "downbound-mixed-stress-");
    const output = path.join(root, "downloads");
    const torrentOutput = path.join(root, "torrents");
    await fs.mkdir(output, { recursive: true });
    await fs.mkdir(torrentOutput, { recursive: true });
    // Gate the fixture responses, not the production engines: otherwise the
    // short local HLS run can finish before torrent metadata is ready.
    let releaseHttp, releaseLive;
    const httpGate = new Promise(resolve => { releaseHttp = resolve; });
    const liveGate = new Promise(resolve => { releaseLive = resolve; });
    let liveSegmentResponses = 0;
    const httpFixture = await fixtureServer(t, {
      size: 16 * 1024 * 1024, delay: 40,
      extra: async (req, _res, url) => {
        if (url.pathname === "/file.bin" && req.method === "GET" && req.headers.range !== "bytes=0-0")
          await httpGate;
        return false;
      },
    });
    const liveFixture = await createLiveFixture(t, root, 12);
    const gatedLiveRequest = async (url, options) => {
      const response = await liveFixture.request(url, options);
      if (/\.ts$/.test(new URL(url).pathname)) {
        liveSegmentResponses++;
        await liveGate;
      }
      return response;
    };
    const { default: WebTorrent } = await import("webtorrent");
    const seeder = new WebTorrent({
      dht: false, tracker: false, lsd: false, utp: false,
      natUpnp: false, natPmp: false, uploadLimit: 2 * 1024 * 1024,
    });
    let services;
    const liveEngines = [];
    const baseline = process.memoryUsage();
    let peakRss = baseline.rss, peakExternal = baseline.external, peakArrayBuffers = baseline.arrayBuffers;
    const sampler = setInterval(() => {
      const m = process.memoryUsage();
      peakRss = Math.max(peakRss, m.rss);
      peakExternal = Math.max(peakExternal, m.external);
      peakArrayBuffers = Math.max(peakArrayBuffers, m.arrayBuffers);
    }, 25);
    try {
      services = await createServices({
        userDataPath: path.join(root, "profile"),
        downloadPath: output,
        binPath,
        extensionPath: path.resolve("dist-extension"),
        port: 0,
      });
      await services.settings.set("maxConcurrentDownloads", 8);
      services.downloadQueues.updateSettings("default", { maxConcurrentDownloads: 8 });
      const httpJobs = await Promise.all(Array.from({ length: 3 }, async (_, index) => ({
        id: await services.manager.addDownload({
          url: httpFixture.url + "/file.bin?mixed-http=" + index,
          filename: "mixed-http-" + index + ".bin",
          savePath: output,
          startImmediately: true,
        }),
        hash: checksum(httpFixture.state.data),
        bytes: httpFixture.state.data.length,
      })));
      const torrentJobs = [];
      for (let index = 0; index < 3; index++) {
        const bytes = randomBytes(8 * 1024 * 1024);
        const source = path.join(root, "seed-" + index + ".bin");
        await fs.writeFile(source, bytes);
        const torrent = await new Promise((resolve, reject) => {
          const onError = (error) => reject(error);
          seeder.once("error", onError);
          seeder.seed(source, { announce: [], private: true }, (value) => {
            seeder.off("error", onError);
            resolve(value);
          });
        });
        const metadata = path.join(root, "seed-" + index + ".torrent");
        await fs.writeFile(metadata, torrent.torrentFile);
        torrentJobs.push({
          id: await services.manager.addTorrent({ torrent: metadata, savePath: torrentOutput, startImmediately: true }),
          hash: checksum(bytes),
          bytes: bytes.length,
        });
      }
      await waitFor(
        () => [...httpJobs, ...torrentJobs].every((job) => services.manager.running.has(job.id)),
        45000, "all HTTP and torrent worker jobs to start",
      );
      const liveDir = path.join(root, "live-recordings");
      await fs.mkdir(liveDir, { recursive: true });
      for (let index = 0; index < 2; index++) {
        const engine = new LiveStreamDownloader({
          id: "mixed-live-" + index,
          url: "https://live.example.org/live-" + index + "/index.m3u8",
          playbackSite: "universal",
          playbackSourceType: "hls",
          liveRecordingSeconds: 8,
          requirePlaybackAudio: true,
          headers: {},
          savePath: liveDir,
          filename: "mixed-live-" + index + ".mp4",
          tempPath: path.join(root, "live-work-" + index),
          binPath,
        }, { request: gatedLiveRequest, pollDelay: async () => {} });
        engine.on("error", (_id, error) => { engine.testError = error; });
        liveEngines.push(engine);
      }
      const startedAt = performance.now();
      const liveTasks = liveEngines.map((engine) => engine.start());
      const peerPort = seeder.address()?.port || seeder.torrentPort;
      assert.ok(peerPort > 0, "Private local torrent seeder has a TCP port");
      for (const job of torrentJobs) {
        const transfer = services.manager.running.get(job.id);
        assert.ok(transfer);
        await waitFor(async () => {
          try { return (await transfer.addPeer("127.0.0.1:" + peerPort)) === true; }
          catch (error) {
            if (/before the `infoHash` event/.test(error.message)) return false;
            throw error;
          }
        }, 15000, "torrent metadata before peer injection");
      }
      await waitFor(() => liveSegmentResponses > 0, 15000, "a real live segment response");
      releaseHttp();
      let mixedOverlapObserved = false;
      const overlap = async () => {
        const active = (job) => ["connecting", "downloading", "processing", "seeding"].includes(
          services.manager.requireItem(job.id).status,
        );
        const httpActive = httpJobs.some(active) && httpFixture.state.active > 0;
        const torrentActive = torrentJobs.some(active);
        const liveActive = liveEngines.some((engine) =>
          ["connecting", "downloading", "processing"].includes(engine.status));
        if (httpActive && torrentActive && liveActive) mixedOverlapObserved = true;
        return mixedOverlapObserved;
      };
      await waitFor(overlap, 15000, "HTTP, torrent and live recording to overlap");
      releaseLive();
      await Promise.all(liveTasks);
      await waitFor(
        () => [...httpJobs, ...torrentJobs].every((job) =>
          ["completed", "failed", "cancelled"].includes(services.manager.requireItem(job.id).status)),
        120000, "all HTTP and torrent transfers to settle",
      );
      for (const job of httpJobs) {
        const item = services.manager.requireItem(job.id);
        assert.equal(item.status, "completed", item.error);
        assert.equal((await fs.stat(item.filePath)).size, job.bytes);
        assert.equal(await hashFile(item.filePath), job.hash);
      }
      for (const job of torrentJobs) {
        const item = services.manager.requireItem(job.id);
        assert.equal(item.status, "completed", item.error);
        assert.equal((await fs.stat(item.filePath)).size, job.bytes);
        assert.equal(await hashFile(item.filePath), job.hash);
      }
      const liveResults = [];
      for (const engine of liveEngines) {
        assert.equal(engine.status, "completed", engine.testError?.message);
        const file = path.join(liveDir, engine.filename);
        const duration = verifyPlayable(file, 7.5);
        liveResults.push({
          file: path.basename(file),
          bytes: (await fs.stat(file)).size,
          sha256: await hashFile(file),
          durationSeconds: duration,
        });
      }
      const elapsedMs = Math.round(performance.now() - startedAt);
      const memory = process.memoryUsage();
      t.diagnostic(JSON.stringify({
        overlap: mixedOverlapObserved,
        httpTransfers: httpJobs.length,
        torrentTransfers: torrentJobs.length,
        liveRecordings: liveEngines.length,
        httpBytes: httpJobs.reduce((sum, job) => sum + job.bytes, 0),
        torrentBytes: torrentJobs.reduce((sum, job) => sum + job.bytes, 0),
        liveResults,
        httpMaxActiveRequests: httpFixture.state.maxActive,
        liveMaxActiveRequests: liveFixture.state.maxActive,
        elapsedMs,
        memory: {
          baselineRssBytes: baseline.rss,
          peakRssBytes: peakRss,
          endRssBytes: memory.rss,
          peakExternalBytes: peakExternal,
          peakArrayBuffersBytes: peakArrayBuffers,
        },
      }));
    } finally {
      releaseHttp();
      releaseLive();
      clearInterval(sampler);
      await Promise.allSettled(liveEngines.map((engine) => engine.cancel?.()));
      await services?.close();
      if (!seeder.destroyed) await new Promise((resolve) => seeder.destroy(resolve));
    }
  });
