const fs = require("node:fs/promises");
const path = require("node:path");
const { zipSync, strToU8 } = require("fflate");
const { browsers } = require("../src/main/browser-integration/catalog");
const root = path.resolve(__dirname, "..");
const source = path.join(root, "src/extension");
const output = path.join(root, "dist-extension");
const version = require("../package.json").version;
const assets = path.join(root, "release-assets");
const files = [
  "background.js",
  "download-interceptor.js",
  "download-preferences.js",
  "overlay-preferences.js",
  "stream-detection.js",
  "media-attribution.js",
  "website-frame-identity.js",
  "media-mse-main.js",
  "social-links.js",
  "site-downloads.js",
  "image-collection.js",
  "image-gallery.js",
  "browser-transfer.js",
  "content.js",
  "generated-blob-main.js",
  "social-hydration-main.js",
  "injector.js",
  "config.js",
  "popup.html",
  "popup.css",
  "scan-recovery-policy.js",
  "scan-assistant.js",
  "scan-recovery-ui.js",
  "popup.js",
  "popup-enhancements.js",
  "popup-activity.js",
  "icons/icon16.png",
  "icons/icon48.png",
  "icons/icon128.png",
  "icons/wordmark.png",
  "icons/wordmark-black.png",
];
async function build(family) {
  const dest = path.join(output, family);
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(path.join(dest, "icons"), { recursive: true });
  for (const file of files)
    await fs.copyFile(path.join(source, file), path.join(dest, file));
  const manifest = JSON.parse(
    await fs.readFile(
      path.join(
        source,
        family === "firefox" ? "manifest-firefox.json" : "manifest.json",
      ),
      "utf8",
    ),
  );
  manifest.version = version.replace(/-rc\.(\d+)$/, ".$1");
  if (family === "chromium") manifest.version_name = version;
  await fs.writeFile(
    path.join(dest, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  if (family === "firefox")
    await fs.writeFile(
      path.join(dest, "config.js"),
      `globalThis.DOWNBOUND_CONFIG = Object.freeze({ version: 2, browserId: "firefox", port: 29615 });\nglobalThis.DOWNBOUND_BROWSER = "firefox";\n`,
    );
  return dest;
}
async function packageBrowser(browser) {
  const folder = path.join(
    output,
    browser.family === "firefox" ? "firefox" : "chromium",
  );
  const entries = {};
  for (const file of [...files, "manifest.json"])
    entries[file] = new Uint8Array(await fs.readFile(path.join(folder, file)));
  entries["config.js"] = strToU8(
    `globalThis.DOWNBOUND_CONFIG = Object.freeze({ version: 2, browserId: ${JSON.stringify(browser.id)}, port: 29615 });\nglobalThis.DOWNBOUND_BROWSER = ${JSON.stringify(browser.id)};\n`,
  );
  const instructions = `# Downbound ${version} — ${browser.name}\n\n${browser.family === "firefox" ? "UNSIGNED DEVELOPMENT PACKAGE. In about:debugging → This Firefox → Load Temporary Add-on select manifest.json. It unloads when Firefox restarts. Permanent installation requires Mozilla signing; this ZIP is NOT a signed XPI." : `Extract this ZIP to a permanent folder. Open ${browser.page}, enable Developer mode, choose Load unpacked, and select the extracted folder. This is not a signed store CRX. Do not delete the folder while using the extension.`}\n\nIn the Downbound desktop application open Browser integration, select ${browser.name}, and choose Set up. Load the browser-specific folder prepared by the app when possible: it contains a private per-user credential and connects directly without native-host discovery. Open the extension popup and Reconnect. Only a successful handshake is a verified connection.\n\nGeneric release ZIPs contain no secret. On first use they can bootstrap through the automatically registered native adapter; afterward they reconnect directly. If bootstrap is unavailable, copy this browser's recovery key into Connection & pairing, save, and reconnect. Never share this key.\n\nRight-click a file link → Download with Downbound. Use Analyze media in Downbound for video pages; choose quality and destination in Media studio. The popup lists detected HTTP media. Same-origin generated Blob files are streamed to Downbound in bounded chunks up to 8 GiB without buffering the entire file in memory. When a direct HTTP(S) request is rejected, Downbound can retry once through the browser network stack and stream the response into the desktop queue, using the site's cookie preference and the originating page as referrer. If that retry cannot complete, the extension presents an explicit Save with browser action; it never silently sends a failed transfer to the browser's Downloads folder. Browser-assisted requests do not bypass sign-in, CAPTCHA, DRM or other access controls. Filename, referer and browser user agent may be forwarded. Site cookies are on by default for matching HTTP(S) hosts; use the Cookies switch at the top of the popup to opt out per site. Use Browser download preferences to switch to manual handoff or keep a site in the browser. When enabled, session cookies are sent ONLY to your local Downbound app so it can authorize the download; the headers stay on your computer except when sent to the download website. Downbound can keep unfinished sessions in encrypted local storage for up to 12 hours when OS credential protection is available. The headers are excluded from download history, renderer events and logs, and removed on completion, cancellation or authentication failure. Short or unpausable downloads stay in the browser. Private file downloads can be handed off when the extension is allowed in private windows and can identify the private cookie store. Private job metadata and credentials stay in memory. Ambiguous handoffs remain paused until reconnection to prevent duplicates.\n\nUpdate: replace files in this same permanent folder and Reload on the extensions page, or rerun desktop Set up to refresh its prepared folder. Firefox Add-ons installations update in Firefox. A Firefox temporary development add-on must be loaded again.\n\nTroubleshooting and browser-specific compatibility: https://github.com/777world/Downbound/blob/main/docs/NATIVE_MESSAGING.md\n\nPermissions: nativeMessaging (cold-start/bootstrap fallback only); storage (preferences and the per-browser local credential); tabs (active page and detections); contextMenus (explicit send actions); downloads (pause, cancel and erase native entries during handoff); cookies + HTTP(S) host access (optional target-URL cookie handoff and media response inspection); webRequest (media response types). No password access, browser profile edits, enterprise policies or forced installation.\n`;
  entries["INSTALL.md"] = strToU8(instructions);
  const name = `Downbound-${browser.id}-${version}.zip`;
  await fs.writeFile(path.join(assets, name), zipSync(entries, { level: 9 }));
  console.log(`Packaged ${browser.name}: ${name}`);
}
(async () => {
  await fs.mkdir(assets, { recursive: true });
  await Promise.all([build("chromium"), build("firefox")]);
  for (const browser of browsers) await packageBrowser(browser);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
