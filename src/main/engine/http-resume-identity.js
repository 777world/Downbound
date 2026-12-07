"use strict";

/**
 * @typedef {object} ResumeIdentity
 * @property {string} resource
 * @property {number} totalSize
 * @property {string | null} etag
 * @property {string | null} sha256
 * @property {string | null} lastModified
 */

/**
 * @param {ResumeIdentity} saved
 * @param {ResumeIdentity} candidate
 * @param {boolean} confirmedDigestRefresh
 * @returns {boolean}
 */
function matchesResumeIdentity(saved, candidate, confirmedDigestRefresh) {
  if (saved.totalSize !== candidate.totalSize) return false;
  if (
    confirmedDigestRefresh &&
    typeof saved.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(saved.sha256) &&
    saved.sha256 === candidate.sha256
  ) return true;

  return saved.resource === candidate.resource &&
    saved.etag === candidate.etag &&
    (saved.sha256 ?? null) === candidate.sha256 &&
    saved.lastModified === candidate.lastModified;
}

module.exports = { matchesResumeIdentity };
