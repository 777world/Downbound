"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  catalogHealth,
  upstreamMessage,
} = require("../scripts/media/check-upstream");
const DAY = 86400000;
const now = Date.UTC(2026, 11, 2);

test("catalog expiry is reported in UTC, with a 14-day renewal warning", () => {
  assert.deepEqual(catalogHealth({ expiresAt: now + 14 * DAY }, now), {
    expires: "2026-12-16T00:00:00.000Z",
    daysRemaining: 14,
    renewalDue: true,
  });
  assert.equal(
    catalogHealth({ expiresAt: now + 14 * DAY + 1 }, now).renewalDue,
    false,
  );
  assert.equal(catalogHealth({ expiresAt: now + 1 }, now).daysRemaining, 1);
  assert.equal(catalogHealth({ expiresAt: now - 1 }, now).daysRemaining, 0);
});
test("verified approval distinguishes newer and current upstream releases", () => {
  assert.equal(
    upstreamMessage("2026.12.01", "2026.11.23", "2026.10.26").newer,
    true,
  );
  assert.match(
    upstreamMessage("2026.11.23", "2026.11.23", "2026.10.26").text,
    /approved catalog/,
  );
});
test("unverified catalog is not represented as an approved version", () => {
  const newer = upstreamMessage("2026.11.23", null, "2026.10.26");
  assert.equal(newer.newer, true);
  assert.match(newer.text, /restore catalog verification/);
  const same = upstreamMessage("2026.10.26", null, "2026.10.26");
  assert.equal(same.newer, false);
  assert.match(same.text, /catalog status remains unknown/);
});
