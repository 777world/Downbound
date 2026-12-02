"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { mediaWorkStem } = require("../src/main/media/MediaEngine");
test("Windows media working filenames leave room for download sidecars", () => {
  const id = "0288f45e-5ee2-4b8d-8308-acd6ca253dfc";
  const dir = "C:\\Users\\WDAGUtilityAccount\\AppData\\Local\\Temp\\downbound-stabilization-DnTODp\\transfer-temp\\" + id;
  const title = "NASA Simulation Of What It Would Look Like Flying Through A Black Hole - Visualization Video";
  const stem = mediaWorkStem(dir, title, "", id, "win32");
  assert.ok(path.win32.join(dir, stem).length + 48 <= 240);
  assert.ok(stem.endsWith(" [" + id + "]"));
  assert.ok(stem.length < title.length + id.length + 3);
  const clipped = mediaWorkStem(dir, "😀".repeat(70), "_00m01s-00m03s", id, "win32");
  assert.ok(!/[\uD800-\uDBFF]_/.test(clipped));
  assert.ok(clipped.endsWith("_00m01s-00m03s [" + id + "]"));
  assert.throws(() => mediaWorkStem("C:\\" + "x".repeat(220), title, "", id, "win32"), /folder is too long/);
});
test("ordinary filenames and non-Windows media filenames retain their titles", () => {
  assert.equal(mediaWorkStem("C:\\tmp", "Short title", "", "job", "win32"), "Short title [job]");
  assert.equal(mediaWorkStem("/tmp", "Short title", "", "job", "linux"), "Short title [job]");
});
