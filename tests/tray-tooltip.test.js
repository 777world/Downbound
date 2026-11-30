const test = require("node:test");
const assert = require("node:assert/strict");
const { formatTrayTooltip, MAX_TOOLTIP_LENGTH } = require("../src/main/tray-tooltip");

test("tray tooltip shows active download name, progress and live rate", () => {
  const value = formatTrayTooltip([
    { status: "downloading", filename: "video.mp4", downloadedSize: 50, totalSize: 100, speed: 1024 * 1024 },
    { status: "completed", filename: "done.zip", speed: 999 },
  ]);
  assert.match(value, /1 active/);
  assert.match(value, /video\.mp4/);
  assert.match(value, /50%/);
  assert.match(value, /1\.0 MB\/s/);
  assert.doesNotMatch(value, /done\.zip/);
});

test("tray tooltip reports connecting and finishing transfers and stays within Windows length", () => {
  assert.match(formatTrayTooltip([{ status: "connecting", filename: "file.zip" }]), /Connecting/);
  assert.match(formatTrayTooltip([{ status: "processing", filename: "file.zip" }]), /Finishing/);
  const long = formatTrayTooltip([{ status: "downloading", filename: "a".repeat(300), downloadedSize: 1, totalSize: 2 }]);
  assert.ok(long.length <= MAX_TOOLTIP_LENGTH);
});

test("idle tray tooltip remains clean", () => {
  assert.equal(formatTrayTooltip([{ status: "completed", filename: "done.zip" }]), "Downbound");
});
