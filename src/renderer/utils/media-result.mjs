const MEDIA_FAILURE_CODES = new Set([
  "MEGA_SHARE_NOT_MEDIA",
  "MEDIA_PROVIDER_UNAVAILABLE",
  "MEDIA_NOT_FOUND",
  "MEDIA_DRM_PROTECTED",
  "PROVIDER_DRM_PROTECTED",
  "PROVIDER_ACCESS_REQUIRED",
  "PROVIDER_MEDIA_UNAVAILABLE",
  "PROVIDER_EXTRACTION_FAILED",
  "MEDIA_EXTRACTION_FAILED",
  "MEDIA_NETWORK_FAILURE",
  "MEDIA_ANALYSIS_CANCELLED",
  "MEDIA_ANALYSIS_FAILED",
]);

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

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} result
 * @returns {unknown}
 */
export function unwrapMediaFormatsResult(result) {
  if (!isRecord(result) || typeof result.ok !== "boolean")
    throw new Error("The media service returned an invalid response.");
  if (result.ok) {
    if (!Object.hasOwn(result, "value"))
      throw new Error("The media service returned an incomplete response.");
    return result.value;
  }

  const failure = result.error;
  if (!isRecord(failure))
    throw new Error("The media service returned an invalid failure response.");
  const code =
    typeof failure.code === "string" && MEDIA_FAILURE_CODES.has(failure.code)
      ? failure.code
      : "MEDIA_ANALYSIS_FAILED";
  if (
    typeof failure.message !== "string" ||
    failure.message.length === 0 ||
    failure.message.length > 240
  )
    throw new Error("The media service returned an invalid failure message.");
  const error = new Error(MEDIA_FAILURE_MESSAGES[code]);
  error.code = code;
  error.retryable =
    code === "MEDIA_NETWORK_FAILURE" && failure.retryable === true;
  throw error;
}
