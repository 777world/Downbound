import test from "node:test";
import assert from "node:assert/strict";
import {
  transferStage,
  stageLabel,
  stageElapsedSeconds,
  processingStageProgress,
  mergeProgress,
  transferIndicators,
  DOWNLOAD_STALL_AFTER_MS,
  PROCESSING_STALL_AFTER_MS,
  SLOW_BYTES_PER_SECOND,
} from "./transfer-stage.mjs";

test("transfer stage falls back to the row status and torrent peer discovery", () => {
  assert.equal(transferStage({ status: "downloading", stage: "video" }), "video");
  assert.equal(transferStage({ status: "downloading", stage: "unknown" }), "downloading");
  assert.equal(transferStage({ status: "connecting", kind: "torrent" }), "peers");
  assert.equal(transferStage({ status: "processing", stage: "merging" }), "merging");
  assert.equal(transferStage({}), null);
});

test("stage labels translate the resolved lifecycle stage", () => {
  const calls = [];
  const t = (key) => {
    calls.push(key);
    return key;
  };
  assert.equal(stageLabel(t, { status: "processing", stage: "saving" }), "workflow.stage.saving");
  assert.equal(stageLabel(t, { status: "connecting", kind: "torrent" }), "workflow.stage.peers");
  assert.deepEqual(calls, ["workflow.stage.saving", "workflow.stage.peers"]);
});

test("stage elapsed prefers the stage timestamp and preserves static fallbacks", () => {
  assert.equal(stageElapsedSeconds({ stageStartedAt: 1000 }, 6000), 5);
  assert.equal(stageElapsedSeconds({ stageStartedAt: 2000 }, 1000), 0);
  assert.equal(stageElapsedSeconds({ stageElapsed: 7 }, 999999), 7);
  assert.equal(stageElapsedSeconds({ stageStartedAt: 0, stageElapsed: null }), null);
  assert.equal(stageElapsedSeconds({ stageStartedAt: "bad", stageElapsed: -1 }), null);
});

test("processing stage progress is measured, clamped and never invented", () => {
  assert.equal(processingStageProgress({ status: "processing", stageProgress: 42 }), 42);
  assert.equal(processingStageProgress({ status: "processing", stageProgress: 140 }), 100);
  assert.equal(processingStageProgress({ status: "processing", stageProgress: -5 }), 0);
  assert.equal(processingStageProgress({ status: "processing", stageProgress: null }), null);
  assert.equal(processingStageProgress({ status: "processing" }), null);
  assert.equal(processingStageProgress({ status: "downloading", stageProgress: 50 }), null);
});

test("merge activity only displays measured media time and output bytes", () => {
  const item = {
    status: "processing",
    stage: "merging",
    processedSeconds: 12.5,
    outputBytes: 2048,
  };
  assert.deepEqual(mergeProgress(item), {
    processedSeconds: 12.5,
    outputBytes: 2048,
  });
  assert.equal(mergeProgress({ ...item, processedSeconds: 0 }), null);
  assert.equal(mergeProgress({ ...item, outputBytes: null }), null);
  assert.equal(mergeProgress({ ...item, stage: "verifying" }), null);
  assert.equal(mergeProgress({ ...item, status: "downloading" }), null);
});

test("slow ongoing transfers are distinct from stalled transfers", () => {
  const now = 100000;
  const base = { status: "downloading", kind: "file", speed: SLOW_BYTES_PER_SECOND - 1, stageStartedAt: now - 20000, downloadedSize: 10 };
  const slow = transferIndicators(base, { now, lastActivity: now - 1000 });
  assert.equal(slow.slow, true);
  assert.equal(slow.stalled, false);
  const fast = transferIndicators({ ...base, speed: SLOW_BYTES_PER_SECOND * 4 }, { now, lastActivity: now - 1000 });
  assert.equal(fast.slow, false);
  const stalled = transferIndicators(base, {
    now,
    lastActivity: now - DOWNLOAD_STALL_AFTER_MS - 1,
  });
  assert.equal(stalled.stalled, true);
  assert.equal(stalled.slow, false, "a stalled transfer is not also labelled slow");
  const justStarted = transferIndicators(
    { ...base, stageStartedAt: now - 5000 },
    { now, lastActivity: now - 1000 },
  );
  assert.equal(justStarted.slow, false, "slow needs sustained low speed");
});

test("processing stalls only after its longer inactivity threshold", () => {
  const now = 100000;
  const item = { status: "processing", stage: "merging", stageProgress: null, stageStartedAt: now - 5000 };
  const active = transferIndicators(item, {
    now,
    lastActivity: now - PROCESSING_STALL_AFTER_MS + 1000,
  });
  assert.equal(active.processing, true);
  assert.equal(active.stalled, false);
  const stalled = transferIndicators(item, {
    now,
    lastActivity: now - PROCESSING_STALL_AFTER_MS - 1,
  });
  assert.equal(stalled.stalled, true);
  const advanced = transferIndicators(
    { ...item, stageProgress: 40 },
    { now: now + 1000, lastActivity: now },
  );
  assert.equal(advanced.stalled, false, "measured progress resets activity");
});

test("torrent rows without peers report the peer-discovery hint", () => {
  const item = { status: "connecting", kind: "torrent", peers: 0 };
  const none = transferIndicators(item, { now: 1000, lastActivity: 1000 });
  assert.equal(none.noPeers, true);
  assert.equal(none.stalled, false);
  const peers = transferIndicators({ ...item, status: "downloading", peers: 3 }, { now: 1000, lastActivity: 1000 });
  assert.equal(peers.noPeers, false);
  assert.deepEqual(transferIndicators({ status: "completed" }, { now: 1000, lastActivity: 0 }), {
    running: false,
    downloading: false,
    processing: false,
    slow: false,
    stalled: false,
    noPeers: false,
  });
});
