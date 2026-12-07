const RECOVERY_BY_CODE = Object.freeze({
  MEGA_SHARE_NOT_MEDIA: {
    messageKey: "media.recovery.fileLink",
    retryable: false,
  },
  MEDIA_PROVIDER_UNAVAILABLE: {
    messageKey: "media.recovery.unsupported",
    retryable: false,
  },
  MEDIA_NOT_FOUND: {
    messageKey: "media.recovery.notFound",
    retryable: false,
  },
  MEDIA_DRM_PROTECTED: {
    messageKey: "media.recovery.protected",
    retryable: false,
  },
  PROVIDER_DRM_PROTECTED: {
    messageKey: "media.recovery.protected",
    retryable: false,
  },
  PROVIDER_ACCESS_REQUIRED: {
    messageKey: "media.recovery.access",
    retryable: false,
  },
  PROVIDER_MEDIA_UNAVAILABLE: {
    messageKey: "media.recovery.unavailable",
    retryable: false,
  },
  PROVIDER_EXTRACTION_FAILED: {
    messageKey: "media.recovery.notFound",
    retryable: false,
  },
  MEDIA_EXTRACTION_FAILED: {
    messageKey: "media.recovery.notFound",
    retryable: false,
  },
  MEDIA_NETWORK_FAILURE: {
    messageKey: "media.recovery.network",
    retryable: true,
  },
  MEDIA_ANALYSIS_FAILED: {
    messageKey: "media.recovery.generic",
    retryable: false,
  },
});

/** @param {unknown} code */
export function mediaRecoveryFor(code) {
  return typeof code === "string" && Object.hasOwn(RECOVERY_BY_CODE, code)
    ? RECOVERY_BY_CODE[code]
    : null;
}
