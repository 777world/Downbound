"use strict";
// The upstream NSIS batch shim changes argument quoting under secure
// cross-spawn. Use the same pinned toolset's native compiler instead.
// Never modify the download cache or use the shell to pass compiler arguments.
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");

async function loadNsisResolver() {
  const appBuilderDist = path.dirname(require.resolve("app-builder-lib"));
  const nsisModule = [
    path.join(appBuilderDist, "toolsets", "nsis.js"),
    path.join(appBuilderDist, "toolsets", "windows.js"),
  ].find((candidate) => fsSync.existsSync(candidate));
  if (!nsisModule) throw new Error("The installed builder does not contain its NSIS tool resolver.");
  const { getMakeNsisPath } = await import(pathToFileURL(nsisModule).href);
  if (typeof getMakeNsisPath !== "function") throw new Error("The installed builder does not expose its NSIS tool resolver.");
  return getMakeNsisPath;
}

function resolveElectronBuilderCli() {
  const cli = path.resolve(path.dirname(require.resolve("electron-builder")), "..", "cli.js");
  if (!fsSync.existsSync(cli)) throw new Error("The installed electron-builder CLI was not found at " + cli);
  return cli;
}

async function withNativeNsis({ resolveTool, run, tempRoot = os.tmpdir() }) {
  const tool = await resolveTool();
  if (path.basename(tool.path).toLowerCase() !== "makensis.cmd")
    throw new Error("Unexpected NSIS bundle entrypoint; review the pinned toolset.");
  const bundle = path.dirname(tool.path);
  const source = path.join(bundle, "windows");
  const temp = await fs.mkdtemp(path.join(tempRoot, "downbound-nsis-"));
  try {
    await fs.cp(source, temp, { recursive: true });
    await fs.copyFile(path.join(bundle, "elevate.exe"), path.join(temp, "elevate.exe"));
    const compiler = path.join(temp, "Bin", "makensis.exe");
    const handle = await fs.open(compiler, "r");
    try {
      const magic = Buffer.alloc(2);
      const { bytesRead } = await handle.read(magic, 0, 2, 0);
      if (bytesRead !== 2 || magic.toString() !== "MZ")
        throw new Error("Pinned native NSIS compiler missing or invalid.");
    } finally { await handle.close(); }
    return await run(temp);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function withBcj2NsisArchive(run) {
  const appBuilderDist = path.dirname(require.resolve("app-builder-lib"));
  const target = [
    path.join(appBuilderDist, "targets", "win", "nsis", "NsisTarget.js"),
    path.join(appBuilderDist, "targets", "nsis", "NsisTarget.js"),
  ].find((candidate) => fsSync.existsSync(candidate));
  if (!target) throw new Error("The installed builder does not contain its NSIS target module.");
  const original = await fs.readFile(target);
  const source = original.toString("utf8");
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const legacy = [...source.matchAll(/(^[ \t]*)installTimeDecodable: true,/gm)];
  if (legacy.length !== 1) {
    const isAlreadyOptimized = /dictSize:\s*128,\s*installTimeDecodable:\s*false,/.test(source);
    if (isAlreadyOptimized) return run();
    throw new Error("Pinned electron-builder NSIS archive options changed; refusing an unreviewed compression patch.");
  }
  const indent = legacy[0][1];
  const patched = source.replace(legacy[0][0], `${indent}dictSize: 128,${newline}${indent}installTimeDecodable: false,`);
  await fs.writeFile(target, patched, "utf8");
  try {
    return await run();
  } finally {
    await fs.writeFile(target, original);
  }
}

async function main(args) {
  if (process.platform !== "win32") throw new Error("Windows packaging requires Windows.");
  if (process.env.ELECTRON_BUILDER_NSIS_DIR || process.env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR)
    throw new Error("Clear custom NSIS paths before building the pinned release toolset.");
  const splitEngine = args.includes("--split-engine");
  const portableOnly = args.includes("--portable-only");
  if (splitEngine && portableOnly) throw new Error("Choose either --split-engine or --portable-only.");
  const builderArgs = args.filter(arg => arg !== "--split-engine" && arg !== "--portable-only");
  const targets = splitEngine ? ["nsis"] : portableOnly ? ["portable"] : ["nsis", "portable"];
  const getMakeNsisPath = await loadNsisResolver();
  const config = await fs.readFile(path.join(root, "electron-builder.yml"), "utf8");
  const pin = /^toolsets:\s*\r?\n[ \t]+nsis:[ \t]*(\d+\.\d+\.\d+)[ \t]*$/m.exec(config)?.[1];
  if (!pin) throw new Error("Missing pinned NSIS toolset.");
  const packageJson = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  if (packageJson.devDependencies?.["electron-builder"] !== "26.18.0")
    throw new Error("Windows packaging requires the audited stable electron-builder 26.18.0 release.");
  if (splitEngine && !/^  differentialPackage:[ \t]*false[ \t]*$/m.test(config))
    throw new Error("Split-engine packaging requires a non-differential NSIS payload.");
  if (splitEngine && /^  extraFiles:/m.test(config))
    throw new Error("Split-engine packaging must not embed a second WPF uninstaller in win.extraFiles.");
  const cli = resolveElectronBuilderCli();
  if (builderArgs.some(a => !/^--config\.(?:directories\.output|electronDist)=.+$/.test(a)))
    throw new Error("Only output and Electron runtime path overrides are supported.");
  const build = () => withNativeNsis({
    resolveTool: () => getMakeNsisPath(pin, root),
    run: (dir) => {
      // Use the stable resolver's supported directory override. The copied
      // bundle contains the native compiler, plugins, and NSIS includes.
      const result = spawnSync(process.execPath, [cli, "--win", ...targets, "--x64", "--publish", "never", ...builderArgs], {
        cwd: root,
        stdio: "inherit",
        env: {
          ...process.env,
          ELECTRON_BUILDER_NSIS_DIR: dir,
          ...(splitEngine ? { ELECTRON_BUILDER_7Z_FILTER: "BCJ2" } : {}),
        },
        shell: false,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error("Windows package build failed: " + (result.status ?? result.signal));
    },
  });
  return splitEngine ? withBcj2NsisArchive(build) : build();
}
module.exports = { withNativeNsis, withBcj2NsisArchive, main, loadNsisResolver, resolveElectronBuilderCli };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
