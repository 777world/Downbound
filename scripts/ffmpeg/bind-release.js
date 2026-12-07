"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { verifyFfmpegBuild } = require("./verify-build");

async function bindRelease(root = path.resolve(__dirname, "../..")) {
  const manifestPath = path.join(root, "bin", "FFmpeg-BUILD.json");
  const original = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const current = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/u.test(current) || !/^\d+\.\d+\.\d+$/u.test(original.appVersion))
    throw new Error("Invalid release or dependency version.");
  const verified = await verifyFfmpegBuild({ root, required: true, dependencyVersion: original.appVersion });
  for (const name of ["FFmpeg-LICENSE.txt", "FFmpeg-x264-LICENSE.txt", "FFmpeg-x265-LICENSE.txt", "FFmpeg-SOURCE.txt"]) {
    const info = await fs.stat(path.join(root, "bin", name));
    if (!info.isFile() || !info.size) throw new Error("Missing FFmpeg notice: " + name);
  }
  // Only release-specific references change. Binary and corresponding-source bytes stay unchanged.
  if (verified.appVersion !== current) {
    verified.appVersion = current;
    verified.sources.correspondingSourceUrl = "https://github.com/777world/Downbound/releases/download/v" + current + "/" + verified.sources.correspondingSourceAsset;
    const temporary = manifestPath + ".tmp";
    try {
      await fs.writeFile(temporary, JSON.stringify(verified, null, 2) + "\n", { flag: "wx" });
      await fs.rename(temporary, manifestPath);
    } catch (error) {
      if (error.code !== "EEXIST") await fs.rm(temporary, { force: true });
      throw error;
    }
  }
  return verifyFfmpegBuild({ root, required: true });
}

if (require.main === module) bindRelease().then((manifest) => {
  console.log("Verified FFmpeg dependency for Downbound " + manifest.appVersion + ".");
}).catch((error) => { console.error(error.message); process.exitCode = 1; });

module.exports = { bindRelease };
