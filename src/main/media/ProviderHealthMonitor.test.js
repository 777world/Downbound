"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { ProviderHealthMonitor } = require("./ProviderHealthMonitor");


test("three recent failures indicate investigation, not an automatic disable", () => {
  let now = 100;
  const m = new ProviderHealthMonitor({ now: () => now });
  for (let i = 0; i < 3; i++) {
    m.failure("tiktok", new Error("private URL"));
    now++;
  }
  assert.equal(m.status("tiktok").state, "investigate");
  assert.equal(m.status("facebook").state, "not-observed");
  assert.equal(JSON.stringify(m.status("tiktok")).includes("private"), false);
  m.success("tiktok");
  assert.equal(m.status("tiktok").state, "observed-success");
  assert.equal(m.status("tiktok").recentFailures, 0);
});
test("expected browser requirements and cancellations do not count", () => {
  const m = new ProviderHealthMonitor();
  for (const code of [
    "BROWSER_CAPTURE_REQUIRED",
    "BROWSER_EXTENSION_UPDATE_REQUIRED",
    "PROVIDER_UNSUPPORTED_URL",
    "ABORT_ERR",
  ])
    m.failure("instagram", Object.assign(new Error("private"), { code }));
  m.failure("instagram", new DOMException("cancelled", "AbortError"));
  assert.equal(m.status("instagram").state, "not-observed");
});
test("old observations expire and storage is bounded", () => {
  let now = 0;
  const m = new ProviderHealthMonitor({ now: () => now });
  for (let i = 0; i < 100; i++) m.failure("facebook", new Error("failure"));
  assert.equal(m.status("facebook").recentFailures, 32);
  now += 30 * 60 * 1000;
  assert.equal(m.status("facebook").recentFailures, 0);
});
