"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

const args = process.argv.slice(2);
if (args.length !== 4) throw new Error("Usage: verify-av1.js <ffmpeg> <ffprobe> <fixture> <output-directory>");
const [ffmpeg, ffprobe, fixture, output] = args.map((p) => path.resolve(p));
const run = (exe, argv) => execFileSync(exe, argv, { encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
assert.equal(createHash("sha256").update(fs.readFileSync(fixture)).digest("hex"), "464728c86ad32cd896e11636191d0609cbdefe4760cdcba6b815fef37e84ad27", "Synthetic AV1 fixture checksum mismatch");
fs.mkdirSync(output, { recursive: true });
const audio = path.join(output, "av1-smoke-audio.m4a");
const merged = path.join(output, "av1-smoke-merged.mp4");

function decoded(file, expected) {
  const info = JSON.parse(run(ffprobe, ["-v", "error", "-read_intervals", "%+4", "-show_streams", "-show_format", "-show_frames", "-show_entries", "format=duration:stream=index,codec_type,codec_name:stream_disposition=attached_pic:frame=media_type,stream_index", "-of", "json", file]));
  assert.ok(Number(info.format.duration) > 0, "Missing media duration");
  for (const [type, codec] of Object.entries(expected)) {
    const stream = info.streams.find((s) => s.codec_type === type && s.codec_name === codec && !s.disposition?.attached_pic);
    assert.ok(stream, "Missing " + codec + " stream");
    assert.ok(info.frames?.some((f) => f.stream_index === stream.index && f.media_type === type), "No decoded " + codec + " frames");
  }
}
decoded(fixture, { video: "av1" });
run(ffmpeg, ["-hide_banner", "-v", "error", "-xerror", "-hwaccel", "none", "-i", fixture, "-map", "0:v:0", "-f", "null", "-"]);
run(ffmpeg, ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "1", "-c:a", "aac", "-y", audio]);
run(ffmpeg, ["-hide_banner", "-v", "error", "-i", fixture, "-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-y", merged]);
decoded(merged, { video: "av1", audio: "aac" });
run(ffmpeg, ["-hide_banner", "-v", "error", "-xerror", "-hwaccel", "none", "-i", merged, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"]);
console.log("AV1 software decoding and separate AAC stream merge passed.");
