"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const allowedPages = new Set(["chrome://extensions/", "brave://extensions/", "vivaldi://extensions/", "opera://extensions/", "edge://extensions/"]);
// Windows Chromium startup ignores some privileged URLs passed on the command
// line. Use ordinary browser-chrome accessibility, only on a newly launched
// foreground window owned by the selected browser. Never change browser policy.
async function openWindowsExtensionManager(executable, page) {
  if (!allowedPages.has(page) || !path.isAbsolute(executable))
    throw new Error("Invalid browser extension manager target.");
  const script = await fs.readFile(path.join(__dirname, "open-extension-manager.ps1"), "utf8");
  const powershell = path.join(process.env.SystemRoot || "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...process.env, DOWNBOUND_SETUP_BROWSER: executable, DOWNBOUND_SETUP_PAGE: page };
  const { stdout } = await run(powershell, ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    env, timeout: 20000, windowsHide: true, maxBuffer: 65536,
  });
  const result = JSON.parse(stdout.trim());
  if (result.page !== page || result.opened !== true || typeof result.navigationConfirmed !== "boolean")
    throw new Error("Unexpected browser navigation result.");
  return result;
}
module.exports = { openWindowsExtensionManager };
