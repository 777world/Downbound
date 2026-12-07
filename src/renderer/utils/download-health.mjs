// Presentation-only diagnosis. Never execute a recovery action here.
// Explicit engine codes take priority over legacy unstructured error text.
const categories = new Map([
  ["AUTH_REQUIRED","healthAuth"], ["SITE_BLOCKED","healthDenied"],
  ["SOURCE_PAGE","healthSourcePage"], ["PLAYBACK_EXPIRED","healthPlaybackExpired"],
  ["CHECKSUM_MISMATCH","healthVerification"], ["INVALID_MEDIA","healthVerification"],
  ["SOURCE_CHANGED","healthChanged"], ["FTP_SOURCE_CHANGED","healthChanged"],
  ["RECOVERY_FILE_UNVERIFIED","healthChanged"],
  ["ENOSPC","healthDisk"], ["EDQUOT","healthDisk"], ["EACCES","healthDisk"],
  ["EPERM","healthDisk"], ["EROFS","healthDisk"], ["TORRENT_SAVE_FAILED","healthDisk"],
  ["EEXIST","healthDestinationConflict"],
  ["ECONNRESET","healthRetry"], ["ETIMEDOUT","healthRetry"],
  ["ERR_STREAM_PREMATURE_CLOSE","healthRetry"], ["ECONNREFUSED","healthRetry"],
  ["ENOTFOUND","healthRetry"], ["EAI_AGAIN","healthRetry"],
  ["ENETUNREACH","healthRetry"], ["EHOSTUNREACH","healthRetry"],
  ["CERTIFICATE_ERROR","healthTls"], ["CERT_HAS_EXPIRED","healthTls"], ["DEPTH_ZERO_SELF_SIGNED_CERT","healthTls"],
  ["SELF_SIGNED_CERT_IN_CHAIN","healthTls"], ["UNABLE_TO_VERIFY_LEAF_SIGNATURE","healthTls"],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY","healthTls"], ["ERR_TLS_CERT_ALTNAME_INVALID","healthTls"],
  ["CAPTION_RATE_LIMIT","healthThrottled"]
]);

function httpHealth(status) {
  if (status === 401) return "healthAuthorization";
  if (status === 403) return "healthDenied";
  if (status === 404 || status === 410) return "healthExpired";
  if (status === 429) return "healthThrottled";
  if (status === 408 || [500,502,503,504].includes(status)) return "healthRetry";
  return "healthUnknown";
}

export function downloadHealthKey(item = {}) {
  const status = item.status;
  const stopped = status === "failed" || status === "paused";
  if (stopped && /^sftp:/i.test(item.url || "") && item.sftpNeedsAuth === true)
    return "sftp.required";
  let key;
  if (status === "retrying") key = "healthRetryPending";
  else if (stopped && (item.error || (status === "failed" && item.errorCode))) {
    const code = typeof item.errorCode === "string" ? item.errorCode : "";
    const message = typeof item.error === "string" ? item.error : "";
    // Old history entries may lack codes. Recognize only canonical prefixes,
    // never arbitrary digits, paths, filenames or remote error descriptions.
    const known = categories.get(code);
    const http = /^HTTP_(\d{3})$/.exec(code) || (!code && /^HTTP (\d{3})(?::|$)/.exec(message));
    const legacy = !code && /^([A-Z][A-Z0-9_]+)(?::|$)/.exec(message);
    key = known || (http ? httpHealth(Number(http[1])) : null) ||
      (legacy && categories.get(legacy[1])) ||
      (!code && /^Authentication required:/.test(message) ? "healthAuth" : null) ||
      "healthUnknown";
  } else if (status === "paused") key = "healthPaused";
  else if (status === "failed") key = "healthUnknown";
  else if (status === "queued") key = "healthScheduled";
  else if (status === "processing") key = "healthProcessing";
  else if (item.kind === "torrent" && ["connecting","downloading"].includes(status) && !item.peers)
    key = "healthPeers";
  else key = "healthActive";
  return "enhance." + key;
}
