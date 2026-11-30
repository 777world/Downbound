"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { PlaybackDownloadRouter } = require("./PlaybackDownloadRouter");

test("playback downloads retain the selected queue", async () => {
  const router = new PlaybackDownloadRouter();
  const submitted = [];
  const manager = {
    async addDownload(options) {
      submitted.push(options);
      return "download-one";
    },
  };
  const id = await router.enqueue(
    {
      sourceType: "hls",
      filename: "Clip.m3u8",
      postUrl: "https://social.example/post/one",
      url: "https://cdn.example/clip.m3u8",
      site: "instagram",
    },
    {
      queueId: "queue-work",
      savePath: "C:/Media",
      priority: "high",
      startImmediately: true,
    },
    manager,
  );

  assert.equal(id, "download-one");
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].queueId, "queue-work");
  assert.equal(submitted[0].savePath, "C:/Media");
  assert.equal(submitted[0].playbackSourceType, "hls");
  assert.equal(submitted[0].startImmediately, true);
});