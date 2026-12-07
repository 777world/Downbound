"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { validateMediaOutput } = require("../src/main/media/media-integrity");

test("AV1 video with separate AAC audio passes unchanged media integrity validation", { timeout: 60000 }, async (t) => {
  const root = path.resolve(__dirname, "..");
  const binPath = path.join(root, "bin");
  const binary = (name) => path.join(binPath, process.platform === "win32" ? name + ".exe" : name);
  const available = await Promise.all(["ffmpeg", "ffprobe"].map((name) => fs.access(binary(name)).then(() => true, () => false)));
  if (available.includes(false)) return t.skip("Pinned media tools are unavailable");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-av1-integrity-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fixture = path.join(root, "scripts", "ffmpeg", "av1-smoke.mp4");
  execFileSync(process.execPath, [path.join(root, "scripts", "ffmpeg", "verify-av1.js"), binary("ffmpeg"), binary("ffprobe"), fixture, dir], { windowsHide: true, timeout: 45000 });
  const verified = await validateMediaOutput(path.join(dir, "av1-smoke-merged.mp4"), { binPath, requireVideoAudio: true, mergeAudio: true });
  assert.equal(verified.hasVideo, true);
  assert.equal(verified.hasAudio, true);
  assert.ok(verified.duration > 0);
  await assert.rejects(validateMediaOutput(fixture, { binPath, requireVideoAudio: true }), /missing a decodable video or audio stream/u);
});
