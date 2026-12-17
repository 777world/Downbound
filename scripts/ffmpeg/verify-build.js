"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function sha256(file) {
  return crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex");
}

async function verifyFfmpegBuild({ root = path.resolve(__dirname, "../.."), required = false, dependencyVersion } = {}) {
  const manifestFile = path.join(root, "bin", "FFmpeg-BUILD.json");
  let manifest;
  try {
    manifest = await readJson(manifestFile);
  } catch (error) {
    if (error.code === "ENOENT" && !required) return null;
    throw new Error("FFmpeg source-build manifest is missing or invalid.");
  }
  if (!isRecord(manifest) || manifest.schemaVersion !== 1 || manifest.platform !== "win32-x64")
    throw new Error("FFmpeg source-build manifest has an unsupported schema or platform.");

  const packageInfo = await readJson(path.join(root, "package.json"));
  const version = dependencyVersion ?? packageInfo.version;
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error("Invalid FFmpeg dependency version.");
  const lockFile = path.join(root, "scripts", "ffmpeg", "source-lock.json");
  const lock = await readJson(lockFile);
  const lockHash = await sha256(lockFile);
  if (!/^[a-f0-9]{64}$/u.test(lock.ffmpeg?.sha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(lock.x264?.archiveSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(lock.x265?.archiveSha256 ?? ""))
    throw new Error("FFmpeg source lock has an invalid checksum.");
  if (manifest.appVersion !== version ||
      manifest.ffmpeg?.version !== lock.ffmpeg?.version ||
      manifest.ffmpeg?.sourceUrl !== lock.ffmpeg?.url ||
      manifest.ffprobe?.version !== lock.ffmpeg?.version ||
      manifest.encoders?.x264Commit !== lock.x264?.commit ||
      manifest.encoders?.x265Commit !== lock.x265?.commit ||
      JSON.stringify(manifest.encoders?.x265BitDepths) !== JSON.stringify([8, 10, 12]) ||
      manifest.sources?.sourceLockSha256 !== lockHash)
    throw new Error("FFmpeg source-build provenance does not match this Downbound source tree.");
  if (!Array.isArray(manifest.configure) ||
      !manifest.configure.includes("--enable-gpl") ||
      !manifest.configure.includes("--enable-version3") ||
      !manifest.configure.includes("--enable-libx264") ||
      !manifest.configure.includes("--enable-libx265") ||
      !manifest.configure.includes("--enable-libmp3lame") ||
      !manifest.configure.includes("--enable-zlib") ||
      !manifest.configure.includes("--enable-libdav1d"))
    throw new Error("FFmpeg was not built with the required GPLv3, x264, x265, MP3 and PNG options, and software AV1 decoding.");

  if (!manifest.configure.includes("--enable-schannel"))
    throw new Error("FFmpeg source build must explicitly enable Windows SChannel TLS support.");

  for (const name of ["lame", "zlib", "dav1d"]) {
    if (!/^[a-f0-9]{64}$/u.test(lock[name]?.sha256 ?? "") ||
        manifest.libraries?.[name]?.version !== lock[name]?.version ||
        manifest.libraries?.[name]?.sha256 !== lock[name]?.sha256)
      throw new Error("FFmpeg linked library provenance mismatch: " + name);
  }

  for (const [name, record] of [["ffmpeg.exe", manifest.ffmpeg], ["ffprobe.exe", manifest.ffprobe]]) {
    if (!isRecord(record) || !/^[a-f0-9]{64}$/u.test(record.sha256 ?? ""))
      throw new Error(`FFmpeg source-build hash is invalid for ${name}.`);
    const actual = await sha256(path.join(root, "bin", name));
    if (actual !== record.sha256)
      throw new Error(`FFmpeg source-build hash mismatch for ${name}.`);
  }

  const source = manifest.sources;
  const sourceName = `Downbound-FFmpeg-Corresponding-Source.zip`;
  const expectedUrl = `https://github.com/777world/Downbound/releases/download/v${version}/${sourceName}`;
  if (!isRecord(source) || source.correspondingSourceAsset !== sourceName ||
      source.correspondingSourceUrl !== expectedUrl ||
      !/^[a-f0-9]{64}$/u.test(source.archiveInputsSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(source.correspondingSourceSha256 ?? ""))
    throw new Error("FFmpeg corresponding-source asset metadata is invalid.");
  if (!isRecord(manifest.toolchain) ||
      ["gcc", "gxx", "cmake", "make", "nasm", "meson", "ninja"].some((key) => typeof manifest.toolchain[key] !== "string" || !manifest.toolchain[key]) ||
      !Array.isArray(manifest.toolchain.msys2Packages) || manifest.toolchain.msys2Packages.length < 5)
    throw new Error("FFmpeg build toolchain provenance is incomplete.");
  const archivePath = path.join(root, "work", "ffmpeg-source-build", sourceName);
  const archiveHash = await sha256(archivePath);
  if (archiveHash !== source.correspondingSourceSha256)
    throw new Error("FFmpeg corresponding-source archive is missing or has a different SHA-256 digest.");

  return manifest;
}

if (require.main === module) {
  const required = process.argv.includes("--required");
  verifyFfmpegBuild({ required }).then((manifest) => {
    if (!manifest) {
      process.stdout.write("No source-built Windows FFmpeg is present; pinned development tools remain in use.\n");
      return;
    }
    process.stdout.write(`Verified source-built FFmpeg ${manifest.ffmpeg.version}; matching source ZIP SHA-256 ${manifest.sources.correspondingSourceSha256}.\n`);
  }).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { verifyFfmpegBuild };
