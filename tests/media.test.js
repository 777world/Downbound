const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { execFileSync } = require("node:child_process");
const {
  normalizeFormats,
  normalizeThumbnails,
  normalizeSubtitles,
} = require("../src/main/media/formats");
const { MediaDetector } = require("../src/main/media/MediaDetector");
const { UniversalMediaProvider } = require("../src/main/media/UniversalMediaProvider");
const { YtDlpWrapper } = require("../src/main/media/YtDlpWrapper");
const { MediaEngine } = require("../src/main/media/MediaEngine");
const { temporary, fixtureServer, waitFor, checksum } = require("./helpers");
const { createServices } = require("../src/main/services");
const { createHandlers } = require("../src/main/ipc-handlers");
const binPath = path.resolve(__dirname, "../bin");
const ffmpeg = path.join(
  binPath,
  process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
);
const ffprobe = path.join(
  binPath,
  process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
);

test("Media Studio IPC resolves the Witanime watch URL through generic discovery", async () => {
  const url = "https://witanime.site/watch/one-piece/1180";
  const provider = new UniversalMediaProvider({
    requestImpl: async (requestUrl, options) => {
      assert.equal(requestUrl, url);
      assert.equal(options.networkPolicy, "universal-public");
      assert.equal(options.sameOriginOnly, true);
      const body = '<title>One Piece</title><video src="https://cdn.example.org/episode.mp4?sig=fixture"></video>';
      const response = new PassThrough();
      response.statusCode = 200;
      response.headers = {
        "content-type": "text/html",
        "content-length": String(Buffer.byteLength(body)),
      };
      response.end(body);
      return { response, url: requestUrl };
    },
  });
  const detector = new MediaDetector({
    wrapper: {},
    universalProvider: provider,
    logger: { warn() { assert.fail("A resolvable watch page emitted a provider failure"); } },
  });
  const manager = new EventEmitter();
  manager.getAll = () => [];
  const handlers = createHandlers({
    services: {
      manager,
      settings: { getAll: () => ({}), get: () => undefined },
      mediaDetector: detector,
      mediaTools: {},
    },
  });
  const response = await handlers["media:get-formats"](url, "witanime-regression");
  assert.equal(response.ok, true);
  const result = response.value;
  assert.equal(result.extractor, "Universal Website Grabber");
  assert.equal(result.formats.length, 1);
  assert.ok(result.analysisId);
});

test("Media Studio IPC returns a safe retryable failure envelope", async () => {
  const manager = new EventEmitter();
  manager.getAll = () => [];
  const handlers = createHandlers({
    services: {
      manager,
      settings: { getAll: () => ({}), get: () => undefined },
      mediaDetector: {
        async getFormats() {
          throw Object.assign(new Error("https://cdn.example/video?token=private"), {
            code: "PROVIDER_EXTRACTION_FAILED",
            cause: Object.assign(new Error("socket timeout"), { code: "ETIMEDOUT" }),
          });
        },
      },
      mediaTools: {},
    },
  });

  const result = await handlers["media:get-formats"]("https://media.example/watch", "failed-request");
  assert.deepEqual(result, {
    ok: false,
    error: {
      code: "MEDIA_NETWORK_FAILURE",
      message: "Downbound could not reach the media source. Check your connection and try again.",
      retryable: true,
    },
  });
  assert.doesNotMatch(JSON.stringify(result), /cdn\.example|token=private/);
});

test("playlist extraction streams more than 1,000 entries and preserves YouTube IDs", async () => {
  let command;
  const events = [];
  const wrapper = new YtDlpWrapper({
    executable: "yt-dlp-test",
    spawnProcess: (_exe, args) => {
      command = args;
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      setImmediate(() => {
        const lines = Array.from({ length: 1500 }, (_, index) =>
          JSON.stringify({
            id: "video-" + index,
            ie_key: "Youtube",
            playlist_title: "Café",
            title: "Entry " + index,
          }),
        ).join("\n");
        const buffer = Buffer.from(lines);
        const split = buffer.indexOf(Buffer.from("é")) + 1;
        child.stdout.emit("data", buffer.subarray(0, split));
        child.stdout.emit("data", buffer.subarray(split));
        child.emit("close", 0);
      });
      return child;
    },
  });
  const result = await wrapper.getPlaylist(
    "https://www.youtube.com/playlist?list=PL123",
    {
      onEntry: (count) => events.push(count),
    },
  );
  assert.ok(command.includes("--flat-playlist"));
  assert.ok(command.includes("--lazy-playlist"));
  assert.ok(!command.includes("--playlist-end"));
  assert.equal(result.title, "Café");
  assert.equal(result.entries.length, 1500);
  assert.equal(
    result.entries[1499].url,
    "https://www.youtube.com/watch?v=video-1499",
  );
  assert.equal(events.at(-1), 1500);
});

test("format normalization hides storyboards, DRM and true duplicates; preserves codec / audio distinctions", () => {
  const formats = normalizeFormats({
    formats: [
      {
        format_id: "sb0",
        url: "https://test/sb",
        ext: "mhtml",
        vcodec: "none",
        acodec: "none",
      },
      {
        format_id: "drm",
        url: "https://test/v",
        ext: "mp4",
        vcodec: "avc1",
        has_drm: true,
      },
      {
        format_id: "137",
        url: "https://test/v",
        ext: "mp4",
        height: 1080,
        width: 1920,
        fps: 30,
        vcodec: "avc1",
        acodec: "none",
        filesize: 10000,
      },
      {
        format_id: "137duplicate",
        url: "https://test/v2",
        ext: "mp4",
        height: 1080,
        width: 1920,
        fps: 30,
        vcodec: "avc1",
        acodec: "none",
        filesize: 10000,
      },
      {
        format_id: "248",
        url: "https://test/v3",
        ext: "webm",
        height: 1080,
        width: 1920,
        fps: 60,
        vcodec: "vp9",
        acodec: "none",
        filesize_approx: 9000,
      },
      {
        format_id: "140",
        url: "https://test/a",
        ext: "m4a",
        vcodec: "none",
        acodec: "mp4a",
        abr: 128,
      },
    ],
  });
  assert.equal(formats.length, 3);
  assert.equal(formats.find((f) => f.formatId === "137").mergeAudio, true);
  assert.equal(formats.find((f) => f.formatId === "140").filesize, null);
  assert.equal(formats.find((f) => f.formatId === "248").approximateSize, true);
});
test("direct generic media with unreported codecs remains downloadable without claiming it has audio", () => {
  const [format] = normalizeFormats({
    formats: [{ format_id: "0", url: "https://test/file.mp4", ext: "mp4" }],
  });
  assert.equal(format.group, "video");
  assert.equal(format.audioUnknown, true);
  assert.equal(format.mergeAudio, false);
  assert.equal(format.hasAudio, false);
});
test("thumbnail and subtitle catalogs retain legitimate metadata and reject unsafe URLs", () => {
  const thumbnails = normalizeThumbnails({
    thumbnail: "https://img.example.test/maxres.jpg",
    thumbnails: [
      { url: "javascript:alert(1)", width: 9999 },
      {
        url: "https://img.example.test/small.webp",
        width: 320,
        height: 180,
        ext: "webp",
      },
      { url: "https://img.example.test/maxres.jpg", width: 1280, height: 720 },
    ],
  });
  assert.equal(thumbnails.length, 2);
  assert.equal(thumbnails[0].width, 1280);
  assert.equal(thumbnails[1].ext, "webp");
  const subtitles = normalizeSubtitles({
    subtitles: {
      en: [
        {
          ext: "vtt",
          url: "https://media.example.test/en.vtt",
          name: "English",
        },
        { ext: "srt", url: "file:///etc/passwd" },
      ],
    },
    automatic_captions: {
      fr: [
        {
          ext: "json3",
          url: "https://media.example.test/fr.json3",
          name: "French auto",
        },
      ],
    },
  });
  assert.deepEqual(
    subtitles.map((track) => [track.id, track.formats]),
    [
      ["manual:en", ["vtt"]],
      ["automatic:fr", ["json3"]],
    ],
  );
  assert.equal(subtitles[1].automatic, true);
});
test("media selections are validated against a recent analysis, not arbitrary renderer commands", async () => {
  const detector = new MediaDetector({
    wrapper: {
      getFormats: async () => ({
        title: "test",
        description: "Full description",
        tags: ["audio", "test"],
        formats: [{ formatId: "140", group: "audio", ext: "m4a" }],
        thumbnails: [
          {
            id: "thumbnail-0",
            url: "https://img.example.test/a.jpg",
            label: "1280 × 720",
            ext: "jpg",
            httpHeaders: { Referer: "https://example.test/" },
          },
        ],
        subtitles: [
          {
            id: "manual:en",
            language: "en",
            automatic: false,
            formats: ["vtt"],
          },
        ],
      }),
      availability: async () => ({ ytdlp: true, ffmpeg: true }),
    },
  });
  const result = await detector.getFormats("https://www.youtube.com/watch?v=abcdefghijk");
  assert.equal(
    detector.selection({ analysisId: result.analysisId, formatId: "140" }).media
      .audioOnly,
    true,
  );
  assert.equal(result.description, "Full description");
  assert.deepEqual(result.tags, ["audio", "test"]);
  const subtitle = detector.subtitleSelection({
    analysisId: result.analysisId,
    languageId: "manual:en",
    format: "srt",
  });
  assert.deepEqual(subtitle.media.subtitle, {
    language: "en",
    automatic: false,
    format: "srt",
    sourceFormats: ["vtt"],
  });
  const thumbnail = detector.thumbnailSelection({
    analysisId: result.analysisId,
    thumbnailId: result.thumbnails[0].id,
  });
  assert.equal(thumbnail.filename, "test [1280 × 720].jpg");
  assert.equal(thumbnail.headers.Referer, "https://example.test/");
  assert.throws(
    () =>
      detector.thumbnailSelection({
        analysisId: result.analysisId,
        thumbnailId: "missing",
      }),
    /available/,
  );
  assert.throws(
    () =>
      detector.selection({ analysisId: result.analysisId, formatId: "--exec" }),
    /available/,
  );
  assert.throws(
    () => detector.selection({ analysisId: "missing", formatId: "140" }),
    /expired/,
  );
});
test("Facebook thumbnail filenames omit engagement counts and use a compact caption", async () => {
  const detector = new MediaDetector();
  const postUrl = "https://www.facebook.com/watch/?v=123456789012345";
  detector.capture({
    captureBinding: "social-playback-v1",
    captureId: "123e4567-e89b-12d3-a456-426614174010",
    postUrl,
    streamUrl: "https://video.xx.fbcdn.net/video.mp4?token=temporary",
    thumbnailUrl: "https://scontent.xx.fbcdn.net/poster.jpg?token=temporary",
    mimeType: "video/mp4",
    sourceType: "progressive",
    width: 1280,
    height: 720,
    title:
      "231K views · 1.5K reactions | أسماء بوتي في قلب العاصمة " +
      "انهابات بالنصب وجلب الارده متناول ".repeat(8),
    active: true,
    source: "chrome",
  });
  const result = await detector.getFormats(postUrl);
  const thumbnail = detector.thumbnailSelection({
    analysisId: result.analysisId,
    thumbnailId: result.thumbnails[0].id,
  });

  assert.doesNotMatch(thumbnail.filename, /231K views|1\.5K reactions/i);
  assert.ok(Array.from(thumbnail.filename).length < 72);
  assert.match(thumbnail.filename, / \[1280 × 720\]\.jpg$/);
});
test("TikTok, Facebook, and Instagram thumbnails queue with clean names and source headers", async () => {
  const entries = [
    {
      url: "https://www.tiktok.com/@creator/video/7371234567890123456",
      title: "TikTok caption with many words and #dance #music #creator",
      thumbnail: "https://p16-sign.tiktokcdn-us.com/poster.webp?x-expires=123",
      ext: "webp",
      referer: "https://www.tiktok.com/",
    },
    {
      url: "https://www.facebook.com/watch/?v=123456789012345",
      title: "231K views · 1.5K reactions | Facebook caption with extra words",
      thumbnail: "https://scontent.xx.fbcdn.net/poster.jpg?width=1280",
      ext: "jpg",
      referer: "https://www.facebook.com/",
    },
    {
      url: "https://www.instagram.com/reel/ABC123/",
      title: "Instagram caption with many words and #travel #creator",
      thumbnail: "https://scontent.cdninstagram.com/poster.jpeg?size=large",
      ext: "jpg",
      referer: "https://www.instagram.com/",
    },
  ];
  const mediaDetector = new MediaDetector();
  const queued = [];
  const manager = new EventEmitter();
  manager.addDownload = async (options) => {
    queued.push(options);
    return `thumbnail-${queued.length}`;
  };
  manager.getAll = () => [];
  const handlers = createHandlers({
    services: {
      manager,
      settings: { getAll: () => ({}), get: () => undefined },
      mediaDetector,
      mediaTools: {},
    },
  });

  for (const entry of entries) {
    mediaDetector.capture({
      captureBinding: "social-playback-v1",
      captureId: require("node:crypto").randomUUID(),
      postUrl: entry.url,
      streamUrl: entry.url.includes("tiktok.com")
        ? "https://v16.tiktokcdn-us.com/video.mp4?token=temporary"
        : entry.url.includes("facebook.com")
          ? "https://video.xx.fbcdn.net/video.mp4?token=temporary"
          : "https://scontent.cdninstagram.com/video.mp4?token=temporary",
      thumbnailUrl: entry.thumbnail,
      mimeType: "video/mp4",
      sourceType: "progressive",
      title: entry.title,
      width: 1280,
      height: 720,
      active: true,
      source: "chrome",
    });
    const response = await handlers["media:get-formats"](entry.url);
    assert.equal(response.ok, true);
    const result = response.value;
    await handlers["media:download-thumbnail"]({
      analysisId: result.analysisId,
      thumbnailId: result.thumbnails[0].id,
      savePath: "C:\\Downbound-test-downloads",
    });
  }

  assert.equal(queued.length, entries.length);
  for (const [index, entry] of entries.entries()) {
    const item = queued[index];
    assert.equal(item.url, entry.thumbnail);
    assert.equal(item.headers.Referer, entry.url);
    assert.equal(item.savePath, "C:\\Downbound-test-downloads");
    assert.match(item.filename, / \[1280 × 720\]\.\w+$/);
    assert.ok(Array.from(item.filename).length <= 48);
  }
  assert.doesNotMatch(queued[1].filename, /231K views|1\.5K reactions/i);
});
test("YouTube thumbnail filenames stay compact for long titles", async () => {
  const detector = new MediaDetector({
    wrapper: {
      getFormats: async () => ({
        title: "A long video title that should never become a very tall desktop filename ".repeat(5),
        formats: [],
        thumbnails: [
          {
            id: "thumbnail-0",
            url: "https://img.example.test/video.webp",
            label: "1920 × 1080",
            ext: "webp",
          },
        ],
      }),
      availability: async () => ({ ytdlp: true, ffmpeg: true }),
    },
  });
  const result = await detector.getFormats("https://www.youtube.com/watch?v=abcdefghijk");
  const thumbnail = detector.thumbnailSelection({
    analysisId: result.analysisId,
    thumbnailId: "thumbnail-0",
  });

  assert.ok(Array.from(thumbnail.filename).length < 72);
  assert.match(thumbnail.filename, / \[1920 × 1080\]\.webp$/);
});
test("a successful tool exit without an actual file is NOT a completed download", async (t) => {
  const dir = await temporary(t);
  const engine = new MediaEngine(
    {
      id: "no-output",
      url: "https://example.test/x",
      savePath: dir,
      media: { title: "test", formatId: "140" },
      timeout: 30000,
    },
    { download: async () => {} },
  );
  let error;
  engine.on("error", (_id, e) => {
    error = e;
  });
  await engine.start();
  assert.equal(engine.status, "failed");
  assert.match(error.message, /output file/);
});
const { mediaFixture } = require("./media-fixture");
for (const page of ["watch.html", "listen.html", "adaptive.mpd"]) {
  test(
    `REAL yt-dlp / FFmpeg: extracts and downloads ${page}${page === "adaptive.mpd" ? " with audio merging" : ""}`,
    { timeout: 45000 },
    async (t) => {
      const fixture = await mediaFixture(t);
      if (!fixture) return;
      const { wrapper, server, dir } = fixture;
      const info = await wrapper.getFormats(`${server.url}/${page}`);
      assert.ok(info.formats.length > 0, JSON.stringify(info));
      const format = info.formats.find((f) =>
        page === "listen.html"
          ? f.group === "audio"
          : page === "adaptive.mpd"
            ? f.mergeAudio
            : f.group === "video",
      );
      assert.ok(format, JSON.stringify(info.formats));
      const engine = new MediaEngine(
        {
          id: `real-${page}`,
          url: `${server.url}/${page}`,
          savePath: path.join(dir, "out"),
          media: {
            title: "Integration media",
            formatId: format.formatId,
            mergeAudio: format.mergeAudio,
          },
          timeout: 30000,
        },
        wrapper,
      );
      const progress = [];
      const stageChanges = [];
      let failure, completed;
      engine.on("progress", (_id, p) => progress.push(p));
      engine.on("status", (_id, status, details) =>
        stageChanges.push({ status, ...details }),
      );
      engine.on("complete", (_id, d) => {
        completed = d;
      });
      engine.on("error", (_id, e) => {
        failure = e;
      });
      await engine.start();
      assert.equal(failure, undefined, failure?.message);
      assert.equal(engine.status, "completed");
      assert.ok(completed.totalSize > 0);
      assert.equal(
        completed.approximateSize,
        false,
        "actual output stat is not an estimated network total",
      );
      assert.ok(progress.some((p) => p.downloadedSize > 0));
      if (page === "adaptive.mpd") {
        const mergeProgress = progress.filter((p) => p.stage === "merging");
        assert.ok(
          mergeProgress.length > 0,
          "the real adaptive download must expose its FFmpeg merge stage",
        );
        assert.ok(
          mergeProgress.some(
            (p) => Number.isFinite(p.processedSeconds) && p.processedSeconds > 0,
          ),
          `FFmpeg must report processed media time. Events: ${JSON.stringify(mergeProgress)}`,
        );
        assert.ok(
          mergeProgress.some((p) => Number.isFinite(p.outputBytes) && p.outputBytes > 0),
          `FFmpeg must report bytes written. Events: ${JSON.stringify(mergeProgress)}`,
        );
        assert.ok(
          stageChanges.some((p) => p.stage === "verifying"),
          "the merge must advance into output verification instead of remaining stuck",
        );
      }
      const streams = JSON.parse(
        execFileSync(
          ffprobe,
          ["-v", "error", "-show_streams", "-of", "json", completed.filePath],
          { encoding: "utf8" },
        ),
      ).streams;
      if (page === "listen.html")
        assert.ok(streams.every((s) => s.codec_type !== "video"));
      else {
        assert.ok(streams.some((s) => s.codec_type === "video"));
        assert.ok(streams.some((s) => s.codec_type === "audio"));
      }
    },
  );
}

test(
  "REAL metadata and independent subtitles: description, thumbnail and VTT → SRT output",
  { timeout: 45000 },
  async (t) => {
    const fixture = await mediaFixture(t);
    if (!fixture) return;
    const { wrapper, server, dir } = fixture;
    const info = await wrapper.getFormats(`${server.url}/watch.html`);
    assert.match(info.description, /Full integration description/);
    assert.ok(
      info.thumbnails.some((image) => image.url.endsWith("/poster.jpg")),
    );
    const subtitle = info.subtitles.find(
      (track) => track.language === "en" && !track.automatic,
    );
    assert.ok(subtitle, JSON.stringify(info.subtitles));
    let completed;
    const engine = new MediaEngine(
      {
        id: "real-subtitle",
        url: `${server.url}/watch.html`,
        savePath: path.join(dir, "captions"),
        media: {
          type: "subtitle",
          title: "Caption integration",
          subtitle: {
            language: "en",
            automatic: false,
            format: "srt",
            sourceFormats: subtitle.formats,
          },
        },
        timeout: 30000,
      },
      wrapper,
    );
    engine.on("complete", (_id, value) => (completed = value));
    engine.on("error", () => {});
    await engine.start();
    assert.equal(engine.status, "completed");
    assert.ok(completed?.filePath.endsWith(".srt"));
    const content = await fs.readFile(completed.filePath, "utf8");
    assert.match(content, /Downbound caption integration/);
    assert.match(content, /00:00:00,000 --> 00:00:01,500/);
    assert.ok(completed.totalSize > 0);
  },
);
test("adaptive progress never reports the first stream as the entire download", async (t) => {
  const dir = await temporary(t);
  const output = path.join(dir, "Adaptive [progress].mp4");
  let first;
  const wrapper = {
    async download({ onProgress, onFile }) {
      onProgress({
        filename: "video.mp4",
        downloaded_bytes: 100,
        total_bytes_estimate: 100,
        status: "finished",
      });
      first = events.at(-1);
      onProgress({
        filename: "audio.m4a",
        downloaded_bytes: 20,
        total_bytes: 30,
        status: "downloading",
      });
      await fs.writeFile(output, Buffer.from("actual fixture bytes"));
      onFile(output);
    },
  };
  const engine = new MediaEngine(
      {
        id: "progress",
        url: "https://example.com/watch",
        savePath: dir,
        media: { title: "Adaptive", formatId: "v1", mergeAudio: true },
        timeout: 30000,
      },
      wrapper,
      { validateOutput: async () => {} },
    ),
    events = [];
  engine.on("progress", (_id, event) => events.push(event));
  engine.on("error", (_id, error) => {
    throw error;
  });
  await engine.start();
  assert.equal(first.totalSize, 0);
  assert.notEqual(first.phase, "Finalizing media");
  assert.equal(events[1].totalSize, 130);
  assert.equal(events[1].downloadedSize, 120);
  assert.equal(
    events[1].approximateSize,
    true,
    "one estimated track makes the combined total an estimate",
  );
});

test("an explicitly silent video remains downloadable without requiring a nonexistent audio stream", () => {
  const [format] = normalizeFormats({
    formats: [
      {
        format_id: "silent",
        url: "https://example.test/silent.mp4",
        ext: "mp4",
        vcodec: "avc1",
        acodec: "none",
      },
    ],
  });
  assert.equal(format.hasVideo, true);
  assert.equal(format.hasAudio, false);
  assert.equal(format.audioUnknown, false);
  assert.equal(format.mergeAudio, false);
});

test(
  "REAL yt-dlp / FFmpeg: selected media segment is trimmed and keeps its timestamped filename",
  { timeout: 45000 },
  async (t) => {
    const fixture = await mediaFixture(t);
    if (!fixture) return;
    const dir = await temporary(t, "downbound-media-segment-");
    const url = `${fixture.server.url}/video.mp4`;
    const metadata = await fixture.wrapper.getFormats(url);
    const format = metadata.formats.find((item) => item.group === "video");
    assert.ok(format);
    const engine = new MediaEngine(
      {
        id: "real-segment",
        url,
        savePath: dir,
        media: {
          title: "Segment fixture",
          formatId: format.formatId,
          mergeAudio: false,
          segment: { start: 1, end: 2 },
        },
        timeout: 30000,
      },
      fixture.wrapper,
    );
    engine.on("error", () => {});
    await engine.start();
    assert.equal(engine.status, "completed");
    assert.match(engine.filename, /_00m01s-00m02s\.cut\.mkv$/);
    const duration = Number(
      execFileSync(
        ffprobe,
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          path.join(dir, engine.filename),
        ],
        { encoding: "utf8" },
      ).trim(),
    );
    assert.ok(
      duration >= 0.8 && duration <= 1.5,
      `Unexpected segment duration: ${duration}s`,
    );
  },
);

test(
  "REAL yt-dlp / FFmpeg: downloads and publishes a seekable media interval without fetching the complete source",
  { timeout: 45000 },
  async (t) => {
    const fixture = await mediaFixture(t);
    if (!fixture) return;
    const dir = await temporary(t, "downbound-media-segment-");
    const url = `${fixture.server.url}/video.mp4`;
    const metadata = await fixture.wrapper.getFormats(url);
    const format = metadata.formats.find((item) => item.group === "video");
    assert.ok(format);
    const requests = [];
    const original = fixture.wrapper.download.bind(fixture.wrapper);
    fixture.wrapper.download = (options) => {
      requests.push(options.section);
      return original(options);
    };
    const engine = new MediaEngine(
      {
        id: "real-segment",
        url,
        savePath: dir,
        media: {
          title: "Segment fixture",
          formatId: format.formatId,
          mergeAudio: false,
          seekableSection: true,
          segment: { start: 1, end: 2 },
        },
        timeout: 30000,
      },
      fixture.wrapper,
    );
    engine.on("error", () => {});
    await engine.start();
    assert.equal(engine.status, "completed");
    assert.deepEqual(requests, [{ start: 1, end: 2 }]);
    assert.match(engine.filename, /_00m01s-00m02s\.cut\.mkv$/);
    const duration = Number(
      execFileSync(
        ffprobe,
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          path.join(dir, engine.filename),
        ],
        { encoding: "utf8" },
      ).trim(),
    );
    assert.ok(
      duration >= 0.8 && duration <= 1.5,
      `Unexpected segment duration: ${duration}s`,
    );
  },
);

test("the media provider registry rejects unsupported sites before starting an extractor", async () => {
  let extractorCalls = 0;
  const detector = new MediaDetector({
    logger: { warn() {} },
    wrapper: {
      getFormats() { extractorCalls++; throw new Error("Unexpected extractor call"); },
      availability() { extractorCalls++; throw new Error("Unexpected extractor call"); },
    },
  });
  await assert.rejects(
    detector.getFormats("https://video.example.test/watch/123"),
    /no media provider/i,
  );
  assert.equal(extractorCalls, 0);
  assert.deepEqual(detector.providerStatus().map(provider => provider.id),
    ["youtube", "tiktok", "instagram", "facebook", "internet-archive", "peertube", "wikimedia-commons","reddit","public-media","universal-public"]);
});

test("media partial cleanup cannot delete a different file sharing only the old eight-character prefix", async (t) => {
  const folder = await temporary(t),
    id = "12345678-1111-2222-3333-444444444444";
  const unrelated = path.join(folder, "Keep [12345678].txt"),
    owned = path.join(folder, `Media [${id}].mp4.part`);
  await fs.writeFile(unrelated, "preserve this separate file");
  await fs.writeFile(owned, "partial");
  const engine = new MediaEngine({ id, savePath: folder }, undefined);
  await engine.cleanup();
  assert.equal(
    await fs.readFile(unrelated, "utf8"),
    "preserve this separate file",
  );
  await assert.rejects(fs.access(owned), { code: "ENOENT" });
});

test("caption conversion produces valid SRT and VTT documents", () => {
  const { vttToSrt, srtToVtt } = require("../src/main/media/subtitles");
  const vtt =
    "WEBVTT\n\nNOTE generated\n\n1\n00:00:01.500 --> 00:00:03.250 line:90%\nHello <b>world</b>\n\n00:04.000 --> 00:05.000\nSecond cue\n";
  const srt = vttToSrt(vtt);
  assert.equal(
    srt,
    "1\n00:00:01,500 --> 00:00:03,250\nHello world\n\n2\n00:00:04,000 --> 00:00:05,000\nSecond cue\n",
  );
  const back = srtToVtt(srt);
  assert.match(back, /^WEBVTT\n/);
  assert.match(back, /00:00:01\.500 --> 00:00:03\.250/);
});

test("caption Retry-After handles both HTTP dates and delta seconds", () => {
  const { captionRateLimit } = require("../src/main/media/subtitles");
  const now = Date.parse("2026-11-19T00:00:00Z");
  assert.equal(captionRateLimit("17", now).retryAt, now + 17000);
  assert.equal(captionRateLimit("Thu, 19 Nov 2026 00:01:10 GMT", now).retryAt, now + 70000);
  assert.equal(captionRateLimit(undefined, now).retryAt, now + 60000);
});

test("caption rate limiting prevents immediate extractor and network retries", async (t) => {
  const http = require("node:http");
  const dir = await temporary(t, "downbound-caption-limit-");
  let requests = 0;
  const server = http.createServer((_request, response) => {
    requests++;
    response.writeHead(429, { "retry-after": "120" }).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  let calls = 0;
  const wrapper = {
    async downloadSubtitles() {
      calls++;
      throw new Error("Unexpected extractor request");
    },
  };
  const run = async (id, captionRetryAt) => {
    const engine = new MediaEngine({
      id,
      url: base + "/watch",
      savePath: path.join(dir, "out"),
      tempPath: path.join(dir, id),
      timeout: 30000,
      captionRetryAt,
      media: {
        type: "subtitle",
        title: "Caption",
        subtitle: { language: id, sources: { vtt: base + "/captions" } },
      },
    }, wrapper);
    let failure;
    engine.on("status", (_id, status, data) => {
      if (status === "failed") failure = data;
    });
    engine.on("error", (_id, error) => assert.equal(error.code, "CAPTION_RATE_LIMIT"));
    await engine.start();
    assert.equal(engine.status, "failed");
    return failure.captionRetryAt;
  };
  const retryAt = await run("en");
  assert.ok(retryAt > Date.now() + 100000);
  assert.equal(await run("fr"), retryAt);
  assert.equal(await run("en", retryAt), retryAt);
  assert.equal(requests, 1);
  assert.equal(calls, 0);
});

test("subtitle downloads use the analyzed track URL and convert locally without yt-dlp", async (t) => {
  const http = require("node:http");
  const dir = await temporary(t, "downbound-subtitle-");
  const server = http.createServer((request, response) => {
    if (request.url === "/captions/ar.vtt") {
      response.writeHead(200, { "content-type": "text/vtt" });
      response.end("WEBVTT\n\n00:00:02.000 --> 00:00:04.000\nمرحبا بالعالم\n");
      return;
    }
    response.writeHead(404).end("missing");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let completed;
  const engine = new MediaEngine(
    {
      id: "caption-direct",
      url: `${base}/watch`,
      savePath: path.join(dir, "out"),
      tempPath: path.join(dir, "work"),
      media: {
        type: "subtitle",
        title: "Arabic captions",
        subtitle: {
          language: "ar",
          automatic: false,
          format: "srt",
          sourceFormats: ["vtt"],
          sources: { vtt: `${base}/captions/ar.vtt` },
        },
      },
    },
    {
      downloadSubtitles: async () => {
        throw new Error("yt-dlp must not be needed for a direct caption track");
      },
    },
  );
  engine.on("complete", (id, data) => (completed = data));
  await engine.start();
  assert.ok(completed, engine.status);
  const saved = await fs.readFile(completed.filePath, "utf8");
  assert.match(saved, /^1\n00:00:02,000 --> 00:00:04,000\nمرحبا بالعالم/);
  assert.equal(completed.filename, "Arabic captions.ar.srt");
  await assert.rejects(fs.access(path.join(dir, "work")));
});

test("caption transcripts preserve cue text and Unicode but omit timing and cue metadata", () => {
  const { convertCaptions } = require("../src/main/media/subtitles");
  const vtt = "WEBVTT\r\n\r\nNOTE hidden\r\n00:01.000 --> 00:02.000\r\nnot speech\r\n\r\ncue-id\r\n00:01.000 --> 00:02.000 align:start\r\n<v Speaker>Hello &amp; <b>world</b>\r\n\r\n00:03.000 --> 00:04.000\r\nمرحبا\r\n";
  assert.equal(convertCaptions(vtt, "vtt", "txt"), "Hello & world\n\nمرحبا\n");
  assert.equal(convertCaptions("1\n00:00:01,000 --> 00:00:02,000\nA\n\n2\n00:00:03,000 --> 00:00:04,000\nA\n", "srt", "txt"), "A\n\nA\n");
  assert.equal(convertCaptions("not a caption document", "vtt", "txt"), null);
  assert.equal(convertCaptions("WEBVTT\n\nNOTE only\n", "vtt", "txt"), null);
});

test("transcript download publishes real UTF-8 text from the analyzed caption URL", async (t) => {
  const http = require("node:http");
  const dir = await temporary(t, "downbound-transcript-");
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/vtt" });
    response.end("WEBVTT\n\ncue-one\n00:00:01.000 --> 00:00:02.000\nHello <b>world</b>\n\n00:03.000 --> 00:04.000\nمرحبا\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const engine = new MediaEngine({
    id: "text-caption",
    url: base + "/watch",
    savePath: path.join(dir, "out"),
    tempPath: path.join(dir, "work"),
    timeout: 30000,
    media: { type: "subtitle", title: "Transcript", subtitle: {
      language: "en", format: "txt", sources: { vtt: base + "/caption" },
    }},
  }, { downloadSubtitles() { throw new Error("Unexpected extractor fallback"); } });
  let completed;
  engine.on("complete", (_id, data) => { completed = data; });
  engine.on("error", error => { throw error; });
  await engine.start();
  assert.equal(engine.status, "completed");
  assert.equal(completed.filename, "Transcript.en.txt");
  assert.equal(await fs.readFile(completed.filePath, "utf8"), "Hello world\n\nمرحبا\n");
});

test("transcript fallback obtains a supported caption format before local conversion", async (t) => {
  const dir = await temporary(t, "downbound-transcript-fallback-");
  const engine = new MediaEngine({
    id: "text-fallback", url: "https://www.youtube.com/watch?v=abcdefghijk",
    savePath: path.join(dir, "out"), tempPath: path.join(dir, "work"), timeout: 30000,
    media: { type: "subtitle", title: "Transcript", subtitle: { language: "en", format: "txt", sourceFormats: ["vtt"] } },
  }, {
    async downloadSubtitles(options) {
      assert.equal(options.format, "vtt");
      const file = path.join(dir, "work", "fixture.en.vtt");
      await fs.writeFile(file, "WEBVTT\n\n00:01.000 --> 00:02.000\nFallback speech\n");
      return file;
    },
  });
  let completed;
  engine.on("complete", (_id, data) => { completed = data; });
  engine.on("error", error => { throw error; });
  await engine.start();
  assert.equal(engine.status, "completed");
  assert.equal(completed.filename, "Transcript.en.txt");
  assert.equal(await fs.readFile(completed.filePath, "utf8"), "Fallback speech\n");
});

test("REAL ordered clip batch exports two separate verified video files", {timeout:60000}, async t=>{
  const {queueMediaClips}=require("../src/main/media/queue-media-clips");
  const fixture=await mediaFixture(t);
  assert.ok(fixture, "The required real media tools must be available.");
  const dir=await temporary(t,"downbound-clip-batch-");
  const url=fixture.server.url+"/video.mp4";
  const metadata=await fixture.wrapper.getFormats(url);
  const format=metadata.formats.find(item=>item.group==="video");
  const detector=new MediaDetector({wrapper:fixture.wrapper});
  detector.analyses.set("batch",{...metadata,title:"Batch fixture",originalUrl:url,createdAt:Date.now(),duration:3});
  const jobs=[];
  const manager={async addMedia(plan){jobs.push(plan);return "batch-"+jobs.length;}};
  const results=await queueMediaClips(detector,manager,{analysisId:"batch",formatId:format.formatId,segments:[{start:1,end:2},{start:0,end:0.8}],queueId:"clip-queue",savePath:dir,exportOptions:{container:"mkv",mode:"precise"}});
  assert.ok(results.every(item=>item.ok));
  const filenames=[];
  for(const [index,job] of jobs.entries()){
    const engine=new MediaEngine({...job,id:results[index].id,tempPath:path.join(dir,"work-"+index),timeout:30000},fixture.wrapper);
    let failure;
    engine.on("error",(_,error)=>failure=error);
    await engine.start();
    assert.equal(failure,undefined);
    assert.equal(engine.status,"completed");
    filenames.push(engine.filename);
    const length=Number(execFileSync(ffprobe,["-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",path.join(dir,engine.filename)],{encoding:"utf8"}).trim());
    assert.ok(Math.abs(length-(job.media.segment.end-job.media.segment.start))<=0.15, "Invalid clip duration "+length);
  }
  assert.equal(new Set(filenames).size,2);
});
