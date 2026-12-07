"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const tls = require("node:tls");
const {
  caBundle,
  certificateError,
  isCertificateError,
  systemCertificates,
} = require("./tls-certificates");

test("the bundle always keeps every certificate bundled with the runtime", () => {
  const trustStore = caBundle();
  assert.deepEqual(
    trustStore.slice(0, tls.rootCertificates.length),
    [...tls.rootCertificates],
  );
  assert.ok(trustStore.length >= tls.rootCertificates.length);
  assert.deepEqual(caBundle({ trustSystemStore: false }), [
    ...tls.rootCertificates,
  ]);
});

test("system certificates are appended without duplicates", () => {
  const trustStore = caBundle();
  const system = systemCertificates();
  assert.ok(trustStore.length >= tls.rootCertificates.length + 0);
  // A store that reports nothing must not change the bundled result.
  if (!system.length)
    assert.equal(trustStore.length, tls.rootCertificates.length);
  assert.equal(new Set(trustStore).size, trustStore.length);
});

test("only certificate failures are classified as certificate errors", () => {
  for (const code of [
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
  ])
    assert.equal(isCertificateError({ code }), true, code);
  assert.equal(isCertificateError({ code: "ECONNRESET" }), false);
  assert.equal(isCertificateError(new Error("plain")), false);
});

test("the user-facing certificate error names the problem and the remedy", () => {
  const error = certificateError({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
  assert.equal(error.code, "CERTIFICATE_ERROR");
  assert.equal(error.retryable, false);
  assert.equal(error.certificateCode, "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
  assert.match(error.message, /issuer is not trusted by this device/);
  assert.match(error.message, /Windows store/);
  assert.doesNotMatch(error.message, /Downbound\/|https?:\/\//);
});
