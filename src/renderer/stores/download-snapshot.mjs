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
