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
  const nsisModule = path.join(path.dirname(require.resolve("app-builder-lib")), "toolsets", "nsis.js");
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
async function main(args) {
  if (process.platform !== "win32") throw new Error("Windows packaging requires Windows.");
  if (process.env.ELECTRON_BUILDER_NSIS_DIR || process.env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR)
    throw new Error("Clear custom NSIS paths before building the pinned release toolset.");
  const getMakeNsisPath = await loadNsisResolver();
  const config = await fs.readFile(path.join(root, "electron-builder.yml"), "utf8");
  const pin = /^toolsets:\s*\r?\n[ \t]+nsis:[ \t]*(\d+\.\d+\.\d+)[ \t]*$/m.exec(config)?.[1];
  if (!pin) throw new Error("Missing pinned NSIS toolset.");
  const cli = resolveElectronBuilderCli();
  if (args.some(a => !/^--config\.(?:directories\.output|electronDist)=.+$/.test(a)))
    throw new Error("Only output and Electron runtime path overrides are supported.");
  return withNativeNsis({
    resolveTool: () => getMakeNsisPath(pin, root),
    run: (dir) => {
      // v27 removed ELECTRON_BUILDER_NSIS_DIR. Point the toolset at this
      // native-only copy instead; it has no makensis.cmd shim, so the builder
      // resolves Bin/makensis.exe and sets NSISDIR to the copy.
      const toolsetUrl = pathToFileURL(dir).href;
      const result = spawnSync(process.execPath, [cli, "--win", "nsis", "portable", "--x64", "--publish", "never", `--config.toolsets.nsis.url=${toolsetUrl}`, ...args], {
        cwd: root, stdio: "inherit", env: { ...process.env }, shell: false,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error("Windows package build failed: " + (result.status ?? result.signal));
    },
  });
}
module.exports = { withNativeNsis, main, loadNsisResolver, resolveElectronBuilderCli };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
