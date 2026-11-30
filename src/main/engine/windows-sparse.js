const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const HELPER_NAME = "Downbound.SparseFile.exe";

async function helperPath() {
  const candidates = [
    process.resourcesPath &&
      path.join(process.resourcesPath, "bin", HELPER_NAME),
    path.resolve(__dirname, "../../../bin", HELPER_NAME),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next packaged or development location.
    }
  }
  return null;
}

async function setSparse(file, enabled) {
  if (process.platform !== "win32") return false;
  const helper = await helperPath();
  if (!helper) return false;

  try {
    await execFileAsync(helper, [enabled ? "--set" : "--clear", file], {
      windowsHide: true,
      timeout: 10_000,
      windowsVerbatimArguments: false,
    });
    return true;
  } catch {
    // Some Windows file systems do not support sparse files. Downloads remain
    // correct there and use the regular file path.
    return false;
  }
}

module.exports = { setSparse };
