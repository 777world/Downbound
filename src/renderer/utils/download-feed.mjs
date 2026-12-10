// Suppress background list rendering without suppressing transfer activity.
// Main-process snapshots remain authoritative and a foreground refresh repairs
// missed events. A newer live snapshot invalidates an older in-flight read.
export function createDownloadFeed({ visible, fetchRows, replaceRows, updateRows, onError }) {
  let revision = 0, disposed = false, pending = null, refreshAgain = false;
  let wasVisible = visible();
  const allowed = () => !disposed && visible();
  function snapshot(rows) {
    revision++;
    if (allowed()) replaceRows(rows);
  }
  function progress(updates) {
    if (allowed()) updateRows(updates);
  }
  function refresh() {
    if (!allowed()) return Promise.resolve();
    if (pending) { refreshAgain = true; return pending; }
    const start = revision;
    pending = Promise.resolve().then(fetchRows).then(rows => {
      if (allowed() && revision === start) replaceRows(rows);
    }).catch(error => { if (allowed()) onError(error); }).finally(() => {
      pending = null;
      if (refreshAgain) {
        refreshAgain = false;
        if (allowed()) refresh();
      }
    });
    return pending;
  }
  function visibilityChanged() {
    const now = allowed();
    if (!now) revision++;
    if (now && !wasVisible) refresh();
    else if (now && !pending) refresh();
    wasVisible = now;
  }
  return { snapshot, progress, refresh, visibilityChanged,
    dispose() { disposed = true; revision++; refreshAgain = false; } };
}
