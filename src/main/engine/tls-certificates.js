"use strict";

const tls = require("node:tls");

// Antivirus HTTPS scanning and corporate TLS inspection install their root in
// the Windows certificate store. Node only trusts its bundled roots, so those
// machines refuse every HTTPS download. The bundle below keeps the bundled roots
// and adds the ones installed on this device.
const CERTIFICATE_PROBLEMS = Object.freeze({
  CERT_HAS_EXPIRED: "the server certificate has expired",
  CERT_NOT_YET_VALID: "the server certificate is not valid yet",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the server certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "the connection uses a self-signed certificate",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the certificate issuer is not trusted by this device",
  UNABLE_TO_GET_ISSUER_CERT: "the certificate issuer could not be found",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "the certificate issuer is not installed on this device",
  ERR_TLS_CERT_ALTNAME_INVALID: "the certificate does not match the site name",
});

function systemCertificates() {
  try {
    return typeof tls.getCACertificates === "function"
      ? tls.getCACertificates("system") || []
      : [];
  } catch {
    // A platform without a readable system store keeps the bundled roots.
    return [];
  }
}

function caBundle({ trustSystemStore = true } = {}) {
  const certificates = [...tls.rootCertificates];
  if (!trustSystemStore) return certificates;
  const seen = new Set(certificates);
  for (const certificate of systemCertificates()) {
    if (typeof certificate !== "string" || !certificate || seen.has(certificate))
      continue;
    seen.add(certificate);
    certificates.push(certificate);
  }
  return certificates;
}

function isCertificateError(error) {
  return Boolean(error && CERTIFICATE_PROBLEMS[error.code]);
}

function certificateError(cause) {
  const problem =
    CERTIFICATE_PROBLEMS[cause?.code] || "the certificate could not be verified";
  const error = new Error(
    `The connection was refused because ${problem}. If an antivirus or network security product inspects HTTPS connections, enable certificate trust from the Windows store in Settings.`,
  );
  error.code = "CERTIFICATE_ERROR";
  error.certificateCode = cause?.code;
  error.retryable = false;
  return error;
}

module.exports = {
  CERTIFICATE_PROBLEMS,
  caBundle,
  certificateError,
  isCertificateError,
  systemCertificates,
};
