const test = require("node:test");
const assert = require("node:assert/strict");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const {
  PlaybackDownloadRouter,
} = require("../src/main/media/PlaybackDownloadRouter");
const { temporary } = require("./helpers");

test("progressive social playback goes straight to the existing HTTP task with the post URL as its public source", async (t) => {
  const folder = await temporary(t);
  const manager = new DownloadManager({
    tempPath: folder,
    settings: { defaultDownloadPath: folder, autoStartDownloads: false },
  });
  t.after(() => manager.shutdown());
  const router = new PlaybackDownloadRouter();
  const postUrl = "https://www.tiktok.com/@creator/video/7234567890123456789";
  const streamUrl = "https://v16.tiktokcdn.com/clip.mp4?signature=temporary";
  const id = await router.enqueue(
    {
      sourceType: "progressive",
      url: streamUrl,
      postUrl,
      filename: "TikTok-7234567890123456789.mp4",
      mimeType: "video/mp4",
      headers: { Accept: "*/*", Referer: postUrl, Cookie: "session=temporary" },
    },
    { page: postUrl, source: "chrome" },
    manager,
  );
  const internal = manager.requireItem(id);
  assert.equal(internal.url, postUrl);
  assert.equal(internal.playbackUrl, streamUrl);
  assert.equal(internal.playbackRequired, true);
  assert.equal(internal.sessionHeaders.Cookie, "session=temporary");
  const publicItem = manager.getAll()[0];
  assert.equal(publicItem.url, postUrl);
  assert.equal(Object.hasOwn(publicItem, "playbackUrl"), false);
  assert.equal(manager.createEngine(internal).url, streamUrl);
});

test("adaptive social manifests queue through the native HTTP transfer engine", async () => {
  const queued = [];
  const manager = { addDownload: async (input) => { queued.push(input); return `job-${queued.length}`; } };
  const router = new PlaybackDownloadRouter();
  const postUrl = "https://www.instagram.com/reel/AbC123/";
  const manifest =
    "https://scontent.cdninstagram.com/reel/master.m3u8?token=temporary";
  const hls = {
    sourceType: "hls",
    site: "instagram",
    url: manifest,
    postUrl,
    filename: "Instagram-AbC123.m3u8",
    mimeType: "application/vnd.apple.mpegurl",
    title: "Instagram Reel",
    headers: { Referer: postUrl, "User-Agent": "Browser", Cookie: "session=temporary" },
  };
  assert.equal(await router.enqueue(hls, { page: postUrl }, manager), "job-1");
  const hlsJob = queued[0];
  assert.equal(hlsJob.url, postUrl);
  assert.equal(hlsJob.playbackUrl, manifest);
  assert.equal(hlsJob.playbackSourceType, "hls");
  assert.equal(hlsJob.playbackSite, "instagram");
  assert.equal(hlsJob.filename, "Instagram-AbC123.mp4");
  assert.equal(hlsJob.kind, undefined);
  assert.equal(hlsJob.headers.Cookie, "session=temporary");

  const dashUrl = "https://scontent.cdninstagram.com/reel/manifest.mpd?token=temporary";
  await router.enqueue({ ...hls, sourceType: "dash", url: dashUrl, mimeType: "application/dash+xml" }, { page: postUrl }, manager);
  assert.equal(queued[1].playbackSourceType, "dash");
  assert.equal(queued[1].playbackUrl, dashUrl);
  assert.equal(queued[1].filename, "Instagram-AbC123.mp4");
});
