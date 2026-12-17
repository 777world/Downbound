const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { MediaDetector } = require("./MediaDetector");

test("MediaDetector gives yt-dlp the per-user temporary directory", () => {
  const detector = new MediaDetector({
    binPath: "C:\\Downbound\\bin",
    tempPath: "C:\\Users\\XX\\AppData\\Roaming\\Downbound\\yt-dlp-temp",
  });

  assert.equal(
    detector.ytdlp.tempPath,
    "C:\\Users\\XX\\AppData\\Roaming\\Downbound\\yt-dlp-temp",
  );
});

test("MediaDetector overlaps tool availability with media metadata extraction", async () => {
  let availabilityStarted = false;
  const wrapper = {
    async getFormats() {
      await Promise.resolve();
      assert.equal(availabilityStarted, true);
      return { title: "Example video", formats: [] };
    },
    async availability() {
      availabilityStarted = true;
      return { ytdlp: true, ffmpeg: false };
    },
  };
  const detector = new MediaDetector({ wrapper });
  const result = await detector.getFormats(
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
  assert.equal(result.tools.ytdlp, true);
  assert.equal(result.tools.ffmpeg, false);
  assert.equal(result.title, "Example video");
});

test("media selections carry the analyzed duration into merge progress", () => {
  const detector = new MediaDetector({ wrapper: {} });
  detector.analyses.set("duration-analysis", {
    createdAt: Date.now(),
    originalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    title: "Example video",
    duration: 42,
    live: false,
    extractor: "YouTube",
    formats: [
      {
        formatId: "137",
        group: "video",
        ext: "mp4",
        mergeAudio: true,
        quality: "1080p",
        formatHeight: 1080,
      },
    ],
  });

  const selection = detector.selection({
    analysisId: "duration-analysis",
    formatId: "137",
  });
  assert.equal(selection.media.duration, 42);
});

test("warm progressive formats bypass extraction and keep signed URLs private", async () => {
  const detector = new MediaDetector({
    wrapper: {
      getFormats() {
        throw new Error("Unexpected webpage extraction");
      },
      availability() {
        throw new Error("Unexpected tool probe");
      },
    },
  });
  const url = "https://www.tiktok.com/@creator/video/7234567890123456789";
  detector.capture({
    captureBinding: "tiktok-post-v1",
    pageUrl: url,
    url: "https://v16.tiktokcdn.com/clip.mp4?signature=secret",
    mimeType: "video/mp4",
    source: "chrome",
  });
  const start = performance.now();
  const result = await detector.getFormats(url);
  assert.ok(performance.now() - start < 2000);
  assert.equal(result.formats.length, 1);
  assert.equal(JSON.stringify(result).includes("signature"), false);
  assert.equal(
    detector.selection({
      analysisId: result.analysisId,
      formatId: result.formats[0].formatId,
    }).playback.sourceType,
    "progressive",
  );
  assert.equal(
    detector.providerStatus().find(({ id }) => id === "tiktok").health.state,
    "healthy",
  );
  detector.captures.close();
  assert.throws(
    () =>
      detector.selection({
        analysisId: result.analysisId,
        formatId: result.formats[0].formatId,
      }),
    /expired/,
  );
});

test("captured HLS and DASH expose native adaptive formats without probing yt-dlp", async (t) => {
  const binPath = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-adaptive-tools-"),
  );
  t.after(() => fs.rm(binPath, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(binPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"),
    "test tool",
  );
  const detector = new MediaDetector({
    binPath,
    wrapper: {
      getFormats() {
        throw new Error("Adaptive social media must not use yt-dlp.");
      },
      availability() {
        throw new Error("Adaptive capture must not probe yt-dlp.");
      },
    },
  });
  const captures = [
    {
      postUrl: "https://www.instagram.com/reel/AbC123/",
      streamUrl:
        "https://scontent.cdninstagram.com/reel/master.m3u8?token=private",
      mimeType: "application/vnd.apple.mpegurl",
      sourceType: "hls",
      captureId: "123e4567-e89b-12d3-a456-426614174011",
    },
    {
      postUrl: "https://www.facebook.com/watch/?v=987654321098765",
      streamUrl: "https://video.xx.fbcdn.net/v/manifest.mpd?token=private",
      mimeType: "application/dash+xml",
      sourceType: "dash",
      captureId: "123e4567-e89b-12d3-a456-426614174012",
    },
  ];
  for (const capture of captures) {
    const accepted = detector.capture({
      captureBinding: "social-playback-v1",
      captureId: capture.captureId,
      postUrl: capture.postUrl,
      streamUrl: capture.streamUrl,
      mimeType: capture.mimeType,
      active: true,
      source: "chrome",
    });
    assert.equal(accepted.sourceType, capture.sourceType);
    const result = await detector.getFormats(capture.postUrl);
    assert.equal(result.tools.ytdlp, false);
    assert.equal(result.tools.ffmpeg, true);
    assert.equal(result.formats[0].requiresFfmpeg, true);
    assert.equal(result.formats[0].protocol, capture.sourceType);
    assert.equal(JSON.stringify(result).includes("token=private"), false);
    const selection = detector.selection({
      analysisId: result.analysisId,
      formatId: result.formats[0].formatId,
    });
    assert.equal(selection.playback.sourceType, capture.sourceType);
  }
});

test("in-process warm capture lookup is fast for TikTok, Instagram, and Facebook", async () => {
  const detector = new MediaDetector({
    wrapper: {
      getFormats() {
        throw new Error("Social format lookup must not invoke yt-dlp");
      },
      availability() {
        throw new Error("Social format lookup must not probe yt-dlp");
      },
    },
  });
  const cases = [
    {
      site: "tiktok",
      postUrl: "https://www.tiktok.com/@creator/video/7234567890123456789",
      streamUrl:
        "https://v16.tiktokcdn.com/7234567890123456789/video.mp4?token=temporary",
    },
    {
      site: "instagram",
      postUrl: "https://www.instagram.com/reel/AbC123/",
      streamUrl:
        "https://scontent.cdninstagram.com/reel/AbC123/video.mp4?token=temporary",
    },
    {
      site: "facebook",
      postUrl: "https://www.facebook.com/watch/?v=123456789012345",
      streamUrl:
        "https://video.xx.fbcdn.net/123456789012345/video.mp4?token=temporary",
    },
  ];
  const measurements = [];
  for (const entry of cases) {
    const samples = [];
    for (let sample = 0; sample < 7; sample++) {
      detector.capture({
        captureBinding: "social-playback-v1",
        captureId: require("node:crypto").randomUUID(),
        ...entry,
        mimeType: "video/mp4",
        width: 720,
        height: 1280,
        duration: 12,
        active: true,
        source: "local-fixture",
      });
      const startedAt = performance.now();
      const result = await detector.getFormats(entry.postUrl);
      samples.push(performance.now() - startedAt);
      assert.equal(result.formats.length, 1);
      assert.equal(result.formats[0].height, 1280);
      assert.equal(result.tools.ytdlp, false);
    }
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)];
    const maximum = samples.at(-1);
    assert.ok(
      maximum < 2000,
      `${entry.site} warmed capture exceeded two seconds: ${maximum.toFixed(1)} ms`,
    );
    measurements.push(
      `${entry.site}: median ${median.toFixed(1)} ms, max ${maximum.toFixed(1)} ms`,
    );
  }
  console.log(
    `Local in-process warm-capture lookup (7 samples/platform; not live network): ${measurements.join("; ")}`,
  );
  detector.captures.close();
});

test("a matching browser capture completes a TikTok analysis without yt-dlp", async () => {
  let extractionCalls = 0;
  const detector = new MediaDetector({
    wrapper: {
      getFormats() {
        extractionCalls++;
        throw new Error("Social URL entered yt-dlp");
      },
      availability() {
        extractionCalls++;
        throw new Error("Social URL entered yt-dlp");
      },
    },
  });
  const url = "https://www.tiktok.com/@creator/video/7234567890123456789";
  const analysis = detector.getFormats(url, { requestId: "late-capture" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(detector.captureWaiters.size, 1);
  const capture = {
    captureBinding: "tiktok-post-v1",
    url: "https://v16.tiktokcdn.com/clip.mp4",
    mimeType: "video/mp4",
    source: "helium",
  };
  detector.capture({
    ...capture,
    pageUrl: "https://www.tiktok.com/@other/video/7234567890123456790",
  });
  assert.equal(detector.captureWaiters.size, 1);
  detector.capture({ ...capture, pageUrl: url });
  assert.equal((await analysis).formats[0].formatId, "browser-playback");
  assert.equal(extractionCalls, 0);
  assert.equal(detector.captureWaiters.size, 0);
});

test("a Facebook browser capture completes an in-flight analysis", async () => {
  const detector = new MediaDetector({
    wrapper: {
      getFormats() {
        throw new Error("Social URL entered yt-dlp");
      },
      availability() {
        throw new Error("Social URL entered yt-dlp");
      },
    },
    captureWaitMs: 50,
  });
  const postUrl = "https://www.facebook.com/watch/?v=123456789012345";
  const analysis = detector.getFormats(postUrl);
  detector.capture({
    captureBinding: "social-playback-v1",
    captureId: "123e4567-e89b-12d3-a456-426614174001",
    postUrl,
    streamUrl: "https://video.xx.fbcdn.net/video.mp4",
    mimeType: "video/mp4",
    source: "helium",
    active: true,
  });
  const result = await analysis;
  assert.equal(result.formats[0].formatId, "browser-playback");
  assert.equal(detector.captureWaiters.size, 0);
  assert.equal(
    detector.providerStatus().find(({ id }) => id === "facebook").health.state,
    "healthy",
  );
});

test("social analysis without a capture fails quickly and never falls back to yt-dlp", async () => {
  let calls = 0;
  const detector = new MediaDetector({
    captureWaitMs: 15,
    wrapper: {
      getFormats() {
        calls++;
        throw new Error("Unexpected yt-dlp call");
      },
      getPlaylist() {
        calls++;
        throw new Error("Unexpected yt-dlp call");
      },
      availability() {
        calls++;
        throw new Error("Unexpected yt-dlp call");
      },
    },
  });
  for (const url of [
    "https://www.tiktok.com/@creator/video/7234567890123456789",
    "https://www.instagram.com/reel/AbC123/",
    "https://www.facebook.com/watch/?v=123456789012345",
  ]) {
    await assert.rejects(detector.getFormats(url), /No active browser capture/);
    await assert.rejects(detector.getPlaylist(url), /YouTube only/);
  }
  assert.equal(calls, 0);
  assert.equal(
    detector.providerStatus().find(({ id }) => id === "tiktok").health.state,
    "browser-session-required",
  );
});

test("unknown platforms never enter the YouTube extraction provider", async () => {
  let calls = 0;
  const detector = new MediaDetector({
    wrapper: {
      getFormats() {
        calls++;
        throw new Error("Unexpected yt-dlp call");
      },
      availability() {
        calls++;
        throw new Error("Unexpected yt-dlp call");
      },
    },
  });
  await assert.rejects(
    detector.getFormats("https://unsupported.example/watch/123456"),
    /no media provider/i,
  );
  assert.equal(calls, 0);
});

test("YouTube retains playlist extraction and youtu.be support", async () => {
  const calls = [];
  const detector = new MediaDetector({
    wrapper: {
      async getFormats(url) {
        calls.push(["formats", url]);
        return { title: "YouTube", formats: [] };
      },
      async getPlaylist(url) {
        calls.push(["playlist", url]);
        return { entries: [] };
      },
      async availability() {
        calls.push(["availability"]);
        return { ytdlp: true, ffmpeg: true };
      },
    },
  });
  await detector.getFormats("https://youtu.be/abcdefghijk");
  await detector.getPlaylist("https://www.youtube.com/playlist?list=PL123");
  assert.deepEqual(
    calls.map(([name]) => name),
    ["formats", "availability", "playlist"],
  );
});

test("ordered clip intake validates the entire batch before adding separate jobs and reports partial failures", async () => {
  const { MediaDetector } = require("./MediaDetector");
  const { queueMediaClips } = require("./queue-media-clips");
  const detector = new MediaDetector({ wrapper: {} });
  detector.analyses.set("clip-analysis", {
    createdAt: Date.now(),
    originalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    title: "Example",
    extractor: "YouTube",
    duration: 30,
    live: false,
    formats: [
      {
        formatId: "v",
        group: "video",
        hasVideo: true,
        ext: "mp4",
        filesize: 30000,
        quality: "720p",
        protocol: "https",
      },
    ],
    subtitles: [
      {
        id: "en",
        language: "en",
        name: "English",
        formats: ["vtt", "srt"],
        sources: {},
      },
    ],
  });
  const calls = [];
  const manager = {
    async addMedia(plan) {
      calls.push(plan);
      if (plan.media.segment.start === 10) throw new Error("Duplicate");
      return "clip-" + calls.length;
    },
  };
  const base = {
    analysisId: "clip-analysis",
    formatId: "v",
    queueId: "clips",
    priority: "high",
    exportOptions: { mode: "precise", container: "mp4" },
  };
  const valid = [
    { start: 20, end: 25 },
    { start: 10, end: 12 },
    { start: 1, end: 2 },
  ];
  for (const segments of [
    [],
    [valid[0], valid[0]],
    [valid[0], { start: 1, end: 40 }],
    [{ start: 0, end: 30 }],
    [{ start: "1", end: 2 }],
    Array.from({ length: 21 }, (_, i) => ({ start: i, end: i + 1 })),
  ])
    await assert.rejects(
      queueMediaClips(detector, manager, { ...base, segments }),
    );
  await assert.rejects(
    queueMediaClips(detector, manager, {
      ...base,
      segments: valid,
      subtitle: { languageId: "en", format: "txt" },
    }),
    /SRT or VTT/,
  );
  assert.equal(calls.length, 0);
  const results = await queueMediaClips(detector, manager, {
    ...base,
    segments: valid,
    subtitle: { languageId: "en", format: "vtt", allowWithoutCaptions: true },
  });
  assert.deepEqual(results, [
    { index: 0, ok: true, id: "clip-1" },
    { index: 1, ok: false, error: "Duplicate" },
    { index: 2, ok: true, id: "clip-3" },
  ]);
  assert.deepEqual(
    calls.map((plan) => plan.media.segment),
    valid,
  );
  assert.deepEqual(
    calls.map((plan) => plan.queueId),
    ["clips", "clips", "clips"],
  );
  assert.ok(
    calls.every(
      (plan) =>
        plan.media.segmentSubtitle.allowWithoutCaptions &&
        plan.media.requestedContainer === "mp4",
    ),
  );
});

test("provider readiness checks tools and live browser status without fabricating extraction results", async () => {
  let tools = { ytdlp: false, ffmpeg: false };
  const detector = new MediaDetector({
    wrapper: { availability: async () => tools },
  });
  try {
    const initial = await detector.checkProviderStatus();
    assert.equal(initial.length, 10);
    const find = (rows, id) => rows.find((row) => row.id === id);
    assert.equal(find(initial, "youtube").readiness.state, "tools-required");
    assert.equal(
      find(initial, "tiktok").readiness.state,
      "browser-session-required",
    );
    assert.equal(find(initial, "reddit").readiness.state, "tools-required");
    assert.equal(
      find(initial, "internet-archive").readiness.state,
      "checked-on-use",
    );
    assert.ok(
      initial.every(
        (row) =>
          row.health.state === "not-checked" && row.readiness.checkedAt > 0,
      ),
    );
    tools = { ytdlp: true, ffmpeg: true };
    detector.providers.recordSuccess("internet-archive");
    const current = await detector.checkProviderStatus({
      browserConnected: true,
    });
    assert.equal(find(current, "youtube").readiness.state, "tools-ready");
    assert.equal(find(current, "tiktok").readiness.state, "browser-connected");
    assert.equal(find(current, "reddit").readiness.state, "checked-on-use");
    assert.equal(find(current, "internet-archive").health.state, "healthy");
    assert.equal(find(current, "youtube").health.state, "not-checked");
  } finally {
    detector.captures.close();
  }
});
