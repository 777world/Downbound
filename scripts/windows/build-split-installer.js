"use strict";

// Builds the per-user NSIS engine, compressed branded WPF shell, and native
// integrity-checking launcher as one redistributable setup executable.
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "../..");
const maxInstallerBytes = 160_000_000, localTestInstallerBytes = 173_015_040;
const stableSevenZipVersion = "1.0.0";
const pinnedDecoderSha256 = "223B873C50380FE9A39F1A22B6ABF8D46DB506E1C08D08312902F6F3CD1F7AC3";

function fail(message) { throw new Error(message); }
function sha256(data) { return crypto.createHash("sha256").update(data).digest("hex").toUpperCase(); }
async function hashFile(file) { return sha256(await fs.readFile(file)); }
function within(base, target) {
  const relative = path.relative(base, target);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}
function quoteResource(file) { return `"${path.resolve(file).replaceAll("\\", "\\\\")}"`; }
function cppHash(name, hash) {
  const bytes = hash.match(/.{2}/g).map(byte => `0x${byte}`).join(", ");
  return `inline constexpr std::array<unsigned char, 32> ${name} = {${bytes}};`;
}
function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) fail(`${path.basename(executable)} exited with ${result.status ?? result.signal}.`);
}
function parseArgs(args) {
  const result = { outputDir: path.join(root, "dist"), enginePath: null, skipPortable: false, localTestSize: false };
  for (const arg of args) {
    if (arg === "--skip-portable") result.skipPortable = true;
    else if (arg === "--local-test-size") result.localTestSize = true;
    else if (arg.startsWith("--output-dir=")) result.outputDir = path.resolve(root, arg.slice("--output-dir=".length));
    else if (arg.startsWith("--reuse-engine=")) result.enginePath = path.resolve(arg.slice("--reuse-engine=".length));
    else fail(`Unsupported build-split-installer option: ${arg}`);
  }
  if (result.enginePath && !result.skipPortable)
    fail("--reuse-engine is an isolated packaging check; add --skip-portable to avoid rebuilding packages.");
  if (!within(root, result.outputDir)) fail("Installer output must remain inside the checkout.");
  return result;
}

function buildResourceScript(files, version) {
  const versionParts = version.split(".").map(Number);
  if (versionParts.length !== 3 || versionParts.some(part => !Number.isInteger(part) || part < 0 || part > 65535))
    fail(`Invalid numeric product version: ${version}`);
  const [major, minor, patch] = versionParts;
  return `#include <windows.h>\r\nLANGUAGE LANG_ENGLISH, SUBLANG_ENGLISH_US\r\n` +
    `1 ICON ${quoteResource(files.icon)}\r\n` +
    `101 RCDATA ${quoteResource(files.archive)}\r\n` +
    `102 RCDATA ${quoteResource(files.engine)}\r\n` +
    `103 RCDATA ${quoteResource(files.decoder)}\r\n` +
    `104 RCDATA ${quoteResource(files.license)}\r\n` +
    `105 RCDATA ${quoteResource(files.copying)}\r\n` +
    `1 VERSIONINFO\r\nFILEVERSION ${major},${minor},${patch},0\r\nPRODUCTVERSION ${major},${minor},${patch},0\r\n` +
    `FILEFLAGSMASK 0x3fL\r\nFILEFLAGS 0x0L\r\nFILEOS VOS_NT_WINDOWS32\r\nFILETYPE VFT_APP\r\nFILESUBTYPE 0\r\nBEGIN\r\n` +
    ` BLOCK "StringFileInfo"\r\n BEGIN\r\n  BLOCK "040904b0"\r\n  BEGIN\r\n` +
    `   VALUE "CompanyName", "Downbound Team\\0"\r\n` +
    `   VALUE "FileDescription", "Downbound Setup\\0"\r\n` +
    `   VALUE "FileVersion", "${version}\\0"\r\n` +
    `   VALUE "InternalName", "Downbound.Setup\\0"\r\n` +
    `   VALUE "OriginalFilename", "Downbound Setup.exe\\0"\r\n` +
    `   VALUE "ProductName", "Downbound\\0"\r\n` +
    `   VALUE "ProductVersion", "${version}\\0"\r\n` +
    `  END\r\n END\r\n BLOCK "VarFileInfo"\r\n BEGIN\r\n  VALUE "Translation", 0x409, 1200\r\n END\r\nEND\r\n`;
}

async function compilerBatch(workDir, finalExe) {
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const vswhere = path.join(programFilesX86, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  let installPath = process.env.VSINSTALLDIR;
  if (!installPath && fsSync.existsSync(vswhere)) {
    const result = spawnSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8", shell: false });
    if (result.status === 0) installPath = result.stdout.trim();
  }
  if (!installPath) installPath = path.join(programFilesX86, "Microsoft Visual Studio", "2022", "BuildTools");
  const vcvars = path.join(installPath, "VC", "Auxiliary", "Build", "vcvars64.bat");
  if (!fsSync.existsSync(vcvars)) fail(`Visual Studio x64 C++ Build Tools were not found at ${vcvars}.`);
  const finalPath = path.resolve(finalExe);
  const batchPath = path.join(workDir, "compile-launcher.cmd");
  const batch = [
    "@echo off",
    `call "${vcvars}"`,
    "if errorlevel 1 exit /b 1",
    `cd /d "${workDir}"`,
    "if errorlevel 1 exit /b 1",
    "rc.exe /nologo /fo launcher.res launcher.rc",
    "if errorlevel 1 exit /b 1",
    `cl.exe /nologo /std:c++20 /O2 /MT /EHsc /W4 /WX /DUNICODE /D_UNICODE launcher.cpp launcher.res /link /SUBSYSTEM:WINDOWS /MANIFESTUAC:"level='asInvoker' uiAccess='false'" /OUT:"${finalPath}" bcrypt.lib advapi32.lib shell32.lib user32.lib`,
    "if errorlevel 1 exit /b 1",
  ].join("\r\n") + "\r\n";
  await fs.writeFile(batchPath, batch, "utf8");
  run("cmd.exe", ["/d", "/c", batchPath], { cwd: workDir });
}

async function getPinned7za(version) {
  const dist = path.dirname(require.resolve("app-builder-lib"));
  const moduleFile = path.join(dist, "toolsets", "7zip.js");
  const toolset = await import(pathToFileURL(moduleFile).href);
  if (typeof toolset.setSevenZipVersion === "function") toolset.setSevenZipVersion(version);
  else if (version !== stableSevenZipVersion) fail(`Installed electron-builder uses the pinned ${stableSevenZipVersion} 7-Zip toolset.`);
  if (typeof toolset.getPath7za !== "function") fail("Installed electron-builder does not expose its pinned 7-Zip toolset.");
  const sevenZip = process.env.DOWNBOUND_7ZA_PATH || await toolset.getPath7za();
  if (!fsSync.existsSync(sevenZip)) fail("Pinned 7-Zip toolset did not provide 7za.exe.");
  const digest = await hashFile(sevenZip);
  if (digest !== pinnedDecoderSha256)
    fail(`Pinned 7za.exe hash mismatch: expected ${pinnedDecoderSha256}, received ${digest}.`);
  return sevenZip;
}

async function main(args = process.argv.slice(2)) {
  if (process.platform !== "win32") fail("The split Windows installer can only be built on Windows.");
  const options = parseArgs(args);
  const sizeLimit = options.localTestSize ? localTestInstallerBytes : maxInstallerBytes;
  const packageJson = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const builderVersion = packageJson.devDependencies?.["electron-builder"];
  if (builderVersion !== "26.18.0") fail("Split release builds require the audited stable electron-builder 26.18.0 toolset.");
  const sevenZipVersion = stableSevenZipVersion;

  const artifacts = path.join(root, "installer", "artifacts");
  await fs.mkdir(artifacts, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(artifacts, "split-installer-"));
  let succeeded = false;
  try {
    const engineBuildDir = path.join(workDir, "engine-build");
    const portableBuildDir = path.join(workDir, "portable-build");
    await fs.mkdir(options.outputDir, { recursive: true });
    if (!options.enginePath) {
      run(process.execPath, [path.join(root, "scripts", "windows", "build-nsis.js"), "--split-engine", `--config.directories.output=${engineBuildDir}`]);
    }
    let enginePath = options.enginePath || path.join(engineBuildDir, "Downbound Setup.exe");
    if (!fsSync.existsSync(enginePath)) fail(`The raw NSIS engine is missing: ${enginePath}`);
    if (!options.skipPortable) {
      run(process.execPath, [path.join(root, "scripts", "windows", "build-nsis.js"), "--portable-only", `--config.directories.output=${portableBuildDir}`]);
      await fs.copyFile(path.join(portableBuildDir, "Downbound Portable.exe"), path.join(options.outputDir, "Downbound Portable.exe"));
    }

    const engineBytes = (await fs.stat(enginePath)).size;
    const engineSha256 = await hashFile(enginePath);
    const outputEngine = path.join(workDir, "Downbound Setup.engine.exe");
    await fs.copyFile(enginePath, outputEngine);
    enginePath = outputEngine;
    if (!options.enginePath) {
      const unpacked = path.join(engineBuildDir, "win-unpacked");
      if (!fsSync.existsSync(path.join(unpacked, "Downbound.exe"))) fail("NSIS build did not produce the unpacked application.");
      const appOutput = path.join(options.outputDir, "win-unpacked");
      if (fsSync.existsSync(appOutput)) await fs.rm(appOutput, { recursive: true, force: true });
      await fs.cp(unpacked, appOutput, { recursive: true, force: true });
    }

    const dotnetArgs = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "scripts", "windows", "build-setup-ui.ps1"), "-EnginePath", enginePath];
    if (process.env.DOWNBOUND_DOTNET_PATH) dotnetArgs.push("-DotnetPath", process.env.DOWNBOUND_DOTNET_PATH);
    if (process.env.DOWNBOUND_DOTNET_CLI_HOME) dotnetArgs.push("-DotnetCliHome", process.env.DOWNBOUND_DOTNET_CLI_HOME);
    if (process.env.DOWNBOUND_NUGET_PACKAGES) dotnetArgs.push("-NugetPackagesPath", process.env.DOWNBOUND_NUGET_PACKAGES);
    run("powershell.exe", dotnetArgs, { cwd: root });
    const shellPath = path.join(root, "installer", "publish", "Downbound.Setup.exe");
    const shellBytes = (await fs.stat(shellPath)).size;
    const shellSha256 = await hashFile(shellPath);

    const sevenZipPath = await getPinned7za(sevenZipVersion);
    const toolsetRoot = process.env.DOWNBOUND_7ZA_PATH
      ? path.dirname(sevenZipPath)
      : path.dirname(path.dirname(sevenZipPath));
    const licensePath = path.join(toolsetRoot, "LICENSE.txt");
    const copyingPath = path.join(toolsetRoot, "COPYING");
    for (const file of [licensePath, copyingPath]) if (!fsSync.existsSync(file)) fail(`Required 7-Zip license file missing: ${file}`);
    const archivePath = path.join(workDir, "shell.7z");
    const shellCopy = path.join(workDir, "Downbound.Setup.exe");
    const decoderCopy = path.join(workDir, "7za.exe");
    await fs.copyFile(shellPath, shellCopy);
    await fs.copyFile(sevenZipPath, decoderCopy);
    await fs.copyFile(licensePath, path.join(workDir, "LICENSE.txt"));
    await fs.copyFile(copyingPath, path.join(workDir, "COPYING"));
    // Measured on the self-contained WPF shell: simpler LZMA2 reduced both
    // archive size and extraction time. Keep the independent size/hash gates.
    run(sevenZipPath, ["a", "-t7z", archivePath, "Downbound.Setup.exe", "-mx=5", "-m0=LZMA2:d=16m", "-ms=on", "-mtm=off", "-mta=off"], { cwd: workDir });
    run(sevenZipPath, ["t", archivePath], { cwd: workDir });

    const archiveBytes = (await fs.stat(archivePath)).size;
    const archiveSha256 = await hashFile(archivePath);
    const decoderBytes = (await fs.stat(decoderCopy)).size;
    const decoderSha256 = await hashFile(decoderCopy);
    const launcherSource = path.join(root, "installer", "launcher", "launcher.cpp");
    const icon = path.join(root, "assets", "icon.ico");
    const launcherWork = path.join(workDir, "launcher");
    await fs.mkdir(launcherWork);
    const resourceFiles = {
      icon,
      archive: archivePath,
      engine: enginePath,
      decoder: decoderCopy,
      license: path.join(workDir, "LICENSE.txt"),
      copying: path.join(workDir, "COPYING"),
    };
    const header = [
      "#pragma once",
      "#include <array>",
      "#include <cstdint>",
      `inline constexpr std::uint64_t kArchiveSize = ${archiveBytes}ULL;`,
      cppHash("kArchiveHash", archiveSha256),
      `inline constexpr std::uint64_t kEngineSize = ${engineBytes}ULL;`,
      cppHash("kEngineHash", engineSha256),
      `inline constexpr std::uint64_t kDecoderSize = ${decoderBytes}ULL;`,
      cppHash("kDecoderHash", decoderSha256),
      `inline constexpr std::uint64_t kShellSize = ${shellBytes}ULL;`,
      cppHash("kShellHash", shellSha256),
      "",
    ].join("\r\n");
    await fs.copyFile(launcherSource, path.join(launcherWork, "launcher.cpp"));
    await fs.writeFile(path.join(launcherWork, "payload_config.h"), header, "utf8");
    await fs.writeFile(path.join(launcherWork, "launcher.rc"), buildResourceScript(resourceFiles, packageJson.version), "utf8");

    const stagedExe = path.join(workDir, "Downbound Setup.exe");
    await compilerBatch(launcherWork, stagedExe);
    const finalPath = path.join(options.outputDir, "Downbound Setup.exe");
    const finalInfo = await fs.stat(stagedExe);
    const finalSha256 = await hashFile(stagedExe);
    if (finalInfo.size >= sizeLimit)
      fail(`Optimized setup is ${finalInfo.size} bytes; it must be smaller than ${sizeLimit}.`);
    await fs.copyFile(stagedExe, finalPath);
    await fs.rm(`${finalPath}.blockmap`, { force: true });

    const report = {
      format: "split-resource-launcher",
      wrapped: true,
      product: "Downbound",
      installerExperience: "Black branded WPF shell extracted from an integrity-verified split payload",
      installationEngine: "Electron Builder NSIS (per-user x64)",
      installer: path.relative(root, finalPath).replaceAll("\\", "/"),
      fileBytes: finalInfo.size,
      logicalEnd: finalInfo.size,
      finalSha256,
      engineBytes,
      engineSha256,
      shellBytes,
      shellSha256,
      shellArchiveBytes: archiveBytes,
      shellArchiveSha256: archiveSha256,
      decoderBytes,
      decoderSha256,
      targetBytes: sizeLimit,
      marginBytes: sizeLimit - finalInfo.size,
    };
    const reportPath = path.join(root, "test-results", "windows", "installer-wrapper.json");
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`Split installer: ${finalPath}`);
    console.log(`Size: ${finalInfo.size} bytes (target < ${sizeLimit}; margin ${report.marginBytes} bytes)`);
    console.log(`SHA-256: ${finalSha256}`);
    console.log(`NSIS engine: ${engineBytes} bytes, SHA-256 ${engineSha256}`);
    console.log(`WPF shell: ${shellBytes} bytes, SHA-256 ${shellSha256}`);
    succeeded = true;
  } finally {
    if (succeeded) await fs.rm(workDir, { recursive: true, force: true });
    else console.error(`Split build staging files retained for diagnosis: ${workDir}`);
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main, buildResourceScript };
