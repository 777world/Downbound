"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { resolveOpenSSL } = require("../tests/helpers");
const manifest = require("../src/shared/tools-manifest.json");

function verifyTestPrerequisites() {
  const key = process.platform + "-" + process.arch;
  const extractor = manifest.ytDlp.assets[key];
  const ffmpeg = manifest.ffmpeg.assets[key];
  if (!extractor || !ffmpeg) throw new Error("Unsupported test platform: " + key);
  const tools = [
    ...ffmpeg.map(asset => ({ name: asset.output, sha256: asset.sha256, args: ["-version"] })),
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
}
if (require.main === module) {
  try { verifyTestPrerequisites(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { verifyTestPrerequisites };
