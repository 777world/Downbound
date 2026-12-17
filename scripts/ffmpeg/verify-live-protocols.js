"use strict";
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
function inputProtocols(text) {
  const names = new Set();
  let input = false;
  for (const line of String(text).split(/\r?\n/)) {
    const value = line.trim();
    if (value === "Input:") { input = true; continue; }
    if (value === "Output:") { input = false; continue; }
    if (input && /^[a-z0-9_+.-]+$/i.test(value)) names.add(value);
  }
  return names;
}
function missingInputProtocols(text) {
  const protocols = inputProtocols(text);
  return ["file", "http", "https", "tcp", "tls"].filter(name => !protocols.has(name));
}
async function verifyLiveRecordingProtocols(binPath, execute = run) {
  const executable = path.resolve(binPath, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  const result = await execute(executable, ["-hide_banner", "-protocols"], {
    encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 256 * 1024,
  });
  const missing = missingInputProtocols(result.stdout);
  if (missing.length) {
    const error = new Error("FFmpeg cannot support HTTPS live recording; missing input protocols: " + missing.join(", "));
    error.code = "FFMPEG_LIVE_PROTOCOLS_MISSING";
    throw error;
  }
  return {passed:true, protocols:[...inputProtocols(result.stdout)].sort()};
}
module.exports = { inputProtocols, missingInputProtocols, verifyLiveRecordingProtocols };
if (require.main === module) {
  verifyLiveRecordingProtocols(process.argv[2] || path.resolve(__dirname,"../../bin"))
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

