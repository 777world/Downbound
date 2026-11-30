const { test } = require("node:test");
const assert = require("node:assert/strict");

test("link intake uses host boundaries and distinguishes direct media and torrent files", async () => {
  const { classifyLink } =
    await import("../src/renderer/utils/link-intake.mjs");
  assert.equal(
    classifyLink("https://www.youtube.com/watch?v=123").kind,
    "media",
  );
  assert.equal(
    classifyLink("https://youtube.com.example.org/watch").kind,
    "file",
  );
  assert.equal(
    classifyLink("https://example.org/?site=youtube.com").kind,
    "file",
  );
  assert.equal(
    classifyLink("https://vimeo.com/download/clip.mp4?token=abc").kind,
    "file",
  );
  assert.equal(
    classifyLink("https://example.org/open.torrent?token=abc").kind,
    "torrent",
  );
  assert.equal(
    classifyLink("magnet:?xt=urn:btih:ABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD")
      .kind,
    "torrent",
  );
  assert.equal(classifyLink("magnet:?dn=missing-hash"), null);
  assert.equal(classifyLink("file:///C:/private.txt"), null);
});

test("multiline intake opens a review and retains invalid rows for feedback", async () => {
  const { BATCH_LIMIT, openLinkIntake } =
    await import("../src/renderer/utils/link-intake.mjs");
  let modal;
  const ui = {
    setAddModal: (value) => {
      modal = value;
    },
    setDetails() {},
  };
  assert.equal(
    openLinkIntake("# Uri list\r\nhttps://example.org/a.zip\r\ninvalid", ui),
    true,
  );
  assert.deepEqual(modal, {
    batch: true,
    text: "https://example.org/a.zip\ninvalid",
  });
  const links = Array.from(
    { length: BATCH_LIMIT + 2 },
    (_, index) => `https://example.org/${index}`,
  ).join("\n");
  assert.equal(openLinkIntake(links, ui), true);
  assert.equal(modal.text.split("\n").length, BATCH_LIMIT + 1);
});

test("equivalent hexadecimal and Base32 torrent hashes share a batch identity", async () => {
  const { classifyLink } = await import("../src/renderer/utils/link-intake.mjs");
  const hex = "6162636465666768696a6b6c6d6e6f7071727374";
  const base32 = "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U";
  const first = classifyLink("magnet:?xt=urn:btih:" + hex + "&dn=one");
  const second = classifyLink("magnet:?xt=urn:btih:" + base32 + "&tr=https://tracker.example");
  assert.equal(first.key, second.key);
  assert.equal(second.key, "urn:btih:" + hex);
  assert.notEqual(classifyLink("magnet:?xt=urn:btih:" + "A".repeat(32)).key, second.key);
  assert.equal(classifyLink("magnet:?xt=urn:btih:" + base32.toLowerCase()).key, first.key);
});

test("ambiguous magnet links with conflicting BitTorrent identities are rejected", async () => {
  const { classifyLink } = await import("../src/renderer/utils/link-intake.mjs");
  const first = "a".repeat(40), second = "b".repeat(40);
  assert.equal(classifyLink("magnet:?xt=urn:btih:" + first + "&xt=urn:btih:" + second), null);
  assert.equal(classifyLink("magnet:?xt=urn:btih:" + first + "&xt=urn:btih:" + first).key, "urn:btih:" + first);
});

test("archive item pages are routed to Media Studio while file URLs remain direct downloads", async () => {
  const { classifyLink, isArchiveItem } = await import("../src/renderer/utils/link-intake.mjs");
  assert.equal(classifyLink("https://archive.org/details/public-item").kind,"media");
  assert.equal(classifyLink("https://www.archive.org/details/clip.mp4").kind,"media");
  assert.equal(classifyLink("https://archive.org/download/public-item/clip.mp4").kind,"file");
  assert.equal(isArchiveItem("https://archive.org/details/a%2Fb"),false);
  assert.equal(isArchiveItem("https://archive.org.evil.test/details/public-item"),false);
});

test("SFTP links require individual authenticated file intake and reject embedded secrets", async()=>{
  const {classifyLink}=await import("../src/renderer/utils/link-intake.mjs");
  assert.deepEqual(classifyLink("sftp://example.com/file.zip"),{url:"sftp://example.com/file.zip",kind:"file",key:"sftp://example.com/file.zip",kinds:["file"],requiresAuth:true});
  for(const url of ["sftp://a:b@example.com/file.zip","sftp://example.com/file.zip?secret=x","sftp://example.com/","sftp://example.com/a%00b"])
    assert.equal(classifyLink(url),null);
});

test("PeerTube canonical video pages enter Media Studio; unrelated short links remain direct",async()=>{
  const {classifyLink,isPeerTubeItem}=await import("../src/renderer/utils/link-intake.mjs");
  const url="https://video.blender.org/w/pAQiVCgv2CsLg79KKXUoMw";
  assert.equal(classifyLink(url).kind,"media");
  assert.equal(isPeerTubeItem("https://video.blender.org/videos/watch/bf1f3fb5-b119-4f9f-9930-8e20e892b898"),true);
  assert.equal(classifyLink("https://video.blender.org/download/web-videos/file.mp4").kind,"file");
  assert.equal(isPeerTubeItem("https://127.0.0.1/w/pAQiVCgv2CsLg79KKXUoMw"),false);
  assert.equal(isPeerTubeItem("https://example.com/w/short"),false);
});
