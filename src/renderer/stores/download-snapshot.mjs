// IPC returns fresh structured-cloned records even when nothing changed.
// Reuse equal records so memoized download rows retain their identity.
function equal(a, b, depth = 0) {
  if (Object.is(a, b)) return true;
  if (depth >= 12 || !a || !b || typeof a !== "object" || typeof b !== "object")
    return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (!Array.isArray(a) && Object.getPrototypeOf(a) !== Object.prototype)
    return false;
  if (Array.isArray(a) && a.length !== b.length) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key], depth + 1));
}

const ACTIVE = new Set(["connecting", "downloading", "processing"]);
// Processing phases report stage timing instead of transfer speed or ETA.
// Speed, ETA and the previous transfer's phase are deliberately ignored so a
// finished download's last reading can never reappear while the output is
// merged, verified or saved. Other live fields (stage timing, merge counters,
// seeding peers and upload speed) stay current.
const PROCESSING_IGNORED = new Set(["speed", "eta", "phase"]);

// Merge a live progress record into a download row. A progress record from a
// different stage or status is ignored: the row's persisted lifecycle fields
// are authoritative, and a late progress batch cannot restore stale speed,
// ETA, percentage or stage information.
export function mergeLiveProgress(item, progress) {
  if (!item || !progress) return item;
  const status = item.status;
  if (!ACTIVE.has(status)) return item;
  const sameStage =
    !progress.stage || !item.stage || progress.stage === item.stage;
  if (!sameStage) return item;
  const processing = status === "processing";
  let next = null;
  for (const key of Object.keys(progress)) {
    if (processing && PROCESSING_IGNORED.has(key)) continue;
    if (!next) next = { ...item };
    // defineProperty keeps prototype-like progress keys as ordinary data.
    Object.defineProperty(next, key, {
      value: progress[key],
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return next || item;
}

export function reconcileDownloadSnapshot(state, incoming) {
  let changed = state.downloads.length !== incoming.length;
  const downloads = incoming.map((item, index) => {
    const previous = state.downloadsById.get(item.id);
    const next = equal(previous, item) ? previous : item;
    if (state.downloads[index] !== next) changed = true;
    return next;
  });
  const downloadsById = changed
    ? new Map(downloads.map(item => [item.id, item]))
    : state.downloadsById;
  const entries = Object.entries(state.progressById);
  const retained = entries.filter(
    ([id]) => ACTIVE.has(downloadsById.get(id)?.status),
  );
  const progressChanged = retained.length !== entries.length;
  if (!changed && !progressChanged) return state;
  return {
    downloads: changed ? downloads : state.downloads,
    downloadsById,
    progressById: progressChanged ? Object.fromEntries(retained) : state.progressById,
  };
}
