import assert from "node:assert/strict";
import test from "node:test";
import { mediaRecoveryFor } from "./media-recovery.mjs";

test("media recovery maps unsupported, protected and file-host errors to safe guidance", () => {
  assert.equal(
    mediaRecoveryFor("MEGA_SHARE_NOT_MEDIA").messageKey,
    "media.recovery.fileLink",
  );
  assert.equal(
    mediaRecoveryFor("MEDIA_PROVIDER_UNAVAILABLE").messageKey,
    "media.recovery.unsupported",
  );
  assert.equal(
    mediaRecoveryFor("MEDIA_DRM_PROTECTED").messageKey,
    "media.recovery.protected",
  );
  assert.equal(
    mediaRecoveryFor("PROVIDER_ACCESS_REQUIRED").messageKey,
    "media.recovery.access",
  );
});

test("only transient source failures offer an explicit retry action", () => {
  assert.equal(mediaRecoveryFor("MEDIA_NETWORK_FAILURE").retryable, true);
  assert.equal(mediaRecoveryFor("MEDIA_NOT_FOUND").retryable, false);
  assert.equal(mediaRecoveryFor("MEGA_SHARE_NOT_MEDIA").retryable, false);
});

test("unknown values do not create advice keys or UI actions", () => {
  assert.equal(mediaRecoveryFor("https://secret.example/?token=private"), null);
  assert.equal(mediaRecoveryFor(null), null);
});
