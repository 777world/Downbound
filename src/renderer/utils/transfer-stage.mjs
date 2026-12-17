// Shared lifecycle-stage helpers for download rows, details and panels.
// Unknown or older records fall back to the transfer status so existing
// labels keep working.
const KNOWN_STAGES = new Set([
  "analyzing",
  "video",
  "audio",
  "media",
  "segment",
  "preparing",
  "merging",
  "remuxing",
  "finalizing",
  "saving",
  "trimming",
  "subtitles",
  "verifying",
  "completed",
  "metadata",
  "publishing",
  "seeding",
  "peers",
]);

export const DOWNLOAD_STALL_AFTER_MS = 45000;
export const PROCESSING_STALL_AFTER_MS = 60000;
export const SLOW_AFTER_SECONDS = 15;
export const SLOW_BYTES_PER_SECOND = 64 * 1024;

export function transferStage(item) {
  const stage = item?.stage;
  if (typeof stage === "string" && KNOWN_STAGES.has(stage)) return stage;
  if (item?.status === "connecting" && item?.kind === "torrent")
    return "peers";
  return item?.status || null;
}

export function stageLabel(t, item) {
  const stage = transferStage(item);
  return stage ? t(`workflow.stage.${stage}`) : "";
}

// Elapsed time is derived from the stage start timestamp when available so
// the displayed timer keeps running between progress updates. Older records
// only carry a static elapsed value from the last update.
export function stageElapsedSeconds(item, now = Date.now()) {
  const started = Number(item?.stageStartedAt);
  if (Number.isFinite(started) && started > 0)
    return Math.max(0, (now - started) / 1000);
  const rawElapsed = item?.stageElapsed;
  if (rawElapsed === null || rawElapsed === undefined || rawElapsed === "")
    return null;
  const elapsed = Number(rawElapsed);
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
}

export function processingStageProgress(item) {
  if (item?.status !== "processing") return null;
  const value = Number(item?.stageProgress);
  if (item?.stageProgress === null || item?.stageProgress === undefined)
    return null;
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
}

export function mergeProgress(item) {
  if (item?.status !== "processing" || transferStage(item) !== "merging")
    return null;
  const processedSeconds = Number(item.processedSeconds);
  const outputBytes = Number(item.outputBytes);
  if (
    !Number.isFinite(processedSeconds) ||
    processedSeconds <= 0 ||
    !Number.isFinite(outputBytes) ||
    outputBytes <= 0
  )
    return null;
  return { processedSeconds, outputBytes };
}

// Slow and stalled are distinct states: a transfer that still receives data
// is slow, while a stalled transfer has had no measurable activity for the
// threshold. Processing progress kept indeterminate still counts as activity
// each time its stage changes, and measured merge progress resets it as the
// percentage advances.
export function transferIndicators(
  item,
  { now = Date.now(), lastActivity = now } = {},
) {
  const status = item?.status;
  const running = ["connecting", "downloading", "processing"].includes(status);
  if (!running)
    return {
      running: false,
      downloading: false,
      processing: false,
      slow: false,
      stalled: false,
      noPeers: false,
    };
  const downloading = status === "downloading";
  const processing = status === "processing";
  const stalled =
    now - lastActivity >
    (processing ? PROCESSING_STALL_AFTER_MS : DOWNLOAD_STALL_AFTER_MS);
  const noPeers = item.kind === "torrent" && !(item.peers > 0);
  const slow =
    downloading &&
    !stalled &&
    Number(item.speed) > 0 &&
    Number(item.speed) < SLOW_BYTES_PER_SECOND &&
    (stageElapsedSeconds(item, now) ?? 0) >= SLOW_AFTER_SECONDS;
  return { running, downloading, processing, slow, stalled, noPeers };
}
