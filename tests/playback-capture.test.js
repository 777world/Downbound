const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
  PlaybackCapture,
  CAPTURE_AGE_MS,
  safeStream,
} = require("../src/main/media/PlaybackCapture");

const post = "https://www.tiktok.com/@creator/video/7234567890123456789";
const stream = "https://v16.tiktokcdn.com/clip.mp4?signature=temporary";
const captureBinding = "tiktok-post-v1";

test("playback cache accepts only authenticated public TikTok video captures", () => {
  const cache = new PlaybackCapture();
  assert.equal(
    cache.record({
      captureBinding,
      url: stream,
      pageUrl: "https://example.net/watch",
      mimeType: "video/mp4",
      source: "chrome",
    }),
    null,
  );
  assert.equal(
    cache.record({
      captureBinding,
      url: "http://127.0.0.1:8080/video.mp4",
      pageUrl: post,
      mimeType: "video/mp4",
      source: "chrome",
    }),
    null,
  );
  assert.equal(
    cache.record({
      captureBinding,
      url: stream,
      pageUrl: post,
      mimeType: "application/dash+xml",
      source: "chrome",
    }),
    null,
  );
  assert.equal(safeStream("https://localhost/private.mp4"), null);
  assert.equal(safeStream("https://user:pass@cdn.example.com/file.mp4"), null);
  assert.equal(cache.find(post), null);
  const found = cache.record({
    captureBinding,
    url: stream,
    pageUrl: post + "?utm_source=share",
    mimeType: "video/mp4",
    source: "chrome",
    title: "A public TikTok",
  });
  assert.ok(found.id);
  assert.equal(found.postUrl, post);
  assert.equal(found.label, "Current browser playback");
  assert.equal(
    Object.hasOwn(found, "url"),
    false,
    "Never expose the expiring signed media URL to the renderer",
  );
  assert.equal(cache.find(post).id, found.id);
  const selection = cache.resolve(post, found.id);
  assert.equal(selection.url, stream);
  assert.equal(selection.filename, "TikTok-7234567890123456789.mp4");
  assert.deepEqual(selection.headers, {
    Accept: "*/*",
    Referer: "https://www.tiktok.com/",
  });
  cache.close();
  assert.equal(cache.find(post), null);
});

test("playback cache deduplicates variants, expires promptly and cannot cross posts", () => {
  let now = 1_000_000;
  const cache = new PlaybackCapture({ now: () => now });
  const result = cache.record({
    captureBinding,
    url: stream,
    pageUrl: post,
    mimeType: "video/mp4",
    source: "edge",
  });
  const again = cache.record({
    captureBinding,
    url: stream,
    pageUrl: post,
    mimeType: "video/mp4",
    source: "edge",
  });
  assert.equal(again.id, result.id);
  assert.throws(
    () =>
      cache.resolve(
        "https://www.tiktok.com/@creator/video/7234567890123456788",
        result.id,
      ),
    /expired/,
  );
  now += CAPTURE_AGE_MS + 1;
  assert.equal(cache.find(post), null);
  assert.throws(() => cache.resolve(post, result.id), /expired/);
});

test("playback cache stays bounded even on media-heavy feeds", () => {
  const cache = new PlaybackCapture();
  for (let i = 0; i < 100; i++) {
    const url =
      "https://www.tiktok.com/@creator/video/" +
      String(7234567890123456789n + BigInt(i));
    cache.record({
      captureBinding,
      url: "https://media.example.com/" + i + ".mp4",
      pageUrl: url,
      mimeType: "video/mp4",
      source: "chrome",
    });
  }
  assert.equal(cache.posts.size, 40);
});

test("an earlier capture cannot be queued after a different stream replaces it", () => {
  const cache = new PlaybackCapture();
  const capture = {
    captureBinding,
    url: stream,
    pageUrl: post,
    mimeType: "video/mp4",
    source: "edge",
  };
  const previous = cache.record(capture);
  const nextUrl = "https://v16.tiktokcdn.com/other.mp4";
  const latest = cache.record({ ...capture, url: nextUrl });
  assert.notEqual(latest.id, previous.id);
  assert.throws(() => cache.resolve(post, previous.id), /expired/);
  assert.equal(cache.resolve(post, latest.id).url, nextUrl);
  const replay = cache.record(capture);
  assert.notEqual(replay.id, previous.id);
  assert.throws(() => cache.resolve(post, previous.id), /expired/);
});

test("desktop rejects a capture whose explicit CDN post ID contradicts the requested post", () => {
  const cache = new PlaybackCapture();
  const capture = {
    captureBinding,
    pageUrl: post,
    mimeType: "video/mp4",
    source: "helium",
  };
  const valid = cache.record({ ...capture, url: stream });
  assert.ok(valid);
  assert.equal(
    cache.record({
      ...capture,
      url: "https://v16.tiktokcdn.com/other.mp4?item_id=7234567890123456788",
    }),
    null,
  );
  assert.equal(
    cache.find(post).id,
    valid.id,
    "a rejected capture cannot replace the correct one",
  );
  assert.equal(cache.resolve(post, valid.id).url, stream);
});

test("short-lived social captures route exact Instagram playback without exposing signed URLs to the renderer", () => {
  const cache = new PlaybackCapture();
  const captureId = "123e4567-e89b-12d3-a456-426614174000";
  const postUrl = "https://www.instagram.com/reel/AbC123/";
  const streamUrl =
    "https://scontent-lhr6-2.cdninstagram.com/v/t50.2886-16/clip.mp4?token=secret";
  const captured = cache.record({
    captureBinding: "social-playback-v1",
    captureId,
    postUrl,
    streamUrl,
    mimeType: "video/mp4",
    sourceType: "progressive",
    width: 720,
    height: 1280,
    duration: 13,
    title: "A Reel",
    active: true,
    source: "brave",
    headers: { Cookie: "session=temporary", Referer: postUrl },
  });
  assert.equal(captured.captureId, captureId);
  assert.equal(captured.height, 1280);
  assert.equal(Object.hasOwn(captured, "url"), false);
  assert.equal(JSON.stringify(captured).includes("token=secret"), false);
  assert.throws(
    () => cache.resolve(postUrl, captureId, "chrome"),
    /expired or changed/,
  );
  const selected = cache.resolve(postUrl, captureId, "brave");
  assert.equal(selected.url, streamUrl);
  assert.equal(selected.filename, "Instagram-AbC123.mp4");
  assert.equal(selected.headers.Cookie, "session=temporary");
  assert.equal(selected.headers.Referer, postUrl);
});

test("captured response hints stay private and remain bound to the exact signed resource", () => {
  let now = 2_000_000;
  const cache = new PlaybackCapture({ now: () => now });
  const responseBody = Buffer.from("known fixture bytes");
  const instagramStream =
    "https://scontent.cdninstagram.com/reel/clip.mp4?token=temporary";
  const captureId = "123e4567-e89b-12d3-a456-426614174002";
  const publicCapture = cache.record({
    captureBinding: "social-playback-v1",
    captureId,
    postUrl: "https://www.instagram.com/reel/AbC123/",
    streamUrl: instagramStream,
    mimeType: "video/mp4",
    sourceType: "progressive",
    active: true,
    source: "chrome",
    responseMetadata: {
      statusCode: 200,
      totalSize: responseBody.length,
      etag: '"capture-v1"',
      checksum: createHash("sha256").update(responseBody).digest("hex"),
      observedAt: now,
    },
  });

  assert.equal(publicCapture.estimatedSize, responseBody.length);
  assert.equal(Object.hasOwn(publicCapture, "responseMetadata"), false);
  assert.equal(JSON.stringify(publicCapture).includes(instagramStream), false);
  assert.equal(JSON.stringify(publicCapture).includes("capture-v1"), false);
  const selected = cache.resolve(publicCapture.postUrl, captureId, "chrome");
  assert.equal(selected.responseMetadata.totalSize, responseBody.length);
  assert.equal(selected.responseMetadata.etag, '"capture-v1"');
  assert.equal(
    selected.responseMetadata.sha256,
    createHash("sha256").update(responseBody).digest("hex"),
  );

  const refreshed = cache.record({
    captureBinding: "social-playback-v1",
    captureId: "123e4567-e89b-12d3-a456-426614174003",
    postUrl: publicCapture.postUrl,
    streamUrl: instagramStream,
    mimeType: "video/mp4",
    active: true,
    source: "chrome",
  });
  assert.equal(refreshed.estimatedSize, responseBody.length);
  assert.equal(
    cache.resolve(refreshed.postUrl, refreshed.captureId, "chrome")
      .responseMetadata.etag,
    '"capture-v1"',
  );

  now += CAPTURE_AGE_MS + 1;
  assert.equal(cache.find(publicCapture.postUrl), null);
});

test("adaptive playback resolves only as a manifest and retains verified resolution metadata", () => {
  const cache = new PlaybackCapture();
  const postUrl = "https://www.facebook.com/watch/?v=123456789012345";
  const captureId = "123e4567-e89b-12d3-a456-426614174001";
  const capture = cache.record({
    captureBinding: "social-playback-v1",
    captureId,
    postUrl,
    streamUrl:
      "https://video.xx.fbcdn.net/v/t42.1790-2/manifest.m3u8?token=secret",
    mimeType: "application/vnd.apple.mpegurl",
    width: 1280,
    height: 720,
    duration: 20,
    active: true,
    source: "chrome",
  });
  assert.equal(capture.sourceType, "hls");
  const selected = cache.resolve(postUrl, captureId, "chrome");
  assert.equal(selected.sourceType, "hls");
  assert.equal(selected.height, 720);
  assert.equal(selected.filename, "Facebook-123456789012345.mp4");

  const dashUrl = "https://www.facebook.com/watch/?v=987654321098765";
  const dash = cache.record({
    captureBinding: "social-playback-v1",
    captureId: "123e4567-e89b-12d3-a456-426614174010",
    postUrl: dashUrl,
    streamUrl: "https://video.xx.fbcdn.net/v/manifest.mpd?token=secret",
    mimeType: "application/dash+xml",
    active: true,
    source: "chrome",
  });
  assert.equal(dash.sourceType, "dash");
  assert.equal(
    cache.resolve(dashUrl, dash.captureId, "chrome").filename,
    "Facebook-987654321098765.mp4",
  );
});
