const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isSocialAutoDownloadRequest,
  chooseHighestQualityVideo,
} = require("../src/main/media/SocialAutoDownload");

test("social auto-download is opt-in and limited to individual TikTok, Instagram, and Facebook video posts", () => {
  const request = (url) => ({ kind: "media", url, page: url });
  assert.equal(
    isSocialAutoDownloadRequest(
      request("https://www.tiktok.com/@creator/video/7234567890123456789"),
      true,
    ),
    true,
  );
  assert.equal(
    isSocialAutoDownloadRequest(
      request("https://www.instagram.com/reel/ABC123/"),
      true,
    ),
    true,
  );
  assert.equal(
    isSocialAutoDownloadRequest(
      request("https://www.facebook.com/watch/?v=123456789012345"),
      true,
    ),
    true,
  );
  assert.equal(
    isSocialAutoDownloadRequest(
      request("https://www.youtube.com/watch?v=abcdefghijk"),
      true,
    ),
    false,
  );
  assert.equal(
    isSocialAutoDownloadRequest(
      request("https://www.tiktok.com/@creator/video/7234567890123456789"),
      false,
    ),
    false,
  );
  assert.equal(
    isSocialAutoDownloadRequest(
      { ...request("https://www.tiktok.com/@creator/video/7234567890123456789"), privateSession: true },
      true,
    ),
    false,
  );
  assert.equal(
    isSocialAutoDownloadRequest(request("https://www.tiktok.com/en/"), true),
    false,
  );
});

test("social automatic selection chooses highest playable video and respects FFmpeg availability", () => {
  const info = {
    tools: { ffmpeg: false },
    formats: [
      { formatId: "2160", group: "video", height: 2160, mergeAudio: true },
      { formatId: "1080", group: "video", height: 1080, hasAudio: true },
      { formatId: "audio", group: "audio", bitrate: 320 },
    ],
  };
  assert.equal(chooseHighestQualityVideo(info).formatId, "1080");
  info.tools.ffmpeg = true;
  assert.equal(chooseHighestQualityVideo(info).formatId, "2160");
  assert.equal(chooseHighestQualityVideo({ ...info, live: true }), null);
});
