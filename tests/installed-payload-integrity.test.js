"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const {verifyInstalledPayload} = require("../scripts/windows/verify-installed-payload");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downbound-installed-payload-"));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const expectedDirectory = path.join(root, "expected"), installedDirectory = path.join(root, "installed");
  for (const dir of [expectedDirectory, installedDirectory]) {
    fs.mkdirSync(path.join(dir, "resources"), {recursive: true});
    fs.writeFileSync(path.join(dir, "Downbound.exe"), "app");
    fs.writeFileSync(path.join(dir, "LICENSE.electron.txt"), "license");
    fs.writeFileSync(path.join(dir, "resources", "app.asar"), "asar");
  }
  fs.writeFileSync(path.join(installedDirectory, "Downbound Uninstall.exe"), "shell");
  fs.writeFileSync(path.join(installedDirectory, "Uninstall Downbound.exe"), "engine");
  fs.writeFileSync(path.join(installedDirectory, "resources", "downbound-github-updates"), "nsis-github");
  fs.writeFileSync(path.join(installedDirectory, "resources", "package-type"), "nsis");
  fs.copyFileSync(path.join(__dirname, "../assets/icon.ico"), path.join(installedDirectory, "uninstallerIcon.ico"));
  const shellSha256 = crypto.createHash("sha256").update("shell").digest("hex").toUpperCase();
  return {expectedDirectory, installedDirectory, shellSha256, installerSha256: "A".repeat(64)};
}

test("installed payload verification matches every expected file and authentic shell", t => {
  const config = fixture(t);
  const result = verifyInstalledPayload(config);
  assert.equal(result.passed, true);
  assert.equal(result.expectedFiles, 3);
  assert.equal(result.matchedFiles, 3);
  assert.equal(result.brandedUninstallerHashMatches, true);
  assert.equal(result.packageTypeMatches, true);
  assert.equal(result.uninstallerIconMatches, true);
});

test("installed payload verification rejects corruption, missing and unexpected files", t => {
  const config = fixture(t);
  fs.writeFileSync(path.join(config.installedDirectory, "LICENSE.electron.txt"), "damaged");
  fs.rmSync(path.join(config.installedDirectory, "resources", "app.asar"));
  fs.writeFileSync(path.join(config.installedDirectory, "foreign.exe"), "unexpected");
  const result = verifyInstalledPayload(config);
  assert.equal(result.passed, false);
  assert.deepEqual(result.different, ["LICENSE.electron.txt"]);
  assert.deepEqual(result.missing, ["resources/app.asar"]);
  assert.deepEqual(result.unexpected, ["foreign.exe"]);
});

test("installed payload verification rejects an altered branded uninstaller and missing updater marker", t => {
  const config = fixture(t);
  fs.writeFileSync(path.join(config.installedDirectory, "Downbound Uninstall.exe"), "tampered");
  fs.rmSync(path.join(config.installedDirectory, "resources", "downbound-github-updates"));
  fs.rmSync(path.join(config.installedDirectory, "Uninstall Downbound.exe"));
  const result = verifyInstalledPayload(config);
  assert.equal(result.passed, false);
  assert.equal(result.brandedUninstallerHashMatches, false);
  assert.equal(result.engineUninstallerPresent, false);
  assert.equal(result.updaterMarkerMatches, false);
});

test("release assembly requires installer-bound fresh, reinstall and updater repair evidence", () => {
  const harness = fs.readFileSync(path.join(__dirname, "../scripts/windows/test-installers.ps1"), "utf8");
  const assembly = fs.readFileSync(path.join(__dirname, "../scripts/windows/assemble-release.ps1"), "utf8");
  assert.match(harness, /require a disposable Windows CI account/);
  assert.match(harness, /embeddedResourcesVerified/);
  assert.match(harness, /Assert-InstalledPayload \$exeDir 'exe-first-install'/);
  assert.match(harness, /Assert-InstalledPayload \$exeDir 'exe-reinstall'/);
  assert.match(harness, /WriteAllText\(\$repairFile,[\s\S]*?Run-Checked \$exePackage @\('\/S','\/currentuser','--updated',[\s\S]*?Assert-InstalledPayload \$exeDir 'exe-updater-repair'/);
  assert.match(assembly, /Release installer differs from the installer that passed verification/);
  assert.match(assembly, /'freshInstall','reinstall','updaterRepair'/);
  assert.match(assembly, /integrity\.matchedFiles -ne \$integrity\.expectedFiles/);
  assert.match(assembly, /integrity\.installerSha256 -cne \$overall\.installerWrapper\.finalSha256/);
});

test("installed payload verification rejects missing or altered NSIS-generated metadata", t => {
  const config = fixture(t);
  fs.writeFileSync(path.join(config.installedDirectory, "resources", "package-type"), "nsis-web");
  fs.writeFileSync(path.join(config.installedDirectory, "uninstallerIcon.ico"), "altered");
  const result = verifyInstalledPayload(config);
  assert.equal(result.passed, false);
  assert.equal(result.packageTypeMatches, false);
  assert.equal(result.uninstallerIconMatches, false);
  fs.rmSync(path.join(config.installedDirectory, "resources", "package-type"));
  fs.rmSync(path.join(config.installedDirectory, "uninstallerIcon.ico"));
  assert.equal(verifyInstalledPayload(config).passed, false);
});