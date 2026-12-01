"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
test("native bootstrap preserves the verified connection and stores direct credentials",()=>{
  const source=fs.readFileSync("src/extension/background.js","utf8");
  assert.match(source,/pairingKey = message\.pairingToken/);
  assert.match(source,/provisionedProtocol: 2/);
  assert.doesNotMatch(source,/scheduleNativeUpgrade|directUpgradeTimer/);
  assert.match(source,/if \(pairingKey\) startWebSocket\(generation\)/);
  assert.match(source,/!connecting && !reconnectTimer/);
});

test("browser download handoff supports explicit links from any HTTP(S) page", () => {
  const background = fs.readFileSync("src/extension/background.js", "utf8");
  const content = fs.readFileSync("src/extension/content.js", "utf8");
  assert.match(content, /document\.addEventListener\([\s\S]*"a\[href\],button/);
  assert.match(content, /type: "browser-download-fallback"/);
  assert.match(background, /message\.type === "browser-download-fallback"/);
  assert.match(background, /api\.downloads\.download\(options\)/);
  assert.match(background, /message\.type === "browser-payload"[\s\S]*validUrl\(sender\.url\)/);
  assert.doesNotMatch(background, /!globalThis\.DownboundSiteDownloads\.providerFor\(sender\.url\)/);
  assert.match(background, /ambiguous: Boolean\(error\.ambiguous\)/);
});
