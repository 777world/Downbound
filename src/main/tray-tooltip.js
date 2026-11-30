const ACTIVE = new Set(["connecting", "downloading", "processing"]);
const MAX_TOOLTIP_LENGTH = 127;

function formatSpeed(value) {
  const speed = Number(value);
  if (!Number.isFinite(speed) || speed <= 0) return "";
  if (speed >= 1024 * 1024) return `${(speed / (1024 * 1024)).toFixed(1)} MB/s`;
  if (speed >= 1024) return `${Math.round(speed / 1024)} KB/s`;
  return `${Math.round(speed)} B/s`;
}

function formatTrayTooltip(downloads = [], maxLength = MAX_TOOLTIP_LENGTH) {
  const active = (Array.isArray(downloads) ? downloads : []).filter((item) => ACTIVE.has(item?.status));
  if (!active.length) return "Downbound";
  const speed = formatSpeed(active.reduce((sum, item) => sum + (Number(item.speed) || 0), 0));
  const summary = `Downbound · ${active.length} active${speed ? ` · ${speed}` : ""}`;
  const details = active.slice(0, 3).map((item) => {
    const name = String(item.filename || item.title || "Download")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const status = item.status === "connecting"
      ? "Connecting"
      : item.status === "processing"
        ? "Finishing"
        : Number(item.totalSize) > 0
          ? `${Math.min(100, Math.max(0, Math.floor((Number(item.downloadedSize) || 0) * 100 / Number(item.totalSize))))}%`
          : "Downloading";
    const itemSpeed = item.status === "downloading" ? formatSpeed(item.speed) : "";
    return `${name} · ${status}${itemSpeed ? ` · ${itemSpeed}` : ""}`;
  });
  let result = [summary, ...details].join(" | ");
  const limit = Math.max(summary.length + 1, Math.min(MAX_TOOLTIP_LENGTH, Number(maxLength) || MAX_TOOLTIP_LENGTH));
  if (result.length > limit) result = result.slice(0, limit - 1).trimEnd() + "…";
  return result;
}

module.exports = { formatTrayTooltip, MAX_TOOLTIP_LENGTH };
