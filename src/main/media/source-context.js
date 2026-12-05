"use strict";
// Minimal, validated provenance for a universal adaptive format: the episode
// page and the player page Downbound actually analyzed, the selected server
// and the media origin. It never contains headers, cookies or fragments.
const { validatePublicUrl } = require("../engine/public-transfer-policy");
const POLICY = "universal-public";
const KEYS = ["pageUrl", "playerUrl", "mediaOrigin", "server"];

function cleanUrl(value) {
  if (typeof value !== "string" || !value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    // Fragments and query strings (which may hold tokens) are never kept;
    // the referrer only ever needs the origin.
    url.hash = "";
    url.search = "";
    if (url.username || url.password) return null;
    return validatePublicUrl(url.href, POLICY);
  } catch { return null; }
}
function createSourceContext({ pageUrl, playerUrl, mediaUrl, server } = {}) {
  const page = cleanUrl(pageUrl), media = cleanUrl(mediaUrl);
  if (!page || !media) return null;
  const player = cleanUrl(playerUrl);
  const label = typeof server === "string" ? server.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 60) : "";
  return Object.freeze({ pageUrl: page, playerUrl: player, mediaOrigin: new URL(media).origin, server: label || null });
}
// Strict re-validation at every trust boundary (queue, worker, engine).
function validateSourceContext(value, mediaUrl) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((k) => !KEYS.includes(k)))
    throw Error("Invalid media source context.");
  const ctx = createSourceContext({ pageUrl: value.pageUrl, playerUrl: value.playerUrl, mediaUrl, server: value.server ?? undefined });
  if (!ctx || ctx.pageUrl !== value.pageUrl || (value.playerUrl != null && ctx.playerUrl !== value.playerUrl) ||
      value.mediaOrigin !== ctx.mediaOrigin || (value.server != null && ctx.server !== value.server))
    throw Error("Invalid media source context.");
  return ctx;
}
// Referer is the player page origin, and only if a player page is known.
function refererFor(ctx) {
  return ctx?.playerUrl ? new URL(ctx.playerUrl).origin + "/" : undefined;
}
// Only playback objects built in-process from a stored analysis may carry a
// context; selections arriving from the browser or IPC are never marked.
// The mark is on the context object itself so it survives the router hop
// but not JSON (IPC, remote control, extension messages).
const analysed = new WeakSet();
function markAnalysedPlayback(playback) { if (playback?.sourceContext) analysed.add(playback.sourceContext); return playback; }
function analysedContext(playback) {
  return playback?.sourceContext && analysed.has(playback.sourceContext) ? playback.sourceContext : undefined;
}
function isAnalysedContext(value) { return !!value && typeof value === "object" && analysed.has(value); }
module.exports = { createSourceContext, validateSourceContext, refererFor, markAnalysedPlayback, analysedContext, isAnalysedContext };
