"use strict";

// This desktop only needs clipboard permissions. Media decoding and native
// notifications do not require camera, microphone, geolocation or device access.
const CLIPBOARD = new Set(["clipboard-read", "clipboard-sanitized-write"]);
// Node pathToFileURL percent-encodes the tilde in Windows 8.3 paths;
// Chromium can report the same document with the literal tilde. RFC 3986
// unreserved characters have identical meaning in either representation.
// Never decode reserved delimiters, fold filename case, or resolve aliases
// to arbitrary paths. Only the exact registered file remains trusted.
function canonicalFilePath(url) {
  return url.pathname.replace(/%[0-9a-f]{2}/gi, escape => {
    const character = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /^[A-Za-z0-9._~-]$/.test(character) ? character : escape.toUpperCase();
  });
}
function trustedDocument(value, expected) {
  try {
    const url = new URL(value), target = new URL(expected);
    url.hash = ""; target.hash = "";
    if (url.href === target.href) return true;
    return url.protocol === "file:" && target.protocol === "file:" &&
      url.host === target.host && url.search === target.search &&
      canonicalFilePath(url) === canonicalFilePath(target);
  } catch { return false; }
}
const trustedRenderers = new WeakMap();
function isTrustedRendererSender(event, win) {
  try {
    if (!win || win.isDestroyed() || !event?.senderFrame) return false;
    const contents = win.webContents;
    const expected = trustedRenderers.get(contents);
    return !!expected && !contents.isDestroyed() &&
      event.sender === contents &&
      event.senderFrame === contents.mainFrame &&
      trustedDocument(event.senderFrame.url, expected) &&
      trustedDocument(contents.getURL(), expected);
  } catch { return false; }
}
function installRendererSecurity(contents, expected) {
  trustedRenderers.set(contents, expected);
  const allowed = (webContents, permission, details = {}, origin) => {
    if (webContents !== contents || contents.isDestroyed() ||
        !CLIPBOARD.has(permission) || details.isMainFrame === false ||
        !trustedDocument(contents.getURL(), expected)) return false;
    if (details.requestingUrl && !trustedDocument(details.requestingUrl, expected)) return false;
    if (origin && origin !== "file://" && origin !== "null" &&
        origin !== new URL(expected).origin) return false;
    if (origin && new URL(expected).protocol !== "file:" &&
        origin !== new URL(expected).origin) return false;
    return true;
  };
  contents.session.setPermissionRequestHandler((wc, permission, callback, details) =>
    callback(allowed(wc, permission, details)));
  contents.session.setPermissionCheckHandler((wc, permission, origin, details) =>
    allowed(wc, permission, details, origin));
  contents.session.setDevicePermissionHandler(() => false);
  contents.session.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  const deny = event => event.preventDefault();
  contents.on("will-attach-webview", deny);
  contents.on("will-navigate", deny);
  contents.on("will-frame-navigate", deny);
  contents.on("will-redirect", deny);
  // Explicit external links use the existing validated IPC action.
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}
module.exports = { trustedDocument, installRendererSecurity, isTrustedRendererSender };
