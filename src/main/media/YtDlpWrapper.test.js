const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { YtDlpWrapper } = require("./YtDlpWrapper");
const { resilientFormatSelector } = require("./YtDlpWrapper");

async function captureDownloadArgs(url) {
  let captured;
  const wrapper = new YtDlpWrapper({
    binPath: "C:\\tools",
    executable: "C:\\tools\\yt-dlp.exe",
    spawnProcess(_exe, args) {
      captured = args;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    },
  });
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });
  await wrapper.download({
    url,
    formatId: "18",
    formatHeight: 720,
    mergeAudio: false,
    outputTemplate: path.join("C:\\temp", "video.%(ext)s"),
  });
  return captured;
}

async function captureInfoArgs(url) {
  let captured;
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    spawnProcess(_exe, args) {
      captured = args;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end("{}\n");
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    },
  });
  await wrapper.getInfo(url);
  return captured;
}

test("media format selector falls back at or below selected video resolution", () => {
  assert.equal(
    resilientFormatSelector({
      formatId: "233-12",
      formatHeight: 1080,
      mergeAudio: true,
    }),
    "233-12+bestaudio/bestvideo[height<=1080]+bestaudio/best[height<=1080]",
  );
});

test("media format selector preserves an explicitly selected audio track first", () => {
  assert.equal(
    resilientFormatSelector({
      formatId: "137",
      formatHeight: 1080,
      mergeAudio: true,
      audioFormatId: "140",
    }),
    "137+140/bestvideo[height<=1080]+bestaudio/best[height<=1080]",
  );
});

test("audio only media falls back to an available audio stream", () => {
  assert.equal(
    resilientFormatSelector({ formatId: "233-12", audioOnly: true }),
    "233-12/bestaudio",
  );
});

test("YouTube downloads enable the official JS component and bounded recovery retries", async () => {
  const args = await captureDownloadArgs(
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
  const value = (name) => args[args.indexOf(name) + 1];

  assert.equal(value("--remote-components"), "ejs:github");
  assert.equal(value("--retries"), "5");
  assert.equal(value("--extractor-retries"), "5");
  assert.equal(value("--fragment-retries"), "10");
  assert.ok(args.includes("http:exp=1:8"));
  assert.ok(args.includes("fragment:exp=1:8"));
});

test("YouTube format analysis enables the same official JS component", async () => {
  const args = await captureInfoArgs(
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
  assert.equal(args[args.indexOf("--remote-components") + 1], "ejs:github");
});

test("TikTok metadata analysis retries transient connection timeouts", async () => {
  const args = await captureInfoArgs(
    "https://www.tiktok.com/@creator/video/7371234567890123456",
  );
  const value = (name) => args[args.indexOf(name) + 1];

  assert.equal(value("--socket-timeout"), "15");
  assert.equal(value("--retries"), "3");
  assert.equal(value("--extractor-retries"), "2");
});

test("overlapping TikTok analyses share extraction while keeping cancellation per caller", async () => {
  let metadataCalls = 0;
  let child;
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    spawnProcess(_exe, args) {
      if (args.includes("--dump-single-json")) metadataCalls++;
      child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      return child;
    },
  });
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });
  const url = "https://www.tiktok.com/@creator/video/7371234567890123456";
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = wrapper.getFormats(url, { signal: firstController.signal });
  const second = wrapper.getFormats(url, { signal: secondController.signal });
  for (let attempt = 0; attempt < 20 && !metadataCalls; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 5));

  assert.equal(metadataCalls, 1);
  firstController.abort();
  await assert.rejects(first, /Media operation stopped/);
  child.stdout.end(
    JSON.stringify({ title: "TikTok video", formats: [] }) + "\n",
  );
  child.stderr.end();
  child.emit("close", 0);
  assert.equal((await second).title, "TikTok video");
  assert.equal((await wrapper.getFormats(url)).title, "TikTok video");
  assert.equal(metadataCalls, 1);
});

test("non-YouTube media keeps its existing retry policy and does not fetch components", async () => {
  const args = await captureDownloadArgs("https://example.com/video.mp4");
  const value = (name) => args[args.indexOf(name) + 1];

  assert.equal(args.includes("--remote-components"), false);
  assert.equal(args.includes("--concurrent-fragments"), false);
  assert.equal(value("--retries"), "2");
  assert.equal(value("--fragment-retries"), "2");
  assert.equal(
    value("--paths"),
    `temp:${path.dirname("C:\\temp\\video.%(ext)s")}`,
  );
});

test("Facebook media uses its per-download temp folder without YouTube options", async () => {
  const args = await captureDownloadArgs(
    "https://www.facebook.com/watch/?v=123456789012345",
  );
  const value = (name) => args[args.indexOf(name) + 1];

  assert.equal(
    value("--paths"),
    `temp:${path.dirname("C:\\temp\\video.%(ext)s")}`,
  );
  assert.equal(args.includes("--remote-components"), false);
  assert.equal(value("--retries"), "2");
});

test("post-processor progress written to stderr reaches onPostprocess", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-postprocess-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const posts = [];
  let captured;
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    spawnProcess(_exe, args) {
      captured = args;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end();
        // yt-dlp writes postprocess templates to stderr. Split records across
        // chunks to verify the tagged-line parser buffers correctly.
        child.stderr.write(
          'ordinary diagnostic\nDOWNBOUND_POSTPROCESS:{"postprocessor":"Mer',
        );
        child.stderr.write(
          'ger","status":"started"}\r\nDOWNBOUND_POSTPROCESS:{"postprocessor":"Merger","status":"finished"}\n',
        );
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    },
  });
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });
  await wrapper.download({
    url: "https://example.com/adaptive.mpd",
    formatId: "137",
    audioFormatId: "140",
    mergeAudio: true,
    outputTemplate: path.join(directory, "video.%(ext)s"),
    onPostprocess: (value) => posts.push(value),
  });
  assert.deepEqual(posts, [
    { postprocessor: "Merger", status: "started" },
    { postprocessor: "Merger", status: "finished" },
  ]);
  assert.ok(captured.includes("--keep-video"));
  const postprocessorArgs =
    captured[captured.indexOf("--postprocessor-args") + 1];
  assert.match(
    postprocessorArgs,
    /^Merger\+ffmpeg_o:-progress .+ -stats_period 0\.25$/,
  );
});

test("merge progress polling reads appended records once and handles partial lines", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-merge-progress-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const progressFile = path.join(directory, "merge-progress.txt");
  const progress = [];
  const originalReadFile = fs.readFile;
  let fullProgressReads = 0;
  fs.readFile = function (file, ...args) {
    if (path.resolve(String(file)) === path.resolve(progressFile))
      fullProgressReads++;
    return originalReadFile.call(this, file, ...args);
  };
  const delay = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    tempPath: directory,
    spawnProcess() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        void (async () => {
          await delay(150);
          await fs.appendFile(
            progressFile,
            "frame=30\nout_time_us=1000000\nout_time_ms=1000000\ntotal",
          );
          await delay(220);
          await fs.appendFile(
            progressFile,
            "_size=100\nspeed=1.0x\nprogress=continue\n",
          );
          await delay(300);
          await fs.appendFile(
            progressFile,
            "frame=60\nout_time_us=2000000\nout_time_ms=2000000\ntotal_size=200\nspeed=1.2x\nprogress=continue\n",
          );
          await delay(380);
          child.stdout.end();
          child.stderr.end();
          child.emit("close", 0);
        })().catch((error) => child.emit("error", error));
      });
      return child;
    },
  });

  try {
    await wrapper.run([], {
      mergeProgressFile: progressFile,
      onMergeProgress: (value) => progress.push(value),
    });
  } finally {
    fs.readFile = originalReadFile;
  }
  assert.equal(fullProgressReads, 0);
  assert.deepEqual(progress, [
    { outTimeUs: 1_000_000, totalSize: 100, speed: "1.0x", done: false },
    { outTimeUs: 2_000_000, totalSize: 200, speed: "1.2x", done: false },
  ]);
});

test("Facebook engagement counts are removed from the media title", async () => {
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    spawnProcess() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end(
          JSON.stringify({
            title: "231K views · 1.5K reactions | Arabic video caption",
            formats: [],
          }) + "\n",
        );
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    },
  });
  const result = await wrapper.getFormats(
    "https://www.facebook.com/watch/?v=123456789012345",
  );
  assert.equal(result.title, "Arabic video caption");
});

test("equivalent YouTube links share one concurrent metadata extraction and download cache", async (t) => {
  let metadataCalls = 0;
  let downloadArgs;
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    spawnProcess(_exe, args) {
      const metadata = args.includes("--dump-single-json");
      if (metadata) metadataCalls++;
      else downloadArgs = args;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end(
          metadata
            ? JSON.stringify({
                title: "Example video",
                webpage_url: "https://www.youtube.com/watch?v=abcdefghijk",
                formats: [
                  {
                    format_id: "18",
                    ext: "mp4",
                    url: "https://cdn.example/video.mp4",
                    vcodec: "h264",
                    acodec: "aac",
                    height: 720,
                  },
                ],
              }) + "\n"
            : "",
        );
        child.stderr.end();
        child.emit("close", 0);
      });
      return child;
    },
  });
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });

  const [first, duplicate] = await Promise.all([
    wrapper.getFormats("https://www.youtube.com/watch?v=abcdefghijk"),
    wrapper.getFormats("https://youtu.be/abcdefghijk"),
  ]);
  assert.equal(metadataCalls, 1);
  assert.equal(first.title, "Example video");
  assert.equal(duplicate.title, "Example video");

  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-media-cache-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await wrapper.download({
    url: "https://youtu.be/abcdefghijk",
    formatId: "18",
    formatHeight: 720,
    outputTemplate: path.join(directory, "video.%(ext)s"),
  });
  assert.equal(metadataCalls, 1);
  assert.ok(downloadArgs.includes("--load-info-json"));
  assert.equal(downloadArgs.includes("--check-formats"), false);
  assert.equal(await fs.readdir(directory).then((files) => files.length), 0);
});

test("expired cached media URLs fall back once to a fresh page extraction", async (t) => {
  let metadataCalls = 0;
  const attempts = [];
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp",
    spawnProcess(_exe, args) {
      attempts.push([...args]);
      const metadata = args.includes("--dump-single-json");
      if (metadata) metadataCalls++;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.end(
          metadata
            ? JSON.stringify({
                title: "Example video",
                formats: [
                  {
                    format_id: "18",
                    ext: "mp4",
                    url: "https://cdn.example/video.mp4",
                    vcodec: "h264",
                    acodec: "aac",
                  },
                ],
              }) + "\n"
            : "",
        );
        child.stderr.end(
          args.includes("--load-info-json") ? "signed URL expired" : "",
        );
        child.emit("close", args.includes("--load-info-json") ? 1 : 0);
      });
      return child;
    },
  });
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });
  await wrapper.getFormats("https://www.youtube.com/watch?v=abcdefghijk");

  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-media-retry-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await wrapper.download({
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    formatId: "18",
    formatHeight: 720,
    outputTemplate: path.join(directory, "video.%(ext)s"),
  });

  assert.equal(metadataCalls, 1);
  assert.equal(attempts.length, 3);
  assert.ok(attempts[1].includes("--load-info-json"));
  assert.ok(attempts[2].includes("--check-formats"));
  assert.equal(
    attempts[2].at(-1),
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
});

for (const { site, url } of [
  {
    site: "Instagram",
    url: "https://www.instagram.com/reel/AbCdEf12345/",
  },
  {
    site: "Facebook",
    url: "https://www.facebook.com/watch/?v=123456789012345",
  },
]) {
  test(`${site} short-form analysis is shared and reused for immediate download`, async (t) => {
    let metadataCalls = 0;
    const attempts = [];
    const wrapper = new YtDlpWrapper({
      executable: "yt-dlp",
      spawnProcess(_exe, args) {
        attempts.push([...args]);
        const metadata = args.includes("--dump-single-json");
        if (metadata) metadataCalls++;
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => {};
        queueMicrotask(() => {
          child.stdout.end(
            metadata
              ? JSON.stringify({
                  title: `${site} short video`,
                  webpage_url: url,
                  formats: [
                    {
                      format_id: "18",
                      ext: "mp4",
                      url: "https://cdn.example/video.mp4",
                      protocol: "https",
                      vcodec: "h264",
                      acodec: "aac",
                      height: 720,
                    },
                  ],
                }) + "\n"
              : "",
          );
          child.stderr.end();
          child.emit("close", 0);
        });
        return child;
      },
    });
    wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });

    const [first, duplicate] = await Promise.all([
      wrapper.getFormats(url),
      wrapper.getFormats(url),
    ]);
    assert.equal(metadataCalls, 1);
    assert.equal(first.title, `${site} short video`);
    assert.equal(duplicate.title, `${site} short video`);

    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "downbound-social-cache-"),
    );
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    await wrapper.download({
      url,
      formatId: "18",
      formatHeight: 720,
      outputTemplate: path.join(directory, "video.%(ext)s"),
    });

    const downloadArgs = attempts.find(
      (args) => !args.includes("--dump-single-json"),
    );
    assert.equal(metadataCalls, 1);
    assert.ok(downloadArgs.includes("--load-info-json"));
    assert.equal(downloadArgs.includes("--check-formats"), false);
    assert.equal(
      downloadArgs[downloadArgs.indexOf("--concurrent-fragments") + 1],
      "4",
    );
    assert.equal(await fs.readdir(directory).then((files) => files.length), 0);
  });
}

test("TikTok, Instagram and Facebook downloads cap fragmented-stream concurrency at four", async () => {
  for (const url of [
    "https://www.tiktok.com/@creator/video/7371234567890123456",
    "https://www.instagram.com/reel/AbCdEf12345/",
    "https://www.facebook.com/watch/?v=123456789012345",
  ]) {
    const args = await captureDownloadArgs(url);
    const index = args.indexOf("--concurrent-fragments");
    assert.notEqual(index, -1);
    assert.equal(args[index + 1], "4");
  }
});

test("cache hits retain original extraction expiry and refresh stale URLs", async (t) => {
  const wrapper = new YtDlpWrapper();
  let now = 100000,
    calls = 0;
  t.mock.method(Date, "now", () => now);
  wrapper.getInfo = async () => ({
    title: "Generation " + ++calls,
    formats: [],
  });
  const url = "https://www.youtube.com/watch?v=abcdefghijk";
  assert.equal((await wrapper.getFormats(url)).title, "Generation 1");
  now += 59000;
  assert.equal((await wrapper.getFormats(url)).title, "Generation 1");
  assert.equal(wrapper.mediaInfo.get("youtube:abcdefghijk").fetchedAt, 100000);
  now += 1000;
  assert.equal((await wrapper.getFormats(url)).title, "Generation 2");
  assert.equal(calls, 2);
  await assert.rejects(
    wrapper.getFormats(url, { signal: AbortSignal.abort() }),
    /Media operation stopped/,
  );
  assert.equal(calls, 2);
});
test("abandoned extraction cannot overwrite newer cached metadata", async () => {
  const wrapper = new YtDlpWrapper();
  const pending = [];
  wrapper.getInfo = () => new Promise((resolve) => pending.push(resolve));
  const url = "https://www.youtube.com/watch?v=abcdefghijk";
  const controller = new AbortController();
  const first = wrapper.getFormats(url, { signal: controller.signal });
  controller.abort();
  await assert.rejects(first, /Media operation stopped/);
  const second = wrapper.getFormats(url);
  pending[1]({ title: "fresh", formats: [] });
  assert.equal((await second).title, "fresh");
  pending[0]({ title: "abandoned", formats: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await wrapper.getFormats(url)).title, "fresh");
});

test("pre-cancelled yt-dlp requests never start a child or create a temp directory", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-cancel-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tempPath = path.join(root, "not-created");
  let starts = 0;
  const wrapper = new YtDlpWrapper({
    tempPath,
    spawnProcess() {
      starts++;
      throw Error("unexpected spawn");
    },
  });
  await assert.rejects(
    wrapper.run([], { signal: AbortSignal.abort() }),
    /Media operation stopped/,
  );
  assert.equal(starts, 0);
  await assert.rejects(fs.stat(tempPath), { code: "ENOENT" });
  const controller = new AbortController();
  const pending = wrapper.run([], { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /Media operation stopped/);
  assert.equal(starts, 0);
});

test("metadata cache obeys a byte budget, preserves fresh entries and rejects oversized records", async () => {
  const wrapper = new YtDlpWrapper();
  const info = (size) => ({ title: "x".repeat(size), formats: [] });
  const six = 6 * 1024 * 1024;
  wrapper.rememberMediaInfo("youtube:first", info(six));
  wrapper.rememberMediaInfo("youtube:second", info(six));
  wrapper.rememberMediaInfo("youtube:third", info(six));
  assert.deepEqual(
    [...wrapper.mediaInfo.keys()],
    ["youtube:second", "youtube:third"],
  );
  assert.ok(
    [...wrapper.mediaInfo.values()].reduce((n, e) => n + e.bytes, 0) <=
      16 * 1024 * 1024,
  );
  wrapper.rememberMediaInfo("youtube:oversized", info(17 * 1024 * 1024));
  assert.deepEqual(
    [...wrapper.mediaInfo.keys()],
    ["youtube:second", "youtube:third"],
  );
  wrapper.releaseExpiredMediaInfo(Date.now() + 60000);
  assert.equal(wrapper.mediaInfo.size, 0);
});

test("invalid video section never leaves a cached extraction file behind", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-section-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const wrapper = new YtDlpWrapper();
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });
  wrapper.rememberMediaInfo("youtube:abcdefghijk", {
    formats: [{ format_id: "18" }],
  });
  wrapper.run = async () => {
    throw Error("unexpected spawn");
  };
  await assert.rejects(
    wrapper.download({
      url: "https://youtu.be/abcdefghijk",
      formatId: "18",
      outputTemplate: path.join(directory, "video.%(ext)s"),
      section: { start: 4, end: 2 },
    }),
    /valid video segment/,
  );
  assert.deepEqual(await fs.readdir(directory), []);
});

test("a failed cached download does not invalidate newer extraction metadata", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-cache-race-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const wrapper = new YtDlpWrapper();
  wrapper.availability = async () => ({ ytdlp: true, ffmpeg: true });
  const key = "youtube:abcdefghijk",
    fresh = { title: "fresh", formats: [{ format_id: "18" }] };
  wrapper.rememberMediaInfo(key, {
    title: "old",
    formats: [{ format_id: "18" }],
  });
  let attempts = 0;
  wrapper.run = async (args) => {
    if (++attempts === 1) {
      assert.ok(args.includes("--load-info-json"));
      wrapper.rememberMediaInfo(key, fresh);
      throw Error("expired");
    }
    assert.ok(args.includes("--check-formats"));
  };
  await wrapper.download({
    url: "https://youtu.be/abcdefghijk",
    formatId: "18",
    outputTemplate: path.join(directory, "video.%(ext)s"),
  });
  assert.equal(attempts, 2);
  assert.equal(wrapper.mediaInfo.get(key).info, fresh);
  assert.deepEqual(await fs.readdir(directory), []);
});
