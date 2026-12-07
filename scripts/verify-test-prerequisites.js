"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { resolveOpenSSL } = require("../tests/helpers");
const manifest = require("../src/shared/tools-manifest.json");
const { verifyFfmpegBuild } = require("./ffmpeg/verify-build");

async function verifyTestPrerequisites() {
  const key = process.platform + "-" + process.arch;
  const extractor = manifest.ytDlp.assets[key];
  const ffmpeg = manifest.ffmpeg.assets[key];
  if (!extractor || !ffmpeg) throw new Error("Unsupported test platform: " + key);
  const sourceBuild = process.platform === "win32"
    ? await verifyFfmpegBuild({ root: path.resolve(__dirname, "..") })
    : null;
  const tools = [
    ...ffmpeg.map(asset => ({
      name: asset.output,
      sha256: sourceBuild
        ? (asset.output === "ffmpeg.exe" ? sourceBuild.ffmpeg.sha256 : sourceBuild.ffprobe.sha256)
        : asset.sha256,
      args: ["-version"],
    })),
    { name: process.platform === "linux" ? "yt-dlp" : extractor.name, sha256: extractor.sha256, args: ["--version"] },
  ];
  for (const tool of tools) {
    const file = path.resolve(__dirname, "../bin", tool.name);
    const hash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    if (hash !== tool.sha256) throw new Error("Unverified test tool: " + tool.name);
    const version = execFileSync(file, tool.args, { encoding: "utf8", windowsHide: true, timeout: 20000 }).split(/\r?\n/)[0];
    console.log("Verified " + tool.name + ": " + version);
  }
  const version = execFileSync(resolveOpenSSL(), ["version"], { encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
  console.log("Verified TLS fixture prerequisite: " + version);
  const electron = require("electron");
  if (!fs.statSync(electron).isFile()) throw new Error("Electron runtime is missing");
  const { chromium } = require("@playwright/test");
  const browser = await chromium.launch({ channel: "chromium", headless: true, timeout: 30000 });
  try {
    const page = await browser.newPage();
    await page.setContent("<title>Downbound prerequisite</title>");
    if (await page.title() !== "Downbound prerequisite") throw new Error("Chromium smoke check failed");
    console.log("Verified Playwright Chromium: " + browser.version());
  } finally { await browser.close(); }
}
if (require.main === module) {
  verifyTestPrerequisites().catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { verifyTestPrerequisites };
