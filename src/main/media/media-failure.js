"use strict";

const MEDIA_FAILURE_MESSAGES = Object.freeze({
  MEGA_SHARE_NOT_MEDIA:
    "This is a file-hosting embed, not a supported video or audio page.",
  MEDIA_PROVIDER_UNAVAILABLE:
    "Downbound does not have a compatible media provider for this page.",
  MEDIA_NOT_FOUND: "The page did not expose a supported media source.",
  MEDIA_DRM_PROTECTED:
    "The source reports protected playback. Downbound does not process protected streams.",
  PROVIDER_DRM_PROTECTED:
    "The source reports protected playback. Downbound does not process protected streams.",
  PROVIDER_ACCESS_REQUIRED:
    "The provider requires access or verification through its normal service.",
  PROVIDER_MEDIA_UNAVAILABLE:
    "The provider reports that this media is unavailable, removed, or private.",
  PROVIDER_EXTRACTION_FAILED:
    "A compatible provider could not read this media page.",
  MEDIA_EXTRACTION_FAILED: "Downbound could not analyze this media page.",
  MEDIA_NETWORK_FAILURE:
    "Downbound could not reach the media source. Check your connection and try again.",
  MEDIA_ANALYSIS_CANCELLED: "Media analysis was cancelled.",
  MEDIA_ANALYSIS_FAILED: "Downbound could not analyze this media page.",
});

const NETWORK_CODES = new Set([
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EAI_AGAIN",
  "EAI_FAIL",
  "EAI_NONAME",
  "EAI_NODATA",
  "ENETUNREACH",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "EPIPE",
  "ETIMEDOUT",
]);

const ACCESS_CODES = new Set(["PROVIDER_ACCESS_REQUIRED"]);
const UNAVAILABLE_CODES = new Set(["PROVIDER_MEDIA_UNAVAILABLE"]);
const RETRYABLE_HTTP_STATUSES = new Set([429]);
const MEDIA_ANALYSIS_TIMEOUT_MESSAGE =
  "Media analysis timed out. Please try again.";

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} error @returns {string} */
function safeMediaFailureCode(error) {
  let current = error;
  let fallbackCode = null;
  for (let depth = 0; depth < 4 && isRecord(current); depth++) {
    const code = typeof current.code === "string" ? current.code : "";
    const status = Number.isInteger(current.statusCode)
      ? /** @type {number} */ (current.statusCode)
      : 0;
    if (
      NETWORK_CODES.has(code) ||
      current.message === MEDIA_ANALYSIS_TIMEOUT_MESSAGE ||
      RETRYABLE_HTTP_STATUSES.has(status) ||
      (status >= 500 && status <= 599)
    )
      return "MEDIA_NETWORK_FAILURE";
    if (status === 401 || status === 403 || ACCESS_CODES.has(code))
      return "PROVIDER_ACCESS_REQUIRED";
    if (status === 404 || status === 410 || UNAVAILABLE_CODES.has(code))
      return "PROVIDER_MEDIA_UNAVAILABLE";
    if (Object.hasOwn(MEDIA_FAILURE_MESSAGES, code)) {
      if (
        code !== "MEDIA_EXTRACTION_FAILED" &&
        code !== "PROVIDER_EXTRACTION_FAILED"
      )
        return code;
      fallbackCode ??= code;
    }
    current = current.cause;
  }
  return fallbackCode || "MEDIA_ANALYSIS_FAILED";
}

/** @param {unknown} error */
function toSafeMediaFailure(error) {
  const code = safeMediaFailureCode(error);
  return Object.freeze({
    code,
    message: MEDIA_FAILURE_MESSAGES[code],
    retryable: code === "MEDIA_NETWORK_FAILURE",
  });
}

/** @template T @param {() => Promise<T>|T} operation */
async function mediaFormatsResponse(operation) {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return { ok: false, error: toSafeMediaFailure(error) };
  }
}

module.exports = {
  MEDIA_FAILURE_MESSAGES,
  mediaFormatsResponse,
  safeMediaFailureCode,
  toSafeMediaFailure,
};
