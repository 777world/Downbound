"use strict";
const { validateUrl } = require("./utils");

function mirrorPlan(url, input) {
  if (input.mirrorUrls === undefined && input.expectedSha256 === undefined) return null;
  if (input.kind !== "file" || input.networkPolicy !== undefined || input.privateSession ||
      input.playbackUrl || input.playbackRequired || input.playbackSourceType || input.browserPayloadFile || input.browserPayloadPath ||
      input.browserTransferId || input.browserSource || input.browserPage ||
      input.sessionHeaders || input.sessionRequired || input.media || Object.keys(input.headers || {}).length)
    throw new Error("Mirrors require an ordinary direct file without browser credentials.");
  if (!Array.isArray(input.mirrorUrls) || input.mirrorUrls.length < 1 || input.mirrorUrls.length > 8 ||
      typeof input.expectedSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(input.expectedSha256))
    throw new Error("Provide 1–8 alternate file URLs and a trusted SHA-256 checksum.");
  if (typeof url !== "string" || url.length > 4096) throw new Error("Invalid primary URL.");
  const primary = new URL(validateUrl(url));
  const urls = [primary.href, ...input.mirrorUrls.map(value => {
    if (typeof value !== "string" || value.length > 4096) throw new Error("Invalid mirror URL.");
    return validateUrl(value);
  })];
  for (const value of urls) {
    const parsed = new URL(value);
    if (parsed.search || parsed.hash || parsed.username || parsed.password ||
        (primary.protocol === "https:" && parsed.protocol !== "https:"))
      throw new Error("Mirror URLs cannot contain query strings, credentials, fragments or HTTPS downgrades.");
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Mirrors require HTTP or HTTPS.");
    if (["mega.nz", "mega.co.nz"].includes(parsed.hostname) && /^\/(?:file|folder)\//.test(parsed.pathname)) throw new Error("MEGA shares are not ordinary direct file mirrors.");
  }
  if (new Set(urls).size !== urls.length) throw new Error("Mirror URLs must be distinct.");
  return { mirrorUrls: urls.slice(1), expectedSha256: input.expectedSha256.toLowerCase(), mirrorIndex: 0 };
}

function nextMirror(item, error) {
  if (!Array.isArray(item.mirrorUrls) || !/^[a-f0-9]{64}$/.test(item.expectedSha256 || "") ||
      !Number.isInteger(item.mirrorIndex) || item.mirrorIndex < 0 ||
      item.mirrorIndex >= item.mirrorUrls.length || !error) return false;
  if (["AUTH_REQUIRED", "SITE_BLOCKED", "SOURCE_PAGE"].includes(error.code) ||
      [401, 403, 429].includes(error.statusCode) || Number(error.retryAfterMs) > 0) return false;
  if (!(error.retryable || [404, 410].includes(error.statusCode) ||
      ["CHECKSUM_MISMATCH", "SOURCE_CHANGED"].includes(error.code))) return false;
  item.mirrorIndex++;
  item.downloadedSize = 0;
  item.totalSize = 0;
  item.attempt = 0;
  item.errorCode = null;
  return true;
}
module.exports = { mirrorPlan, nextMirror };
