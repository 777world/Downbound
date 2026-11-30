"use strict";

const { sanitizeFilename } = require("../engine/utils");
const fs = require("node:fs/promises");
const MAX_ITEMS = 20;
const MAX_BYTES = 4 * 1024 * 1024;

function metadataRecord(analysis) {
  const text = (value, max) => typeof value === "string" ? value.slice(0, max) : "";
  const list = value => Array.isArray(value) ? value.slice(0, 500) : [];
  let sourceOrigin = null;
  try {
    const source = new URL(analysis.originalUrl);
    if (["http:", "https:"].includes(source.protocol)) sourceOrigin = source.origin;
  } catch {}
  return {
    schemaVersion: 1,
    title: text(analysis.title, 1000),
    description: text(analysis.description, 100000),
    tags: list(analysis.tags).map(tag => text(tag, 500)).filter(Boolean),
    extractor: text(analysis.extractor, 200),
    durationSeconds: Number.isFinite(analysis.duration) && analysis.duration >= 0 ? analysis.duration : null,
    sourceOrigin,
    formats: list(analysis.formats).map(format => ({
      extension: text(format?.ext, 20), quality: text(format?.quality, 200),
    })),
    subtitles: list(analysis.subtitles).map(track => ({
      language: text(track?.language, 80), name: text(track?.name, 200),
      automatic: track?.automatic === true,
    })),
  };
}

function recentMetadata(detector) {
  const entries = [];
  for (const [id] of detector.analyses || []) {
    try {
      const data = metadataRecord(detector.analysis(id));
      entries.push({ analysisId: id, title: data.title, extractor: data.extractor });
    } catch { /* Expired analyses are not selectable. */ }
  }
  return entries.slice(-MAX_ITEMS).reverse();
}

async function saveMetadata(detector, desktop, ids, batch = false) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_ITEMS ||
      ids.some(id => typeof id !== "string" || !id.length || id.length > 128) ||
      new Set(ids).size !== ids.length)
    throw new Error("Choose between 1 and 20 distinct recent media analyses.");
  // Validate every record before showing a save dialog. Never silently omit an expired item.
  const records = ids.map(id => metadataRecord(detector.analysis(id)));
  const data = batch ? { schemaVersion: 1, items: records } : records[0];
  const contents = JSON.stringify(data, null, 2) + "\n";
  if (Buffer.byteLength(contents, "utf8") > MAX_BYTES)
    throw new Error("The metadata export exceeds the 4 MiB limit. Choose fewer items.");
  const defaultPath = batch ? "Downbound-batch.metadata.json" :
    sanitizeFilename(records[0].title.slice(0, 100) || "Downbound") + ".metadata.json";
  const result = await desktop.dialog.showSaveDialog(desktop.mainWindow(), {
    defaultPath, filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePath) return false;
  await fs.writeFile(result.filePath, contents, { encoding: "utf8", mode: 0o600 });
  return true;
}

module.exports = { metadataRecord, recentMetadata, saveMetadata };
