"use strict";
// The upstream NSIS batch shim changes argument quoting under secure
// cross-spawn. Use the same pinned toolset's native compiler instead.
// Never modify the download cache or use the shell to pass compiler arguments.
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");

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
  const { getMakeNsisPath } = require("app-builder-lib/out/toolsets/windows");
  const config = await fs.readFile(path.join(root, "electron-builder.yml"), "utf8");
  const pin = /^toolsets:\s*\r?\n[ \t]+nsis:[ \t]*(\d+\.\d+\.\d+)[ \t]*$/m.exec(config)?.[1];
  if (!pin) throw new Error("Missing pinned NSIS toolset.");
  const cli = require.resolve("electron-builder/out/cli/cli.js");
  if (args.some(a => !/^--config\.(?:directories\.output|electronDist)=.+$/.test(a)))
    throw new Error("Only output and Electron runtime path overrides are supported.");
  return withNativeNsis({
    resolveTool: () => getMakeNsisPath(pin),
    run: (dir) => {
      const result = spawnSync(process.execPath, [cli, "--win", "nsis", "portable", "--x64", "--publish", "never", ...args], {
        cwd: root, stdio: "inherit", env: { ...process.env, ELECTRON_BUILDER_NSIS_DIR: dir }, shell: false,
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error("Windows package build failed: " + (result.status ?? result.signal));
    },
  });
}
module.exports = { withNativeNsis, main };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
