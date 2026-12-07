import assert from "node:assert/strict";
import test from "node:test";
import { unwrapMediaFormatsResult } from "./media-result.mjs";

test("unwrapMediaFormatsResult returns the media result for a valid success", () => {
  const value = { analysisId: "safe-id", formats: [] };
  assert.equal(unwrapMediaFormatsResult({ ok: true, value }), value);
});

test("unwrapMediaFormatsResult recreates a safe retryable network error", () => {
  assert.throws(
    () =>
      unwrapMediaFormatsResult({
        ok: false,
        error: {
          code: "MEDIA_NETWORK_FAILURE",
          message: "safe source message",
          retryable: true,
        },
      }),
    (error) =>
      error.code === "MEDIA_NETWORK_FAILURE" &&
      error.retryable === true &&
      error.message.includes("could not reach the media source"),
  );
});

test("unwrapMediaFormatsResult drops unknown codes and any untrusted message", () => {
  assert.throws(
    () =>
      unwrapMediaFormatsResult({
        ok: false,
        error: {
          code: "LEAK_INTERNAL_PROVIDER",
          message: "https://cdn.example/movie?token=private",
          retryable: true,
        },
      }),
    (error) =>
      error.code === "MEDIA_ANALYSIS_FAILED" &&
      error.retryable === false &&
      !error.message.includes("token=private"),
  );
});

test("unwrapMediaFormatsResult rejects malformed tagged IPC responses", () => {
  assert.throws(() => unwrapMediaFormatsResult(null), /invalid response/);
  assert.throws(
    () => unwrapMediaFormatsResult({ ok: false, error: null }),
    /failure response/,
  );
});
