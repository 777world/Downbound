const test = require("node:test");
const assert = require("node:assert/strict");
const { isTorrentAddress, isCompletedTorrentFile, openCompletedTorrent } = require("../src/renderer/utils/torrent-file-action.mjs");

test("torrent URL and file handoffs are not treated as media pages", () => {
  assert.equal(isTorrentAddress("https://files.example/test.torrent?token=1"), true);
  assert.equal(isTorrentAddress("C:\\Downloads\\test.torrent"), true);
  assert.equal(isTorrentAddress("https://example.test/watch?v=123", "bundle.torrent"), true);
  assert.equal(isTorrentAddress("https://example.test/video.mp4"), false);
});

test("completed torrent metadata only opens when the user chooses its torrent action", () => {
  const item = { status: "completed", kind: "file", filename: "seed.torrent", filePath: "C:\\Downloads\\seed.torrent" };
  assert.equal(isCompletedTorrentFile(item), true);
  const calls = [];
  assert.equal(openCompletedTorrent(item, { setActiveTab: (tab) => calls.push(tab), setAddModal: (modal) => calls.push(modal) }), true);
  assert.equal(calls[0], "torrent");
});
