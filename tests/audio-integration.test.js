"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const { EventEmitter } = require("node:events");
const { defaults, validateSetting } = require("../src/main/settings/schema");
const { PlaybackDownloadRouter } = require("../src/main/media/PlaybackDownloadRouter");
const { Database } = require("../src/main/database/database");
const { DownloadsRepo } = require("../src/main/database/downloads-repo");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const { TransferWorker } = require("../src/main/engine/transfer-worker");
const { AdaptivePlaybackDownloader } = require("../src/main/engine/AdaptivePlaybackDownloader");

test("media audio preference defaults on and safely migrates older saved preferences", () => {
  assert.equal(defaults(path.join(os.tmpdir(), "Downbound")).mediaPreferences.requireAudio, true);
  const legacy = validateSetting("mediaPreferences", { height: 0, container: "any", audioLanguage: "", subtitleLanguage: "" });
  assert.equal(legacy.requireAudio, true);
  const silentAllowed = validateSetting("mediaPreferences", { height: 0, container: "any", audioLanguage: "", subtitleLanguage: "", requireAudio: false });
  assert.equal(silentAllowed.requireAudio, false);
  assert.throws(() => validateSetting("mediaPreferences", { height: 0, container: "any", audioLanguage: "", subtitleLanguage: "", requireAudio: "yes" }), /valid media preferences/i);
});

test("social playback router requires audio by default but honors the explicit silent-video preference", async () => {
  const selection = { sourceType: "progressive", filename: "TikTok.mp4", postUrl: "https://www.tiktok.com/@creator/video/7234567890123456789", url: "https://v16.tiktokcdn.com/video.mp4", site: "tiktok", mimeType: "video/mp4" };
  async function enqueue(requireAudio) {
    const submitted = [];
    const router = new PlaybackDownloadRouter({ requireAudio });
    await router.enqueue(selection, { startImmediately: true }, { async addDownload(input) { submitted.push(input); return "audio-job"; } });
    return submitted[0];
  }
  assert.equal((await enqueue(() => true)).requirePlaybackAudio, true);
  assert.equal(Object.hasOwn(await enqueue(() => false), "requirePlaybackAudio"), false);
  const redditSubmitted = [];
  await new PlaybackDownloadRouter({ requireAudio: () => true }).enqueue({ ...selection, site: "reddit" }, { startImmediately: true }, { async addDownload(input) { redditSubmitted.push(input); return "reddit-job"; } });
  assert.equal(Object.hasOwn(redditSubmitted[0], "requirePlaybackAudio"), false);
});

test("DownloadManager persists the audio requirement and passes it to the transfer engine", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-audio-manager-"));
  const database = new Database(folder);
  await database.initialize();
  const downloads = new DownloadsRepo(database);
  let engineOptions;
  const manager = new DownloadManager({
    settings: { defaultDownloadPath: folder, destinationRules: {}, organizeByType: false, autoStartDownloads: false, maxConcurrentDownloads: 2, maxConnectionsPerDownload: 8, requestTimeoutSeconds: 30, speedLimit: 0, retryAttempts: 0 },
    downloadsRepo: downloads,
    engineFactory: (_item, options) => { engineOptions = options; return new EventEmitter(); },
  });
  t.after(async () => { manager.stopped = true; database.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const id = await manager.addDownload({
    url: "https://www.tiktok.com/@creator/video/7234567890123456789",
    playbackUrl: "https://v16.tiktokcdn.com/video.mp4",
    playbackRequired: true,
    requirePlaybackAudio: true,
    filename: "TikTok.mp4",
    savePath: path.join(folder, "downloads"),
    startImmediately: false,
  });
  assert.equal(manager.requireItem(id).requirePlaybackAudio, true);
  manager.createEngine(manager.requireItem(id));
  assert.equal(engineOptions.requirePlaybackAudio, true);
  await assert.rejects(manager.addDownload({ url: "https://www.tiktok.com/@creator/video/7234567890123456790", requirePlaybackAudio: true, startImmediately: false }), /resolved browser playback/i);
});

test("HTTP transfer worker forwards the audio verification flag to its child process", async () => {
  const sent = [];
  const child = new EventEmitter();
  child.connected = true; child.exitCode = null; child.signalCode = null;
  child.send = (message, callback) => { sent.push(message); callback?.(null); };
  child.disconnect = () => { child.connected = false; child.exitCode = 0; setImmediate(() => child.emit("exit", 0, null)); };
  child.kill = () => { child.connected = false; child.exitCode = 1; child.emit("exit", 1, null); };
  const worker = new TransferWorker("http", { startProcess: () => child });
  const transfer = worker.createTransfer({ id: "audio-worker-job", url: "https://v16.tiktokcdn.com/video.mp4", requirePlaybackAudio: true });
  transfer.start();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options.requirePlaybackAudio, true);
  child.emit("message", { type: "settled", id: "audio-worker-job" });
  await transfer.task;
  await worker.close();
});

async function makeFixtureServer(t) {
  const routes = {
    "/master.m3u8": Buffer.from("#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n"),
    "/segment.ts": Buffer.from("fixture-segment"),
  };
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const body = routes[pathname];
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": pathname.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "application/octet-stream", "content-length": String(body.length) });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "https://v16.tiktokcdn.com";
  const request = (raw, options = {}) => new Promise((resolve, reject) => {
    const target = new URL(raw);
    const req = http.request({ hostname: "127.0.0.1", port: server.address().port, path: target.pathname + target.search, method: "GET", headers: options.headers, signal: options.signal }, (response) => resolve({ response, url: raw }));
    req.once("error", reject); req.end();
  });
  return { origin, request };
}

test("adaptive social playback rejects silent MP4 output when audio is required and permits explicit video-only output", { timeout: 30000 }, async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-adaptive-audio-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const binPath = path.resolve(__dirname, "../bin");
  const ffmpeg = path.join(binPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  const ffprobe = path.join(binPath, process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
  if (!(await fs.access(ffmpeg).then(() => true, () => false)) || !(await fs.access(ffprobe).then(() => true, () => false))) {
    t.skip("FFmpeg/FFprobe fixture tools are missing"); return;
  }
  const silent = path.join(folder, "silent.mp4");
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=160x90:r=12:d=1", "-an", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-y", silent], { windowsHide: true, timeout: 15000 });
  const fixture = await makeFixtureServer(t);
  async function run(id, requirePlaybackAudio) {
    const engine = new AdaptivePlaybackDownloader({
      id, url: fixture.origin + "/master.m3u8", playbackSourceType: "hls", playbackSite: "tiktok",
      sourcePage: "https://www.tiktok.com/@creator/video/7234567890123456789",
      savePath: folder, tempPath: path.join(folder, "work-" + id), filename: id + ".mp4", binPath, requirePlaybackAudio,
    }, {
      request: fixture.request, isAllowedResource: () => true,
      finalize: async (_plan, output) => fs.copyFile(silent, output),
    });
    let failure;
    engine.on("error", (_downloadId, error) => { failure = error; });
    await engine.start();
    return { engine, failure };
  }
  const required = await run("required-audio", true);
  assert.equal(required.engine.status, "failed");
  assert.match(required.failure.message, /audio/i);
  assert.equal(await fs.access(path.join(folder, "required-audio.mp4")).then(() => true, () => false), false);
  const optional = await run("allow-silent", false);
  assert.equal(optional.engine.status, "completed");
  assert.equal(await fs.stat(path.join(folder, "allow-silent.mp4")).then((entry) => entry.size > 0), true);
});
