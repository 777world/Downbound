const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { MediaEngine } = require("../src/main/media/MediaEngine");
const { temporary } = require("./helpers");
const { mediaFixture } = require("./media-fixture");

test("media lifecycle reports distinct download, merge, verify and save stages", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-");
  const id = "lifecycle";
  const work = path.join(dir, "work");
  const out = path.join(dir, "out");
  const videoName = `Lifecycle [${id}].f137.mp4`;
  const audioName = `Lifecycle [${id}].f140.m4a`;
  const mergedName = `Lifecycle [${id}].mp4`;
  const workVideo = path.join(work, videoName);
  const workAudio = path.join(work, audioName);
  const merged = path.join(work, mergedName);
  const statuses = [];
  const progress = [];
  let engine;
  const wrapper = {
    binPath: dir,
    async download(options) {
      await fs.mkdir(work, { recursive: true });
      options.onProgress({
        filename: workVideo,
        downloaded_bytes: 50,
        total_bytes_estimate: 100,
        speed: 1000,
        status: "downloading",
      });
      assert.equal(engine.stage, "video");
      assert.equal(engine.status, "downloading");
      assert.equal(engine.tracks.size, 1);
      options.onProgress({
        filename: workVideo,
        downloaded_bytes: 100,
        total_bytes: 100,
        status: "finished",
      });
      options.onProgress({
        filename: workAudio,
        downloaded_bytes: 10,
        total_bytes: 30,
        speed: 500,
        status: "downloading",
      });
      assert.equal(engine.stage, "audio");
      assert.equal(engine.tracks.size, 2);
      options.onProgress({
        filename: workAudio,
        downloaded_bytes: 30,
        total_bytes: 30,
        status: "finished",
      });
      assert.equal(engine.stage, "preparing");
      assert.ok(
        !statuses.some((entry) => entry.status === "processing"),
        "processing must not begin while streams download",
      );
      options.onPostprocess({ postprocessor: "Merger", status: "started" });
      assert.equal(engine.status, "processing");
      assert.equal(engine.stage, "merging");
      options.onMergeProgress({
        outTimeUs: 2_000_000,
        totalSize: 1024,
        speed: "1x",
        done: false,
      });
      const mergingProgress = progress.find(
        (entry) => entry.stage === "merging" && entry.stageProgress === 20,
      );
      assert.ok(
        mergingProgress,
        "measured merge progress maps to a real percentage",
      );
      assert.equal(mergingProgress.speed, 0);
      assert.equal(mergingProgress.eta, null);
      assert.equal(mergingProgress.phase, null);
      assert.equal(mergingProgress.processedSeconds, 2);
      assert.equal(mergingProgress.outputBytes, 1024);
      assert.ok(mergingProgress.stageStartedAt > 0);
      assert.ok(mergingProgress.stageElapsed >= 0);
      options.onPostprocess({ postprocessor: "Merger", status: "finished" });
      await fs.writeFile(workVideo, "video stream bytes");
      await fs.writeFile(workAudio, "audio stream bytes");
      await fs.writeFile(merged, "merged output bytes");
      options.onFile(merged);
    },
  };
  engine = new MediaEngine(
    {
      id,
      url: "https://example.test/watch",
      savePath: out,
      tempPath: work,
      timeout: 30000,
      media: {
        title: "Lifecycle",
        duration: 10,
        formatId: "137",
        audioFormatId: "140",
        mergeAudio: true,
      },
    },
    wrapper,
    {
      validateOutput: async () => ({
        hasVideo: true,
        hasAudio: true,
        duration: 3,
      }),
    },
  );
  engine.on("status", (_id, status, data) => {
    statuses.push({ status, ...data });
  });
  engine.on("progress", (_id, data) => {
    progress.push(data);
  });
  let failure;
  engine.on("error", (_id, error) => {
    failure = error;
  });
  await engine.start();
  assert.equal(failure, undefined, failure?.message);
  assert.equal(engine.status, "completed");
  const stages = [];
  for (const entry of [...statuses, ...progress]) {
    if (entry.stage && stages.at(-1) !== entry.stage) stages.push(entry.stage);
  }
  assert.equal(statuses[0].status, "connecting");
  assert.equal(statuses[0].stage, "analyzing");
  for (const stage of [
    "analyzing",
    "video",
    "audio",
    "preparing",
    "merging",
    "finalizing",
    "verifying",
    "saving",
    "completed",
  ])
    assert.ok(
      stages.includes(stage),
      `missing lifecycle stage ${stage}: ${stages.join(", ")}`,
    );
  const processingEntries = [
    ...statuses.filter((entry) => entry.status === "processing"),
    ...progress.filter(
      (entry) =>
        entry.stageProgress !== undefined && engine.status === "completed",
    ),
  ];
  for (const entry of statuses.filter(
    (entry) => entry.status === "processing",
  )) {
    assert.equal(entry.speed, 0);
    assert.equal(entry.eta, null);
  }
  for (const entry of progress.filter(
    (entry) => entry.stage === "merging" || entry.stage === "saving",
  )) {
    assert.equal(entry.speed, 0);
    assert.equal(entry.eta, null);
  }
  assert.equal(engine.tracks.size, 2);
  assert.deepEqual(
    [...engine.tracks.values()].map((track) => track.role).sort(),
    ["audio", "video"],
  );
  const completed = statuses
    .filter((entry) => entry.status === "completed")
    .at(-1);
  assert.equal(completed.stage, "completed");
  assert.equal(completed.stageProgress, 100);
  assert.equal(completed.speed, 0);
  assert.equal(completed.eta, null);
  assert.equal(
    (await fs.stat(path.join(out, "Lifecycle.mp4"))).size,
    "merged output bytes".length,
  );
  await assert.rejects(fs.access(work));
});

test("merge progress without a measured duration stays indeterminate", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-indeterminate-");
  const id = "indeterminate";
  const work = path.join(dir, "work");
  const out = path.join(dir, "out");
  const merged = path.join(work, `Indeterminate [${id}].mp4`);
  const progress = [];
  let engine;
  const wrapper = {
    async download(options) {
      await fs.mkdir(work, { recursive: true });
      options.onProgress({
        filename: `Indeterminate [${id}].f137.mp4`,
        downloaded_bytes: 10,
        total_bytes: 10,
        status: "finished",
      });
      options.onProgress({
        filename: `Indeterminate [${id}].f140.m4a`,
        downloaded_bytes: 5,
        total_bytes: 5,
        status: "finished",
      });
      options.onPostprocess({ postprocessor: "Merger", status: "started" });
      options.onMergeProgress({
        outTimeUs: 1_000_000,
        totalSize: 100,
        done: false,
      });
      options.onPostprocess({ postprocessor: "Merger", status: "finished" });
      await fs.writeFile(merged, "merged");
      options.onFile(merged);
    },
  };
  engine = new MediaEngine(
    {
      id,
      url: "https://example.test/watch",
      savePath: out,
      tempPath: work,
      media: { title: "Indeterminate", formatId: "137", mergeAudio: true },
    },
    wrapper,
    { validateOutput: async () => ({ hasVideo: true }) },
  );
  engine.on("progress", (_id, data) => progress.push(data));
  engine.on("error", () => {});
  await engine.start();
  assert.equal(engine.status, "completed");
  const measured = progress.filter(
    (entry) => entry.stage === "merging" && entry.stageProgress !== 100,
  );
  assert.ok(measured.length > 0);
  for (const entry of measured) assert.equal(entry.stageProgress, null);
  const finished = progress.filter(
    (entry) => entry.stage === "merging" && entry.stageProgress === 100,
  );
  assert.ok(
    finished.length >= 1,
    "completed merger reports 100 only after finishing",
  );
});

test("repeated progress for a filename without a format identifier keeps its stream role", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-role-");
  const id = "role-regression";
  const work = path.join(dir, "work");
  const out = path.join(dir, "out");
  const merged = path.join(work, `Clip [${id}].mp4`);
  const statuses = [];
  let engine;
  const wrapper = {
    async download(options) {
      await fs.mkdir(work, { recursive: true });
      const videoName = `Clip [${id}].mp4`;
      options.onProgress({
        filename: videoName,
        downloaded_bytes: 10,
        total_bytes: 50,
        speed: 100,
        status: "downloading",
      });
      assert.equal(engine.tracks.size, 1);
      assert.equal(engine.tracks.get("video").role, "video");
      assert.equal(engine.stage, "video");
      options.onProgress({
        filename: videoName,
        downloaded_bytes: 20,
        total_bytes: 50,
        speed: 100,
        status: "downloading",
      });
      assert.equal(
        engine.tracks.size,
        1,
        "a repeated record for the video file must not create an audio track",
      );
      assert.equal(engine.tracks.get("video").role, "video");
      assert.equal(engine.stage, "video");
      assert.equal(statuses.at(-1).stage, "video");
      options.onProgress({
        filename: `Clip [${id}].f140.m4a`,
        downloaded_bytes: 30,
        total_bytes: 30,
        status: "finished",
      });
      assert.equal(engine.tracks.size, 2);
      assert.equal(engine.tracks.get("audio").role, "audio");
      assert.equal(engine.stage, "audio");
      options.onProgress({
        filename: videoName,
        downloaded_bytes: 50,
        total_bytes: 50,
        status: "finished",
      });
      assert.equal(engine.tracks.size, 2);
      assert.equal(engine.stage, "preparing");
      options.onPostprocess({ postprocessor: "Merger", status: "started" });
      options.onPostprocess({ postprocessor: "Merger", status: "finished" });
      await fs.writeFile(merged, "merged output");
      options.onFile(merged);
    },
  };
  engine = new MediaEngine(
    {
      id,
      url: "https://example.test/watch",
      savePath: out,
      tempPath: work,
      timeout: 30000,
      media: {
        title: "Clip",
        formatId: "137",
        audioFormatId: "140",
        mergeAudio: true,
        estimatedTotalSize: 200,
        estimatedSizeApproximate: true,
      },
    },
    wrapper,
    { validateOutput: async () => ({ hasVideo: true, hasAudio: true }) },
  );
  engine.on("status", (_id, status, data) =>
    statuses.push({ status, ...data }),
  );
  engine.on("error", (_id, error) => {
    throw error;
  });
  await engine.start();
  assert.equal(engine.status, "completed");
  assert.equal(
    await fs.readFile(path.join(out, "Clip.mp4"), "utf8"),
    "merged output",
  );
});

test("adaptive totals reconcile per-track estimates into finished exact sizes", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-totals-");
  const id = "totals";
  const work = path.join(dir, "work");
  const out = path.join(dir, "out");
  const merged = path.join(work, `Totals [${id}].mp4`);
  const progress = [];
  let engine;
  const wrapper = {
    async download(options) {
      await fs.mkdir(work, { recursive: true });
      options.onProgress({
        filename: `Totals [${id}].f137.mp4`,
        downloaded_bytes: 80,
        total_bytes_estimate: 100,
        status: "downloading",
      });
      options.onProgress({
        filename: `Totals [${id}].f137.mp4`,
        downloaded_bytes: 120,
        total_bytes: 130,
        status: "finished",
      });
      options.onProgress({
        filename: `Totals [${id}].f140.m4a`,
        downloaded_bytes: 10,
        total_bytes: 30,
        status: "downloading",
      });
      assert.equal(engine.tracks.size, 2);
      const live = progress.at(-1);
      assert.equal(
        live.totalSize,
        160,
        "exact track sizes replace the initial estimate",
      );
      assert.equal(live.downloadedSize, 130);
      assert.equal(live.approximateSize, true);
      options.onProgress({
        filename: `Totals [${id}].f140.m4a`,
        downloaded_bytes: 30,
        total_bytes: 30,
        status: "finished",
      });
      assert.equal(progress.at(-1).totalSize, 160);
      assert.equal(progress.at(-1).downloadedSize, 150);
      assert.equal(engine.stage, "preparing");
      options.onPostprocess({ postprocessor: "Merger", status: "started" });
      options.onPostprocess({ postprocessor: "Merger", status: "finished" });
      await fs.writeFile(merged, "merged output");
      options.onFile(merged);
    },
  };
  engine = new MediaEngine(
    {
      id,
      url: "https://example.test/watch",
      savePath: out,
      tempPath: work,
      timeout: 30000,
      media: {
        title: "Totals",
        formatId: "137",
        audioFormatId: "140",
        mergeAudio: true,
        estimatedTotalSize: 400,
        estimatedSizeApproximate: true,
      },
    },
    wrapper,
    { validateOutput: async () => ({ hasVideo: true, hasAudio: true }) },
  );
  engine.on("progress", (_id, data) => progress.push(data));
  engine.on("error", (_id, error) => {
    throw error;
  });
  await engine.start();
  assert.equal(engine.status, "completed");
});

test("publish reports throttled saving progress without overwriting an existing target", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-publish-");
  const id = "publish";
  const out = path.join(dir, "out");
  await fs.mkdir(out, { recursive: true });
  const source = path.join(dir, "source.mp4");
  const target = path.join(out, "Published.mp4");
  const bytes = Buffer.alloc(128 * 1024, 7);
  await fs.writeFile(source, bytes);
  const engine = new MediaEngine(
    { id, url: "https://example.test/watch", savePath: out },
    undefined,
  );
  const progress = [];
  engine.on("progress", (_id, data) => progress.push(data));
  engine.setStage("saving", { stageProgress: 0 });
  await engine.publish(source, target);
  assert.deepEqual(await fs.readFile(target), bytes);
  await assert.rejects(fs.access(source), { code: "ENOENT" });
  assert.ok(progress.length >= 1);
  for (const entry of progress) {
    assert.equal(entry.stage, "saving");
    assert.ok(entry.stageProgress > 0 && entry.stageProgress <= 99);
    assert.equal(entry.speed, 0);
    assert.equal(entry.eta, null);
    assert.equal(entry.phase, null);
  }
  // An existing destination is never overwritten, and a failed publish keeps
  // the verified source available for recovery.
  const replacement = path.join(dir, "replacement.mp4");
  await fs.writeFile(replacement, "candidate");
  await fs.writeFile(target, "existing");
  await engine.publish(replacement, target).then(
    () => assert.fail("publish must not overwrite an existing target"),
    (error) => assert.equal(error.code, "EEXIST"),
  );
  assert.equal(await fs.readFile(target, "utf8"), "existing");
  assert.equal(await fs.readFile(replacement, "utf8"), "candidate");
});

test("cross-volume media publication skips a redundant source flush and flushes the copied output", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-cross-volume-");
  const out = path.join(dir, "out");
  await fs.mkdir(out, { recursive: true });
  const source = path.join(dir, "source.mp4");
  const target = path.join(out, "Published.mp4");
  const bytes = Buffer.alloc(256 * 1024, 9);
  await fs.writeFile(source, bytes);

  const engine = new MediaEngine(
    { id: "cross-volume", url: "https://example.test/watch", savePath: out },
    undefined,
  );
  const stat = fs.stat.bind(fs);
  const open = fs.open.bind(fs);
  let sourceFlushes = 0;
  let outputFlushes = 0;
  t.mock.method(fs, "stat", async (file, ...args) => {
    if (file === dir) return { dev: 1 };
    if (file === out) return { dev: 2 };
    return stat(file, ...args);
  });
  t.mock.method(fs, "link", async () => {
    throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
  });
  t.mock.method(fs, "open", async (file, ...args) => {
    if (file === source && args[0] === "r+") sourceFlushes++;
    const handle = await open(file, ...args);
    if (file === target && args[0] === "wx") {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        outputFlushes++;
        return sync();
      };
    }
    return handle;
  });

  await engine.publish(source, target);
  assert.equal(sourceFlushes, 0);
  assert.equal(outputFlushes, 1);
  assert.deepEqual(await fs.readFile(target), bytes);
  await assert.rejects(fs.access(source), { code: "ENOENT" });
});

test("post-process failure preserves downloaded streams for recovery", async (t) => {
  const dir = await temporary(t, "downbound-lifecycle-failure-");
  const id = "failure";
  const work = path.join(dir, "work");
  const out = path.join(dir, "out");
  const videoName = `Failure [${id}].f137.mp4`;
  const audioName = `Failure [${id}].f140.m4a`;
  const wrapper = {
    async download(options) {
      await fs.mkdir(work, { recursive: true });
      await fs.writeFile(path.join(work, videoName), "video stream bytes");
      await fs.writeFile(path.join(work, audioName), "audio stream bytes");
      options.onProgress({
        filename: path.join(work, videoName),
        downloaded_bytes: 18,
        total_bytes: 18,
        status: "finished",
      });
      options.onProgress({
        filename: path.join(work, audioName),
        downloaded_bytes: 18,
        total_bytes: 18,
        status: "finished",
      });
      options.onPostprocess({ postprocessor: "Merger", status: "started" });
      throw new Error("FFmpeg merge failed");
    },
  };
  const engine = new MediaEngine(
    {
      id,
      url: "https://example.test/watch",
      savePath: out,
      tempPath: work,
      media: { title: "Failure", formatId: "137", mergeAudio: true },
    },
    wrapper,
    { validateOutput: async () => ({}) },
  );
  let failure;
  const statuses = [];
  engine.on("error", (_id, error) => {
    failure = error;
  });
  engine.on("status", (_id, status) => statuses.push(status));
  await engine.start();
  assert.match(failure.message, /FFmpeg merge failed/);
  assert.equal(engine.status, "failed");
  assert.equal(statuses.at(-1), "failed");
  assert.equal(
    await fs.readFile(path.join(work, videoName), "utf8"),
    "video stream bytes",
  );
  assert.equal(
    await fs.readFile(path.join(work, audioName), "utf8"),
    "audio stream bytes",
  );
});

test(
  "REAL adaptive merge exposes processing stages after stream downloads",
  { timeout: 45000 },
  async (t) => {
    const fixture = await mediaFixture(t);
    if (!fixture) return;
    const { wrapper, server, dir } = fixture;
    const info = await wrapper.getFormats(`${server.url}/adaptive.mpd`);
    const format = info.formats.find((f) => f.mergeAudio);
    assert.ok(format);
    const engine = new MediaEngine(
      {
        id: "real-adaptive-stages",
        url: `${server.url}/adaptive.mpd`,
        savePath: path.join(dir, "out"),
        media: {
          title: "Adaptive stages",
          formatId: format.formatId,
          mergeAudio: true,
        },
        timeout: 30000,
      },
      wrapper,
    );
    const statuses = [];
    const progress = [];
    let failure;
    engine.on("status", (_id, status, data) =>
      statuses.push({ status, ...data }),
    );
    engine.on("progress", (_id, data) => progress.push(data));
    engine.on("error", (_id, error) => (failure = error));
    await engine.start();
    assert.equal(failure, undefined, failure?.message);
    assert.equal(engine.status, "completed");
    const stages = [...statuses, ...progress]
      .map((entry) => entry.stage)
      .filter(Boolean);
    for (const stage of [
      "analyzing",
      "merging",
      "verifying",
      "saving",
      "completed",
    ])
      assert.ok(
        stages.includes(stage),
        `missing stage ${stage}: ${[...new Set(stages)].join(", ")}`,
      );
    const firstProcessing = statuses.findIndex(
      (entry) => entry.status === "processing" && entry.stage === "merging",
    );
    assert.ok(firstProcessing > 0, "merge must start only after downloading");
    assert.equal(statuses[firstProcessing].stageProgress, null);
    assert.ok(
      statuses
        .slice(0, firstProcessing)
        .every((entry) => entry.status !== "processing"),
      "no processing status before merger starts",
    );
    assert.ok(
      progress
        .filter((entry) => entry.stage === "merging")
        .every((entry) => entry.speed === 0 && entry.eta === null),
    );
  },
);
