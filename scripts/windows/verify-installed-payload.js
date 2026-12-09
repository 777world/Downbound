"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

function inventory(root) {
  const resolved = path.resolve(root);
  if (!fs.lstatSync(resolved).isDirectory() || fs.lstatSync(resolved).isSymbolicLink())
    throw new Error("Payload root must be a regular directory.");
  const result = new Map();
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const target = path.join(dir, entry.name);
      const name = path.relative(resolved, target).split(path.sep).join("/");
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile()) {
        const bytes = fs.readFileSync(target);
        result.set(name, {bytes: bytes.length, sha256: sha256(bytes)});
      } else throw new Error("Unexpected nonregular payload entry: " + name);
    }
  }
  visit(resolved);
  return result;
}

function verifyInstalledPayload({expectedDirectory, installedDirectory, shellSha256, installerSha256}) {
  for (const digest of [shellSha256, installerSha256]) {
    if (!/^[0-9A-F]{64}$/.test(digest)) throw new Error("Invalid installer or shell hash.");
  }
  const expected = inventory(expectedDirectory);
  const actual = inventory(installedDirectory);
  if (!expected.has("Downbound.exe") || !expected.has("resources/app.asar"))
    throw new Error("Unpacked application baseline is incomplete.");
  const missing = [], different = [], unexpected = [];
  for (const [name, value] of expected) {
    const match = actual.get(name);
    if (!match) missing.push(name);
    else if (match.bytes !== value.bytes || match.sha256 !== value.sha256) different.push(name);
  }
  const extras = new Set(["Downbound Uninstall.exe", "Uninstall Downbound.exe", "resources/downbound-github-updates", "resources/package-type", "uninstallerIcon.ico"]);
  for (const name of actual.keys()) if (!expected.has(name) && !extras.has(name)) unexpected.push(name);
  const brandedUninstallerHashMatches = actual.get("Downbound Uninstall.exe")?.sha256 === shellSha256;
  const engineUninstallerPresent = (actual.get("Uninstall Downbound.exe")?.bytes ?? 0) > 0;
  const updaterMarkerMatches = actual.get("resources/downbound-github-updates")?.sha256 === sha256(Buffer.from("nsis-github"));
  // The pinned NSIS template creates these two files at install time, outside
  // win-unpacked. Verify their exact contents rather than ignoring them.
  const packageTypeMatches = actual.get("resources/package-type")?.sha256 === sha256(Buffer.from("nsis"));
  const iconSha256 = sha256(fs.readFileSync(path.resolve(__dirname, "../../assets/icon.ico")));
  const uninstallerIconMatches = actual.get("uninstallerIcon.ico")?.sha256 === iconSha256;
  const passed = !missing.length && !different.length && !unexpected.length &&
    brandedUninstallerHashMatches && engineUninstallerPresent && updaterMarkerMatches &&
    packageTypeMatches && uninstallerIconMatches;
  return {passed, installerSha256, expectedFiles: expected.size,
    matchedFiles: expected.size - missing.length - different.length,
    expectedBytes: Array.from(expected.values()).reduce((sum, value) => sum + value.bytes, 0),
    missing, different, unexpected, brandedUninstallerHashMatches, engineUninstallerPresent, updaterMarkerMatches, packageTypeMatches, uninstallerIconMatches};
}

if (require.main === module) {
  try {
    const [expectedDirectory, installedDirectory, shellSha256, installerSha256, reportPath] = process.argv.slice(2);
    if (!reportPath || process.argv.length !== 7) throw new Error("Expected five payload verification arguments.");
    const result = verifyInstalledPayload({expectedDirectory, installedDirectory, shellSha256, installerSha256});
    fs.writeFileSync(reportPath, JSON.stringify(result, null, 2) + "\n");
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {verifyInstalledPayload};
