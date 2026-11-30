"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  fsSync = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  http = require("node:http"),
  { execFileSync } = require("node:child_process"),
  { createHash } = require("node:crypto");
const {
    LiveStreamDownloader,
  } = require("../src/main/engine/LiveStreamDownloader"),
  { parseLiveHls } = require("../src/main/engine/live-hls"),
  { parseHlsPlaylist } = require("../src/main/engine/adaptive-manifest"),
  {
    UniversalMediaProvider,
  } = require("../src/main/media/UniversalMediaProvider"),
  { MediaDetector } = require("../src/main/media/MediaDetector"),
  {
    PlaybackDownloadRouter,
  } = require("../src/main/media/PlaybackDownloadRouter");
const { Readable } = require("node:stream");
const origin = "https://live.example.org",
  url = origin + "/index.m3u8",
  root = path.resolve(__dirname, ".."),
  binPath = [path.join(root, "bin"), path.resolve(root, "../../bin")].find(
    (x) =>
      fsSync.existsSync(
        path.join(x, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"),
      ),
  );
const tool = (name) =>
  path.join(binPath, name + (process.platform === "win32" ? ".exe" : ""));
const sha = (x) => createHash("sha256").update(x).digest("hex");
const playlist = (start, end, { ended = false, extra = "", map = "" } = {}) =>
  [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:1",
    "#EXT-X-MEDIA-SEQUENCE:" + start,
    ...(extra ? [extra] : []),
    ...(map ? [map] : []),
    ...Array.from(
      { length: end - start + 1 },
      (_, i) => "#EXTINF:1.0,\ns" + (start + i) + ".ts",
    ),
    ...(ended ? ["#EXT-X-ENDLIST"] : []),
    "",
  ].join("\n");
function response(body, mime, u) {
  const response = Readable.from([Buffer.from(body)]);
  response.statusCode = 200;
  response.headers = {
    "content-type": mime,
    "content-length": String(Buffer.byteLength(body)),
  };
  return { response, url: u };
}
test("native live parser isolates rolling sequence semantics from VOD and rejects unsafe windows", () => {
  const p = parseLiveHls(playlist(100, 102), url);
  assert.equal(p.sequence, 100);
  assert.equal(p.segments[2].sequence, 102);
  assert.equal(p.ended, false);
  assert.throws(() => parseHlsPlaylist(playlist(100, 102), url), /Live HLS/);
  assert.equal(
    parseLiveHls(playlist(100, 102, { ended: true }), url).ended,
    true,
  );
  for (const bad of [
    playlist(0, 2, { extra: '#EXT-X-KEY:METHOD=AES-128,URI="key"' }),
    playlist(0, 2, { extra: "#EXT-X-GAP" }),
    playlist(0, 2, { extra: '#EXT-X-PART:DURATION=0.5,URI="p"' }),
    playlist(0, 2).replace("s0.ts", "https://other.example.org/s0.ts"),
    playlist(0, 2).replace("s0.ts", "https://127.0.0.1/a.ts"),
    playlist(0, 2).replace("#EXT-X-MEDIA-SEQUENCE:0", ""),
    playlist(0, 2).replace("#EXTINF:1.0,", "#EXTINF:0.0,"),
  ])
    assert.throws(() => parseLiveHls(bad, url));
  const master =
    '#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="key"\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360\nindex.m3u8\n';
  assert.throws(() => parseHlsPlaylist(master, url), /Encrypted/);
  assert.throws(() => parseLiveHls(master, url), /Encrypted/);
});
test("Media Studio identifies live manifests and queues only explicitly bounded native recordings", async () => {
  assert.ok(binPath, "FFmpeg must exist for live selection");
  const provider = new UniversalMediaProvider({
    binPath,
    requestImpl: async (u) =>
      response(playlist(0, 2), "application/vnd.apple.mpegurl", u),
  });
  const detector = new MediaDetector({
    wrapper: {},
    universalProvider: provider,
  });
  const result = await detector.getFormats(url);
  assert.equal(result.live, true);
  assert.equal(result.formats[0].liveRecording, true);
  assert.equal(result.formats[0].transfer, undefined);
  assert.throws(
    () =>
      detector.selection({
        analysisId: result.analysisId,
        formatId: result.formats[0].formatId,
      }),
    /duration/,
  );
  const selection = detector.selection({
    analysisId: result.analysisId,
    formatId: result.formats[0].formatId,
    liveRecordingSeconds: 60,
  });
  let job;
  await new PlaybackDownloadRouter().enqueue(
    selection.playback,
    { queueId: "fixture" },
    {
      addDownload: async (x) => {
        job = x;
        return "job";
      },
    },
  );
  assert.equal(job.liveRecordingSeconds, 60);
  assert.equal(job.requirePlaybackAudio, true);
  assert.equal(job.playbackSite, "universal");
  assert.equal(job.queueId, "fixture");
});
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-live-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.ok(binPath, "FFmpeg and FFprobe required");
  execFileSync(
    tool("ffmpeg"),
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=160x96:rate=10",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000",
      "-t",
      "14",
      "-c:v",
      "libx264",
      "-g",
      "10",
      "-sc_threshold",
      "0",
      "-c:a",
      "aac",
      "-f",
      "hls",
      "-hls_time",
      "1",
      "-hls_list_size",
      "0",
      "-hls_segment_filename",
      path.join(dir, "s%d.ts"),
      path.join(dir, "fixture.m3u8"),
    ],
    { windowsHide: true },
  );
  const data = {};
  for (let i = 0; i < 14; i++)
    data["/s" + i + ".ts"] = await fs.readFile(path.join(dir, "s" + i + ".ts"));
  let next = () => ({ body: playlist(0, 2) }),
    segmentFailures = 0;
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/index.m3u8") {
      const item = next();
      const body = Buffer.from(item.body || "retry");
      res.writeHead(item.status || 200, {
        "content-type": "application/vnd.apple.mpegurl",
        "content-length": body.length,
      });
      return res.end(body);
    }
    if (req.url === "/s3.ts" && segmentFailures-- > 0)
      return res.writeHead(503).end();
    const body = data[req.url];
    if (!body) return res.writeHead(404).end();
    res.writeHead(200, {
      "content-type": "video/mp2t",
      "content-length": body.length,
    });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const transport = (u, opts) =>
    new Promise((resolve, reject) => {
      assert.equal(new URL(u).origin, origin);
      assert.equal(opts.networkPolicy, "universal-public");
      assert.equal(opts.sameOriginOnly, true);
      const q = http.get(
        "http://127.0.0.1:" + server.address().port + new URL(u).pathname,
        { signal: opts.signal, headers: opts.headers },
        (response) => resolve({ response, url: u }),
      );
      q.on("error", reject);
    });
  function engine(id, duration = 4, dep = {}) {
    const e = new LiveStreamDownloader(
      {
        url,
        playbackSite: "universal",
        playbackSourceType: "hls",
        liveRecordingSeconds: duration,
        requirePlaybackAudio: true,
        headers: {},
        savePath: dir,
        filename: id + ".mp4",
        tempPath: path.join(dir, id + "-work"),
        id,
        binPath,
      },
      { request: transport, pollDelay: async () => {}, ...dep },
    );
    e.on("error", (_id, error) => {
      e.testError = error;
    });
    return e;
  }
  return {
    dir,
    data,
    requests,
    engine,
    setNext: (fn) => {
      next = fn;
    },
    failSegment: (n) => {
      segmentFailures = n;
    },
  };
}
function verifyOutput(file) {
  const probe = JSON.parse(
    execFileSync(
      tool("ffprobe"),
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type",
        "-of",
        "json",
        file,
      ],
      { windowsHide: true },
    ),
  );
  assert.deepEqual(probe.streams.map((s) => s.codec_type).sort(), [
    "audio",
    "video",
  ]);
  execFileSync(
    tool("ffmpeg"),
    ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"],
    { windowsHide: true },
  );
  return Number(probe.format.duration);
}
test("actual rolling HLS recording retries transient network errors, downloads ordered segments once, and publishes playable output", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.setNext(() => {
    const i = calls++;
    if (i === 1) return { status: 503 };
    const n = i > 1 ? i - 1 : i;
    return { body: playlist(n, n + 2) };
  });
  f.failSegment(1);
  const e = f.engine("record", 4);
  await e.start();
  if (e.testError) throw e.testError;
  assert.equal(e.status, "completed");
  assert.deepEqual(
    f.requests.filter((x) => /\.ts$/.test(x)),
    ["/s2.ts", "/s3.ts", "/s3.ts", "/s4.ts", "/s5.ts"],
  );
  const duration = verifyOutput(path.join(f.dir, "record.mp4"));
  assert.ok(Math.abs(duration - 4) < 0.5);
  console.log(
    JSON.stringify({
      recordedSeconds: duration,
      segments: 4,
      manifestRetries: 1,
      segmentRetries: 1,
      outputSha256: sha(await fs.readFile(path.join(f.dir, "record.mp4"))),
    }),
  );
});
test("paused live recording resumes verified segments without duplicate downloads while still in the window", async (t) => {
  const f = await fixture(t);
  let i = 0;
  f.setNext(() => ({ body: playlist(i, i++ + 2) }));
  let reached;
  const ready = new Promise((r) => {
    reached = r;
  });
  const a = f.engine("resume", 4, {
    pollDelay: (_, signal) =>
      new Promise((r, j) => {
        reached();
        signal.addEventListener("abort", () => j(signal.reason), {
          once: true,
        });
      }),
  });
  const task = a.start();
  await ready;
  await a.pause();
  await task;
  assert.equal(a.status, "paused");
  const checkpoint = JSON.parse(
    await fs.readFile(
      path.join(f.dir, "resume-work/live-segments/live-state.json"),
      "utf8",
    ),
  );
  assert.equal(checkpoint.tracks[0].entries.length, 1);
  assert.equal(
    checkpoint.files["segment-video-000000.ts"].sha256,
    sha(f.data["/s2.ts"]),
  );
  const b = f.engine("resume", 4);
  await b.start();
  if (b.testError) throw b.testError;
  assert.equal(b.status, "completed");
  assert.equal(f.requests.filter((x) => x === "/s2.ts").length, 1);
  assert.ok(Math.abs(verifyOutput(path.join(f.dir, "resume.mp4")) - 4) < 0.5);
});
test("missing sequence and changed resource identity fail closed without publishing incomplete MP4", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.setNext(() => ({
    body: playlist(calls++ === 0 ? 0 : 5, calls === 1 ? 2 : 7),
  }));
  const a = f.engine("gap", 4);
  await a.start();
  assert.equal(a.status, "failed");
  assert.match(a.testError.message, /missed/);
  assert.equal(fsSync.existsSync(path.join(f.dir, "gap.mp4")), false);
  calls = 0;
  f.setNext(() => ({
    body:
      calls++ === 0 ? playlist(0, 2) : playlist(1, 3).replace("s2.ts", "s9.ts"),
  }));
  const b = f.engine("changed", 4);
  await b.start();
  assert.equal(b.status, "failed");
  assert.match(b.testError.message, /identity changed/);
  assert.equal(fsSync.existsSync(path.join(f.dir, "changed.mp4")), false);
});
test("corrupted durable checkpoint cannot be resumed as a valid recording", async (t) => {
  const f = await fixture(t);
  f.setNext(() => ({ body: playlist(0, 2) }));
  let ready;
  const reached = new Promise((r) => {
    ready = r;
  });
  const a = f.engine("corrupt", 4, {
    pollDelay: (_, signal) =>
      new Promise((r, j) => {
        ready();
        signal.addEventListener("abort", () => j(signal.reason), {
          once: true,
        });
      }),
  });
  a.start();
  await reached;
  await a.pause();
  const segment = path.join(
    f.dir,
    "corrupt-work/live-segments/segment-video-000000.ts",
  );
  const bytes = await fs.readFile(segment);
  bytes[0] ^= 255;
  await fs.writeFile(segment, bytes);
  const b = f.engine("corrupt", 4);
  await b.start();
  assert.equal(b.status, "failed");
  assert.match(b.testError.message, /missing or corrupted/);
  assert.equal(fsSync.existsSync(path.join(f.dir, "corrupt.mp4")), false);
});

test("finish recording publishes only complete verified intervals", async (t) => {
  const f = await fixture(t);
  let n = 0;
  f.setNext(() => ({ body: playlist(n, n++ + 2) }));
  const e = f.engine("finish", 12);
  e.on("status", () => {
    if (e.recordedDuration >= 2 && !e.finishRequested) e.finishRecording();
  });
  await e.start();
  if (e.testError) throw e.testError;
  assert.equal(e.status, "completed");
  assert.ok(Math.abs(verifyOutput(path.join(f.dir, "finish.mp4")) - 2) < 0.5);
  assert.deepEqual(
    f.requests.filter((x) => /\.ts$/.test(x)),
    ["/s2.ts", "/s3.ts"],
  );
});
test("eight concurrent recordings preserve segment identity and identical verified output", async (t) => {
  const f = await fixture(t);
  const counters = new Map();
  const jobs = Array.from({ length: 8 }, (_, i) => {
    const id = "parallel-" + i;
    return f.engine(id, 4, {
      request: async (u, opts) => {
        if (u === url) {
          const n = counters.get(id) || 0;
          counters.set(id, n + 1);
          return response(
            playlist(n, n + 2),
            "application/vnd.apple.mpegurl",
            u,
          );
        }
        const data = f.data[new URL(u).pathname];
        assert.ok(data);
        return response(data, "video/mp2t", u);
      },
    });
  });
  const start = performance.now(),
    rss = process.memoryUsage().rss;
  let peak = rss;
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 10);
  try {
    await Promise.all(jobs.map((e) => e.start()));
    const hashes = [];
    let bytes = 0;
    for (const e of jobs) {
      if (e.testError) throw e.testError;
      assert.equal(e.status, "completed");
      const file = path.join(f.dir, e.id + ".mp4");
      const data = await fs.readFile(file);
      bytes += data.length;
      hashes.push(sha(data));
      assert.ok(Math.abs(verifyOutput(file) - 4) < 0.5);
    }
    assert.equal(new Set(hashes).size, 1);
    console.log(
      JSON.stringify({
        stressJobs: jobs.length,
        verifiedMediaSeconds: 32,
        outputBytes: bytes,
        elapsedMs: Math.round(performance.now() - start),
        peakNodeRssBytes: peak,
        baselineNodeRssBytes: rss,
        identicalOutputHashes: true,
      }),
    );
  } finally {
    clearInterval(sampler);
  }
});

test("generic page discovery probes explicit live HLS before advertising recording", async () => {
  const page = origin + "/watch",
    calls = [];
  const provider = new UniversalMediaProvider({
    binPath,
    requestImpl: async (u) => {
      calls.push(u);
      return u === page
        ? response(
            '<video src="/index.m3u8"></video><video src="/unverified.m3u8"></video>',
            "text/html",
            u,
          )
        : u === url
          ? response(playlist(0, 2), "application/vnd.apple.mpegurl", u)
          : response("invalid", "application/vnd.apple.mpegurl", u);
    },
  });
  const result = await provider.getFormats(page);
  assert.equal(result.result.live, true);
  assert.equal(result.result.formats[0].liveRecording, true);
  assert.equal(result.result.formats[1].available, false);
  assert.equal(result.result.formats[1].requiresDirectAnalysis, true);
  assert.deepEqual(calls, [page, url, origin + "/unverified.m3u8"]);
});
