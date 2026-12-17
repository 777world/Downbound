const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(
  path.resolve(__dirname, "../src/renderer/pages/BrowserPage.jsx"),
  "utf8",
);
const mediaPage = fs.readFileSync(
  path.resolve(__dirname, "../src/renderer/pages/MediaPage.jsx"),
  "utf8",
);
const mediaToolsCard = fs.readFileSync(
  path.resolve(__dirname, "../src/renderer/components/MediaToolsCard.jsx"),
  "utf8",
);

test("browser integration keeps extension link and folder actions available", () => {
  assert.match(source, /browser\?\.packagePath \|\| null/);
  assert.match(source, /copy\(browser\.extensionsPage\)/);
  assert.match(source, /browser\.copyExtensionPage/);
  assert.match(source, /label=\{t\("browser\.copyFolder"\)\}/);
  assert.match(source, /label=\{t\("browser\.openFolder"\)\}/);
  assert.match(source, /disabled=\{!api\.desktop \|\| !packageReady\}/);
});

test("yt-dlp auto-install shows progress instead of a missing-tools error", () => {
  assert.match(mediaToolsCard, /busy\s*\?\s*t\("media\.toolsCard\.preparing"\)/);
  assert.match(mediaPage, /mediaToolsBusy\s*\?\s*t\("media\.toolsCard\.preparing"\)/);
  assert.match(mediaPage, /tools\.ytdlp\s*\?\s*"ready"\s*:\s*"optional"/);
  assert.match(mediaPage, /t\("media\.engineMissing"\)/);
  assert.doesNotMatch(mediaPage, /<ErrorBanner>\{t\("media\.engineMissingBanner"\)\}/);
  assert.match(mediaToolsCard, /error\s*&&\s*<ErrorBanner>/);
});

test("Media Studio offers a browser capture only for the selected TikTok post", async () => {
  const { captureForPost } = await import("../src/renderer/utils/playback-capture.mjs");
  const path = "/@creator/video/7234567890123456789";
  const capture = { id: "stream-A", postUrl: "https://www.tiktok.com" + path };
  assert.equal(captureForPost(capture, "https://m.tiktok.com" + path + "/?lang=en"), capture);
  for (const input of [
    "https://www.tiktok.com/@creator/video/7234567890123456788",
    "https://www.tiktok.com" + path.replace("@creator", "@someone_else"),
    "https://www.tiktok.com/foryou?from=" + path,
    "https://example.org" + path,
    "https://www.tiktok.com.evil.example" + path,
    "",
  ]) assert.equal(captureForPost(capture, input), null, input);
});

test("tutorial links open on first run and remain accessible externally without embedded content", () => {
  assert.match(source, /<details className="browser-guides" open={!settings.firstRunCompleted}>/);
  assert.match(source, /openHelpVideo\("https:\/\/www\.youtube\.com\/watch\?v=jrJ0kYSQAlk"\)/);
  assert.match(source, /openHelpVideo\("https:\/\/www\.youtube\.com\/watch\?v=lzJW8I6n3Yw&t=26s"\)/);
  assert.doesNotMatch(source, /<iframe|setGuide\(/);
  assert.match(source, /navigation\?\.navigationConfirmed === false/);
});
