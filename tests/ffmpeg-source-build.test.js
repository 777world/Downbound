"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { verifyFfmpegBuild } = require("../scripts/ffmpeg/verify-build");

async function makeFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-ffmpeg-verify-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "bin"), { recursive: true });
  await fs.mkdir(path.join(root, "scripts", "ffmpeg"), { recursive: true });
  await fs.mkdir(path.join(root, "work", "ffmpeg-source-build"), { recursive: true });
  const packageInfo = { version: "1.0.6" };
  const lock = {
    ffmpeg: { version: "6.1.1", url: "https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz", sha256: "a".repeat(64) },
    x264: { commit: "b".repeat(40), archiveSha256: "d".repeat(64) },
    x265: { commit: "c".repeat(40), archiveSha256: "e".repeat(64) },
    lame: { version: "3.100", sha256: "1".repeat(64) },
    zlib: { version: "1.3.2", sha256: "2".repeat(64) },
    dav1d: { version: "1.5.5", sha256: "3".repeat(64) },
  };
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify(packageInfo));
  const lockFile = path.join(root, "scripts", "ffmpeg", "source-lock.json");
  await fs.writeFile(lockFile, JSON.stringify(lock));
  const ffmpeg = Buffer.from("ffmpeg executable fixture");
  const ffprobe = Buffer.from("ffprobe executable fixture");
  const archive = Buffer.from("corresponding source fixture");
  await fs.writeFile(path.join(root, "bin", "ffmpeg.exe"), ffmpeg);
  await fs.writeFile(path.join(root, "bin", "ffprobe.exe"), ffprobe);
  const sourceName = "Downbound-FFmpeg-Corresponding-Source.zip";
  await fs.writeFile(path.join(root, "work", "ffmpeg-source-build", sourceName), archive);
  const digest = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
  const manifest = {
    schemaVersion: 1,
    appVersion: packageInfo.version,
    platform: "win32-x64",
    ffmpeg: { version: lock.ffmpeg.version, sourceUrl: "https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz", sha256: digest(ffmpeg) },
    ffprobe: { version: lock.ffmpeg.version, sha256: digest(ffprobe) },
    encoders: { x264Commit: lock.x264.commit, x265Commit: lock.x265.commit, x265BitDepths: [8, 10, 12] },
    libraries: { lame: lock.lame, zlib: lock.zlib, dav1d: lock.dav1d },
    configure: ["--enable-gpl", "--enable-version3", "--enable-libx264", "--enable-libx265", "--enable-libmp3lame", "--enable-zlib", "--enable-libdav1d", "--enable-schannel"],
    sources: {
      sourceLockSha256: digest(await fs.readFile(lockFile)),
      correspondingSourceAsset: sourceName,
      correspondingSourceUrl: `https://github.com/777world/Downbound/releases/download/v${packageInfo.version}/${sourceName}`,
      archiveInputsSha256: digest(Buffer.from("archive inputs")),
      correspondingSourceSha256: digest(archive),
    },
    toolchain: { gcc: "gcc", gxx: "g++", cmake: "cmake", make: "make", nasm: "nasm", meson: "meson", ninja: "ninja", msys2Packages: ["a", "b", "c", "d", "e"] },
  };
  await fs.writeFile(path.join(root, "bin", "FFmpeg-BUILD.json"), JSON.stringify(manifest));
  return { root, manifest };
}

test("FFmpeg release verification accepts matching binaries and corresponding source", async (t) => {
  const { root, manifest } = await makeFixture(t);
  const actual = await verifyFfmpegBuild({ root, required: true });
  assert.equal(actual.sources.correspondingSourceSha256, manifest.sources.correspondingSourceSha256);
});

test("FFmpeg release verification rejects a modified executable", async (t) => {
  const { root } = await makeFixture(t);
  await fs.appendFile(path.join(root, "bin", "ffmpeg.exe"), "modified");
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /hash mismatch for ffmpeg\.exe/u);
});

test("FFmpeg release verification rejects a modified corresponding-source archive", async (t) => {
  const { root } = await makeFixture(t);
  await fs.appendFile(path.join(root, "work", "ffmpeg-source-build", "Downbound-FFmpeg-Corresponding-Source.zip"), "modified");
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /source archive is missing or has a different/u);
});

test("FFmpeg development verification permits the pinned-binary workflow when no build manifest exists", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-ffmpeg-dev-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.equal(await verifyFfmpegBuild({ root }), null);
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /manifest is missing/u);
});

const { bindRelease } = require("../scripts/ffmpeg/bind-release");
test("verified dependency can be reused across app versions without changing binary or source hashes", async (t) => {
  const { root, manifest } = await makeFixture(t);
  for (const name of ["FFmpeg-LICENSE.txt", "FFmpeg-x264-LICENSE.txt", "FFmpeg-x265-LICENSE.txt", "FFmpeg-SOURCE.txt"]) await fs.writeFile(path.join(root, "bin", name), "fixture");
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.0.7" }));
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /provenance does not match/u);
  const rebound = await bindRelease(root);
  assert.equal(rebound.appVersion, "1.0.7");
  assert.match(rebound.sources.correspondingSourceUrl, /v1\.0\.7\//u);
  assert.equal(rebound.ffmpeg.sha256, manifest.ffmpeg.sha256);
  assert.equal(rebound.sources.correspondingSourceSha256, manifest.sources.correspondingSourceSha256);
});
test("dependency reuse rejects a corrupt binary before changing the manifest", async (t) => {
  const { root } = await makeFixture(t);
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.0.7" }));
  await fs.appendFile(path.join(root, "bin", "ffmpeg.exe"), "corrupt");
  await assert.rejects(bindRelease(root), /hash mismatch/u);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, "bin", "FFmpeg-BUILD.json"), "utf8")).appVersion, "1.0.6");
});

test("release rejects missing MP3 or PNG codec configuration", async (t) => {
  const { root, manifest } = await makeFixture(t);
  manifest.configure = manifest.configure.filter((flag) => flag !== "--enable-libmp3lame");
  await fs.writeFile(path.join(root, "bin", "FFmpeg-BUILD.json"), JSON.stringify(manifest));
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /MP3 and PNG options/u);
});
test("release rejects mismatched linked library source provenance", async (t) => {
  const { root, manifest } = await makeFixture(t);
  manifest.libraries.zlib.sha256 = "0".repeat(64);
  await fs.writeFile(path.join(root, "bin", "FFmpeg-BUILD.json"), JSON.stringify(manifest));
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /library provenance mismatch/u);
});

test("release rejects missing software AV1 decoder configuration", async (t) => {
  const { root, manifest } = await makeFixture(t);
  manifest.configure = manifest.configure.filter((flag) => flag !== "--enable-libdav1d");
  await fs.writeFile(path.join(root, "bin", "FFmpeg-BUILD.json"), JSON.stringify(manifest));
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /software AV1 decoding/u);
});
test("release rejects mismatched dav1d source provenance", async (t) => {
  const { root, manifest } = await makeFixture(t);
  manifest.libraries.dav1d.sha256 = "0".repeat(64);
  await fs.writeFile(path.join(root, "bin", "FFmpeg-BUILD.json"), JSON.stringify(manifest));
  await assert.rejects(verifyFfmpegBuild({ root, required: true }), /library provenance mismatch: dav1d/u);
});

test("release rejects a compact source build without explicit Windows TLS support", async (t) => {
  const { root, manifest } = await makeFixture(t);
  manifest.configure = manifest.configure.filter(flag => flag !== "--enable-schannel");
  await fs.writeFile(path.join(root,"bin","FFmpeg-BUILD.json"), JSON.stringify(manifest));
  await assert.rejects(verifyFfmpegBuild({root,required:true}), /SChannel TLS support/);
});
