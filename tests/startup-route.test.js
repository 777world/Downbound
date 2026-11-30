const test = require("node:test");
const assert = require("node:assert/strict");
const { startupTab } = require("../src/renderer/utils/startup-route.mjs");

test("yt-dlp first-launch setup keeps the app on downloads or browser setup", () => {
  assert.equal(
    startupTab({ installMediaToolsOnLaunch: true, firstRunCompleted: true, connected: true }),
    "all",
  );
  assert.equal(
    startupTab({ installMediaToolsOnLaunch: true, firstRunCompleted: false, connected: false }),
    "browser",
  );
});

test("ordinary launches retain the normal first-run route", () => {
  assert.equal(
    startupTab({ installMediaToolsOnLaunch: false, firstRunCompleted: false, connected: false }),
    "browser",
  );
  assert.equal(
    startupTab({ installMediaToolsOnLaunch: false, firstRunCompleted: true, connected: true }),
    null,
  );
});
