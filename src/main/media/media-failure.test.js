"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  mediaFormatsResponse,
  safeMediaFailureCode,
  toSafeMediaFailure,
} = require("./media-failure");

test("media failures keep a safe known code and never expose provider text", () => {
  const failure = toSafeMediaFailure(
    Object.assign(new Error("https://cdn.example/video.mp4?token=private"), {
      code: "MEGA_SHARE_NOT_MEDIA",
    }),
  );
  assert.equal(failure.code, "MEGA_SHARE_NOT_MEDIA");
  assert.equal(failure.retryable, false);
  assert.doesNotMatch(failure.message, /cdn\.example|token=private/);
});

test("unknown provider codes collapse to a stable generic media failure", () => {
  const failure = toSafeMediaFailure(
    Object.assign(new Error("secret details"), {
      code: "PRIVATE_PROVIDER_DIAGNOSTIC",
    }),
  );
  assert.deepEqual(failure, {
    code: "MEDIA_ANALYSIS_FAILED",
    message: "Downbound could not analyze this media page.",
    retryable: false,
  });
});

test("transient network causes and retryable HTTP statuses are marked retryable", () => {
  assert.equal(
    safeMediaFailureCode({ cause: { code: "ECONNRESET" } }),
    "MEDIA_NETWORK_FAILURE",
  );
  assert.equal(
    safeMediaFailureCode({ statusCode: 503 }),
    "MEDIA_NETWORK_FAILURE",
  );
  assert.equal(
    safeMediaFailureCode({ statusCode: 429 }),
    "MEDIA_NETWORK_FAILURE",
  );
  assert.equal(
    safeMediaFailureCode({ statusCode: 403 }),
    "PROVIDER_ACCESS_REQUIRED",
  );
  assert.equal(
    safeMediaFailureCode({ statusCode: 404 }),
    "PROVIDER_MEDIA_UNAVAILABLE",
  );
  assert.equal(toSafeMediaFailure({ code: "ETIMEDOUT" }).retryable, true);
  assert.equal(
    safeMediaFailureCode(
      new Error("Media analysis timed out. Please try again."),
    ),
    "MEDIA_NETWORK_FAILURE",
  );
});

test("mediaFormatsResponse returns a tagged success or safe failure without throwing", async () => {
  const success = await mediaFormatsResponse(async () => ({ formats: [] }));
  assert.deepEqual(success, { ok: true, value: { formats: [] } });

  const failure = await mediaFormatsResponse(async () => {
    throw Object.assign(new Error("private token"), { code: "ETIMEDOUT" });
  });
  assert.equal(failure.ok, false);
  assert.deepEqual(failure.error, {
    code: "MEDIA_NETWORK_FAILURE",
    message:
      "Downbound could not reach the media source. Check your connection and try again.",
    retryable: true,
  });
});
