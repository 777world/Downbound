// Generic release packages intentionally contain no desktop secret. The
// desktop-prepared copy replaces this file with a per-browser credential.
globalThis.DOWNBOUND_CONFIG = Object.freeze({
  version: 2,
  browserId: "chrome",
  port: 29615,
});
globalThis.DOWNBOUND_BROWSER = "chrome";
