"use strict";
// The ten additional yt-dlp sites: exact host and video-route matching only,
// and access restrictions stop analysis without any fallback or bypass.
const test = require("node:test"), assert = require("node:assert/strict");
const { extractorMediaSite, publicExtractorArgs, publicMediaSite } = require("../src/extension/site-downloads");
const { MediaDetector } = require("../src/main/media/MediaDetector");
const { UniversalMediaProvider } = require("../src/main/media/UniversalMediaProvider");

const SITES = [
  ["pornhub", "https://www.pornhub.com/view_video.php?viewkey=ph0123456789abc", "https://www.pornhub.com/users/someone", "PornHub"],
  ["xvideos", "https://www.xvideos.com/video.abc123/title", "https://www.xvideos.com/profiles/x", "XVideos"],
  ["youporn", "https://www.youporn.com/watch/1234567/title/", "https://www.youporn.com/channel/x/", "YouPorn"],
  ["redtube", "https://www.redtube.com/1234567", "https://www.redtube.com/channel/x", "RedTube"],
  ["xhamster", "https://xhamster.com/videos/some-title-123", "https://xhamster.com/users/x", "XHamster"],
  ["bilibili", "https://www.bilibili.com/video/BV1xx411c7mD", "https://www.bilibili.com/anime/", "BiliBili"],
  ["niconico", "https://www.nicovideo.jp/watch/sm9", "https://www.nicovideo.jp/user/1", "niconico"],
  ["bitchute", "https://www.bitchute.com/video/AbCdEf123/", "https://www.bitchute.com/channel/x/", "BitChute"],
  ["ted", "https://www.ted.com/talks/some_talk_name", "https://www.ted.com/speakers/x", "TedTalk"],
  ["odysee", "https://odysee.com/@channel:1/video-name:2", "https://odysee.com/$/settings/x", "lbry"],
];

test("each additional site matches only its exact host and video route", () => {
  for (const [id, good, badPath, extractors] of SITES) {
    const u = new URL(good);
    assert.equal(extractorMediaSite(good), id, good);
    assert.equal(publicMediaSite(good), null, good);
    assert.deepEqual(publicExtractorArgs(good), ["--use-extractors", extractors], good);
    const lookalikes = [
      good.replace(u.hostname, u.hostname + ".attacker.example"),
      good.replace(u.hostname, "evil-" + u.hostname.replace(/^www\./, "")),
      good.replace(u.hostname, u.hostname.replace(/\.[a-z]+$/, ".net")),
      good.replace("https:", "http:"),
      good.replace(u.hostname, "user:pw@" + u.hostname),
      good.replace(u.hostname, u.hostname + ":8443"),
      badPath,
      u.origin + "/",
    ];
    for (const bad of lookalikes) {
      assert.equal(extractorMediaSite(bad), null, bad);
      assert.deepEqual(publicExtractorArgs(bad), [], bad);
    }
  }
  // Arbitrary websites never become yt-dlp targets.
  for (const other of ["https://example.com/watch/123", "https://anime.example.org/video/BV1xx411c7mD"])
    assert.equal(extractorMediaSite(other), null);
});

test("login, age, consent and anti-bot refusals stop analysis without fallback", async () => {
  const messages = [
    "ERROR: [PornHub] ph0123: HTTP Error 403: Forbidden",
    "ERROR: This video is age-restricted; sign in to confirm your age",
    "ERROR: [BiliBili] login required",
    "ERROR: Please complete the consent form to continue",
    "ERROR: Cloudflare anti-bot challenge",
  ];
  for (const [, url] of SITES) for (const message of messages) {
    const universal = [];
    const detector = new MediaDetector({
      wrapper: { async getFormats() { throw new Error(message); }, async availability() { return { ytdlp: true, ffmpeg: true }; } },
      universalProvider: new UniversalMediaProvider({ requestImpl: async (u) => { universal.push(u); throw new Error("must not be fetched"); } }),
      logger: { warn() {}, info() {} },
    });
    // Recognised refusals are labelled; unrecognised ones (consent) surface as-is.
    // Neither may trigger the generic fallback.
    const labelled = !/consent/.test(message);
    await assert.rejects(detector.getFormats(url), (error) => labelled ? error.code === "PROVIDER_ACCESS_REQUIRED" : error.code !== "PROVIDER_EXTRACTION_FAILED" && error.code !== "MEDIA_NOT_FOUND", `${url} ${message}`);
    assert.deepEqual(universal, [], `${url} ${message}`);
  }
});
