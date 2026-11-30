const test = require("node:test");
const assert = require("node:assert/strict");
const { socialSite, postLink } = require("../src/extension/social-links");

test("Instagram preloads resolve numeric media identity in streamed JSON records", () => {
  const {
    metaEmbeddedPlaybackSourcesFromData,
  } = require("../src/extension/social-links");
  const post = "https://www.instagram.com/reel/Next/";
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const id = [..."Next"]
    .reduce(
      (value, character) => value * 64n + BigInt(alphabet.indexOf(character)),
      0n,
    )
    .toString();
  const rendition = {
    url: "https://video.cdninstagram.com/next.mp4",
    width: 720,
    height: 1280,
  };
  const data =
    JSON.stringify({
      data: {
        items: [{ pk: id, id: `${id}_100`, video_versions: [rendition] }],
      },
    }) +
    "\n" +
    JSON.stringify({ extensions: { is_final: true } });
  const sources = metaEmbeddedPlaybackSourcesFromData(post, data);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].streamUrl, rendition.url);
  const conflict = JSON.stringify({
    pk: id,
    code: "Other",
    video_versions: [rendition],
  });
  assert.deepEqual(metaEmbeddedPlaybackSourcesFromData(post, conflict), []);
  const mismatched = JSON.stringify({
    pk: id,
    id: "123_100",
    video_versions: [rendition],
  });
  assert.deepEqual(metaEmbeddedPlaybackSourcesFromData(post, mismatched), []);
});

test("Facebook browser tracks require audio belonging to the same video", () => {
  const {
    facebookPairedPlaybackSources,
  } = require("../src/extension/social-links");
  const post = "https://www.facebook.com/watch/?v=123";
  const track = (id, codec, name) => {
    const efg = Buffer.from(
      JSON.stringify({ video_id: id, vencode_tag: codec }),
    ).toString("base64url");
    return `https://video.xx.fbcdn.net/${name}.mp4?efg=${efg}&bytestart=0&byteend=999`;
  };
  const video = track(123, "dash_av1_video", "video");
  const audio = track(123, "dash_aac_audio", "audio");
  assert.deepEqual(facebookPairedPlaybackSources(post, [video]), []);
  assert.deepEqual(
    facebookPairedPlaybackSources(post, [
      video,
      track(456, "dash_aac_audio", "other"),
    ]),
    [],
  );
  const choices = facebookPairedPlaybackSources(post, [audio, video]);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].sourceType, "dash");
  assert.ok(choices[0].audioStreamUrl.includes("/audio.mp4?"));
  assert.equal(
    new URL(choices[0].streamUrl).searchParams.has("bytestart"),
    false,
  );
});

test("a Facebook reel manifest offers complete video tracks with matching audio", () => {
  const {
    metaDashTrackChoices,
    browserPlaybackChoices,
    validatePlaybackSelection,
  } = require("../src/extension/social-links");
  const element = (localName, attrs = {}, children = [], textContent = "") => ({
    localName,
    children,
    textContent,
    hasAttribute: (key) => key in attrs,
    getAttribute: (key) => attrs[key] ?? null,
  });
  const representation = (url, attrs = {}) =>
    element("Representation", attrs, [element("BaseURL", {}, [], url)]);
  const root = element("MPD", { type: "static" }, [
    element("Period", {}, [
      element("AdaptationSet", { mimeType: "video/mp4" }, [
        representation("https://video.fbcdn.net/1080.mp4", { height: "1080" }),
        representation("https://video.fbcdn.net/720.mp4", { height: "720" }),
        representation(
          "https://video.fbcdn.net/360.mp4?bytestart=0&byteend=524287",
          { height: "360" },
        ),
      ]),
      element("AdaptationSet", { mimeType: "audio/mp4" }, [
        representation("https://audio.fbcdn.net/audio.m4a"),
      ]),
    ]),
  ]);
  const parse = (protectedMedia) => () => ({
    documentElement: root,
    getElementsByTagNameNS: (_namespace, tag) =>
      protectedMedia && tag === "ContentProtection" ? [element(tag)] : [],
  });
  const reel = "https://www.facebook.com/watch/?v=123";
  const choices = browserPlaybackChoices(
    reel,
    null,
    metaDashTrackChoices("<MPD/>", "facebook", parse(false)),
  );
  assert.deepEqual(
    choices.map((choice) => choice.height),
    [1080, 720, 360],
  );
  assert.equal(choices[2].streamUrl, "https://video.fbcdn.net/360.mp4");
  assert.ok(
    choices.every(
      (choice) => choice.audioStreamUrl === "https://audio.fbcdn.net/audio.m4a",
    ),
  );
  assert.deepEqual(metaDashTrackChoices("<MPD/>", "facebook", parse(true)), []);
  assert.equal(
    validatePlaybackSelection(
      { ...choices[0], audioStreamUrl: "https://example.org/track.mp4" },
      reel,
    ),
    null,
  );
});

test("Facebook player ranges become only the matching post's complete video URL", () => {
  const {
    facebookPostMediaSource,
    facebookPlaybackSourceForResponse,
    browserPlaybackChoices,
  } = require("../src/extension/social-links");
  const post = "https://www.facebook.com/reel/123456789/";
  const efg = Buffer.from(
    JSON.stringify({
      video_id: 123456789,
      vencode_tag: "dash_r2av1-r1gen2vp9-4_q70",
      bitrate: 1405665,
      video_width: 720,
      video_height: 1280,
    }),
  ).toString("base64url");
  const source = facebookPostMediaSource(
    postLink(post, post),
    `https://video.xx.fbcdn.net/reel.mp4?efg=${efg}&bytestart=4232132&byteend=4913973&token=fixture`,
  );
  assert.ok(source);
  const url = new URL(source.streamUrl);
  assert.equal(url.searchParams.has("bytestart"), false);
  assert.equal(url.searchParams.has("byteend"), false);
  assert.equal(url.searchParams.get("token"), "fixture");
  assert.equal(source.height, 1280);
  assert.equal(source.width, 720);
  assert.equal(source.bitrate, 1405665);
  assert.equal(source.sourceType, "progressive");

  const choices = browserPlaybackChoices(postLink(post, post), null, [source]);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].streamUrl, source.streamUrl);
  assert.equal(choices[0].height, 1280);
  const captured = facebookPlaybackSourceForResponse(
    postLink(post, post),
    `https://video.xx.fbcdn.net/reel.mp4?efg=${efg}&bytestart=4232132&byteend=4913973&token=fixture`,
    206,
    "video/mp4; charset=binary",
  );
  assert.ok(captured);
  assert.equal(captured.streamUrl, source.streamUrl);
  assert.equal(captured.postUrl, postLink(post, post));
  assert.equal(
    facebookPlaybackSourceForResponse(post, source.streamUrl, 403, "video/mp4"),
    null,
  );
  assert.equal(
    facebookPlaybackSourceForResponse(post, source.streamUrl, 200, "text/html"),
    null,
  );
  assert.ok(
    facebookPostMediaSource(
      postLink(post, post),
      `https://video.xx.fbcdn.net/reel.mp4?e_fg=${efg}`,
    ),
  );
  assert.equal(
    facebookPostMediaSource(
      postLink(post, post),
      `https://video.xx.fbcdn.net/reel.mp4?efg=${efg}&e_fg=${efg}`,
    ),
    null,
  );
});

test("Facebook player URLs fail closed when ownership, codec, or range evidence is invalid", () => {
  const { facebookPostMediaSource } = require("../src/extension/social-links");
  const post = "https://www.facebook.com/watch/?v=123";
  const make = (data) =>
    Buffer.from(JSON.stringify(data)).toString("base64url");
  const video = make({
    video_id: 123,
    videocodec_tag: "h264",
    bitrate: 900000,
  });
  const otherVideo = make({
    video_id: 456,
    videocodec_tag: "h264",
    bitrate: 900000,
  });
  const audioOnly = make({
    video_id: 123,
    vencode_tag: "dash_ln_he_aac_vbr3_audio",
    bitrate: 128000,
  });
  const url = (efg, range = "") =>
    `https://video.xx.fbcdn.net/reel.mp4?efg=${efg}${range}`;

  assert.equal(facebookPostMediaSource(post, url(otherVideo)), null);
  assert.equal(facebookPostMediaSource(post, url(audioOnly)), null);
  assert.equal(facebookPostMediaSource(post, url("broken")), null);
  assert.equal(
    facebookPostMediaSource(
      post,
      url(video, "&bytestart=1&bytestart=2&byteend=9"),
    ),
    null,
  );
  assert.equal(
    facebookPostMediaSource(post, url(video, "&bytestart=10&byteend=9")),
    null,
  );
  assert.equal(
    facebookPostMediaSource(
      post,
      url(video).replace("video.xx.fbcdn.net", "evil.example"),
    ),
    null,
  );
});

test("Facebook and Instagram embedded renditions are selected only for the requested post", () => {
  const {
    metaEmbeddedPlaybackSources,
    browserPlaybackChoices,
  } = require("../src/extension/social-links");
  const script = (value) => ({ textContent: JSON.stringify(value) });
  const doc = {
    querySelectorAll: () => [
      script({
        data: {
          video: {
            id: "123",
            __typename: "Video",
            videoDeliveryLegacyFields: {
              browser_native_hd_url: "https://video.fbcdn.net/hd.mp4",
              browser_native_sd_url: "https://video.fbcdn.net/sd.mp4",
            },
          },
        },
      }),
      script({
        data: {
          video: {
            id: "456",
            __typename: "Video",
            playable_url: "https://video.fbcdn.net/next.mp4",
          },
        },
      }),
      script({
        items: [
          {
            code: "ThisReel",
            video_versions: [
              {
                url: "https://scontent.cdninstagram.com/high.mp4",
                width: 1080,
                height: 1920,
              },
              {
                url: "https://scontent.cdninstagram.com/low.mp4?bytestart=0&byteend=524287",
                width: 360,
                height: 640,
              },
              {
                url: "https://scontent.cdninstagram.com/part.mp4?bytestart=1&byteend=50",
              },
            ],
          },
          {
            code: "NextReel",
            video_versions: [
              { url: "https://scontent.cdninstagram.com/unrelated.mp4" },
            ],
          },
          {
            code: "ThisReel",
            shortcode: "ConflictingPost",
            video_versions: [
              { url: "https://scontent.cdninstagram.com/conflict.mp4" },
            ],
          },
        ],
      }),
    ],
  };
  const facebook = "https://www.facebook.com/watch/?v=123";
  const instagram = "https://www.instagram.com/reel/ThisReel/";
  assert.deepEqual(
    browserPlaybackChoices(
      facebook,
      null,
      metaEmbeddedPlaybackSources(facebook, doc),
    ).map(({ qualityLabel }) => qualityLabel),
    ["HD", "SD"],
  );
  assert.deepEqual(
    browserPlaybackChoices(
      instagram,
      null,
      metaEmbeddedPlaybackSources(instagram, doc),
    ).map(({ height }) => height),
    [1920, 640],
  );
  const liveResponse = JSON.stringify({
    items: [
      {
        code: "ThisReel",
        video_versions: [
          {
            url: "https://scontent.cdninstagram.com/high.mp4",
            width: 1080,
            height: 1920,
          },
          {
            url: "https://scontent.cdninstagram.com/low.mp4?bytestart=0&byteend=524287",
            width: 360,
            height: 640,
          },
        ],
      },
      {
        code: "NextReel",
        video_versions: [
          {
            url: "https://scontent.cdninstagram.com/unrelated.mp4",
            width: 1080,
            height: 1920,
          },
        ],
      },
    ],
  });
  const {
    metaEmbeddedPlaybackSourcesFromData,
  } = require("../src/extension/social-links");
  assert.deepEqual(
    browserPlaybackChoices(
      instagram,
      null,
      metaEmbeddedPlaybackSourcesFromData(instagram, liveResponse),
    ).map(({ height, streamUrl }) => [height, streamUrl]),
    [
      [1920, "https://scontent.cdninstagram.com/high.mp4"],
      [640, "https://scontent.cdninstagram.com/low.mp4"],
    ],
  );
  assert.deepEqual(
    metaEmbeddedPlaybackSourcesFromData(
      "https://www.instagram.com/reel/NextReel/",
      liveResponse,
    ).map(({ streamUrl }) => streamUrl),
    ["https://scontent.cdninstagram.com/unrelated.mp4"],
  );
  const facebookResponse = `for (;;);${JSON.stringify({
    data: {
      video: {
        video_id: 123,
        __typename: "Video",
        playable_url_quality_hd: "https://video.fbcdn.net/hd.mp4",
      },
      nearbyVideo: {
        id: "456",
        __typename: "Video",
        playable_url_quality_hd: "https://video.fbcdn.net/unrelated.mp4",
      },
    },
  })}`;
  assert.deepEqual(
    metaEmbeddedPlaybackSourcesFromData(
      "https://www.facebook.com/watch/?v=123",
      facebookResponse,
    ).map(({ streamUrl }) => streamUrl),
    ["https://video.fbcdn.net/hd.mp4"],
  );
});

test("TikTok resolves the newly selected permalink without using the previous post's metadata", async () => {
  const {
    fetchTikTokPlaybackSources,
  } = require("../src/extension/social-links");
  const origin = "https://www.tiktok.com";
  const post = origin + "/@second/video/456";
  const url = "https://v16.tiktokcdn.com/current.mp4";
  const data = JSON.stringify({
    ItemModule: {
      123: {
        id: "123",
        video: { playAddr: "https://v16.tiktokcdn.com/previous.mp4" },
      },
      456: { id: "456", video: { playAddr: url } },
    },
  });
  const fetchPage = async (target, options) => {
    assert.equal(target, post);
    assert.equal(options.redirect, "error");
    const response = new Response(data, {
      headers: { "content-type": "text/html" },
    });
    Object.defineProperty(response, "url", { value: target });
    return response;
  };
  const parseDocument = (html) => {
    const script = {
      firstChild: { nodeType: 3, length: html.length, data: html },
    };
    return {
      getElementById: (name) => (name === "SIGI_STATE" ? script : null),
    };
  };
  const result = await fetchTikTokPlaybackSources(
    post,
    origin + "/@first/video/123",
    {
      fetchPage,
      parseDocument,
    },
  );
  assert.deepEqual(
    result.map(({ streamUrl }) => streamUrl),
    [url],
  );
});

test("Meta playback only uses full MP4 metadata declared for the selected post", () => {
  const { metaPlaybackSources } = require("../src/extension/social-links");
  for (const [post, host] of [
    ["https://www.instagram.com/reel/AbCd/", "scontent.cdninstagram.com"],
    ["https://www.facebook.com/watch/?v=123", "video.fbcdn.net"],
  ]) {
    const url = `https://${host}/clip.mp4`;
    const doc = (identity) => ({
      querySelectorAll: (selector) =>
        selector.includes("canonical")
          ? [{ getAttribute: (attr) => (attr === "content" ? identity : null) }]
          : [url + "?bytestart=0&byteend=50", url].map((value) => ({
              getAttribute: () => value,
            })),
    });
    assert.deepEqual(
      metaPlaybackSources(post, post, doc(post)).map(
        (source) => source.streamUrl,
      ),
      [url],
    );
    assert.deepEqual(
      metaPlaybackSources(post, post, doc("https://example.org/")),
      [],
    );
  }
});
test("social batch recognizes only canonical posts on the active platform", () => {
  assert.equal(socialSite("https://m.youtube.com/@channel"), "youtube");
  assert.equal(socialSite("https://youtu.be/abcdefghijk"), "youtube");
  assert.equal(socialSite("https://x.com.example.com/me"), null);
  assert.equal(
    postLink(
      "/shorts/abcdefghijk?si=tracking",
      "https://www.youtube.com/@channel",
    ),
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
  assert.equal(
    postLink(
      "https://youtu.be/abcdefghijk?t=3",
      "https://youtu.be/abcdefghijk",
    ),
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
  assert.equal(
    postLink("/reels/Clip/?tracking=yes", "https://www.instagram.com/profile"),
    "https://www.instagram.com/reel/Clip/",
  );
  assert.equal(
    postLink("https://twitter.com/test/status/123", "https://x.com/test"),
    "https://x.com/i/web/status/123",
  );
  assert.equal(
    postLink("/@name/video/678", "https://www.tiktok.com/@name"),
    "https://www.tiktok.com/@name/video/678",
  );
  assert.equal(
    postLink("/reel/123456789012345", "https://www.facebook.com/watch"),
    "https://www.facebook.com/watch/?v=123456789012345",
  );
  assert.equal(
    postLink("https://fb.watch/Abc-123/", "https://fb.watch/Abc-123/"),
    "https://fb.watch/Abc-123",
  );
  assert.equal(
    postLink("/", "https://www.facebook.com/"),
    null,
    "A Facebook home page is not an individual video post",
  );
  assert.equal(
    postLink("https://x.com/test/status/123", "https://www.tiktok.com/@name"),
    null,
  );
  assert.equal(
    postLink("/profile/followers", "https://www.instagram.com/profile"),
    null,
  );
});

test("TikTok feed media resolves only the URL owned by the playing video card", () => {
  const { postForMediaElement } = require("../src/extension/social-links");
  const home = "https://www.tiktok.com/en/";
  const original = "https://www.tiktok.com/@creator/video/7390012345678901234";
  const another = "https://www.tiktok.com/@other/video/7390012345678901235";
  const card = {
    parentElement: null,
    querySelectorAll(selector) {
      return selector === "video" ? [video] : [{ href: original + "?lang=en" }];
    },
  };
  const video = {
    parentElement: card,
    closest(selector) {
      return selector === "a[href]" ? null : this.parentElement;
    },
  };
  assert.equal(postForMediaElement(video, home), original);
  assert.equal(postForMediaElement(video, original), original);
  assert.equal(
    postForMediaElement(video, another),
    original,
    "An old address bar cannot override the currently playing card",
  );
  video.currentSrc =
    "https://v.tiktokcdn.com/preloaded.mp4?item_id=7390012345678901235";
  assert.equal(
    postForMediaElement(video, original),
    null,
    "A recycled player still on another post cannot supply the old post's stream",
  );
  video.currentSrc = "";
  assert.equal(
    postForMediaElement(video, "https://www.youtube.com/watch"),
    null,
  );
  const multi = {
    parentElement: null,
    querySelectorAll(selector) {
      return selector === "video"
        ? [video, { src: "blob:other" }]
        : [{ href: original }, { href: another }];
    },
  };
  video.parentElement = multi;
  assert.equal(
    postForMediaElement(video, home),
    null,
    "A feed holding multiple posts cannot be assigned an arbitrary URL",
  );
});

test("fast TikTok playback requires independent evidence tying the selected source to the post", () => {
  const {
    matchesTikTokPlayback,
    postForMediaElement,
  } = require("../src/extension/social-links");
  const post = "https://www.tiktok.com/@name/video/9876543210123456789";
  const other = "https://www.tiktok.com/@other/video/1234567890123456789";
  const url = "https://cdn.example/opaque.mp4?signed=value";
  const video = {
    currentSrc: "blob:https://www.tiktok.com/abc",
    closest: () => null,
  };
  assert.equal(postForMediaElement(video, post), post);
  assert.equal(matchesTikTokPlayback(video.currentSrc, post), null);
  assert.equal(matchesTikTokPlayback(url, post), null);
  assert.equal(
    matchesTikTokPlayback(
      "https://cdn.example/test.mp4?item_id=9876543210123456789",
      post,
    ),
    null,
  );
  assert.equal(
    matchesTikTokPlayback(
      "https://v.tiktokcdn.com/test.mp4?video_id=9876543210123456789",
      post,
    ),
    null,
  );
  assert.equal(
    matchesTikTokPlayback(
      "https://v.tiktokcdn.com/test.mp4?item_id=9876543210123456789",
      post,
    ),
    true,
  );
  assert.equal(
    matchesTikTokPlayback(
      "https://v.tiktokcdn.com/test.mp4?item_id=9876543210123456789&aweme_id=1",
      post,
    ),
    false,
  );

  const node = {
    nodeType: 3,
    get length() {
      return this.data.length;
    },
  };
  const doc = {
    getElementById: (id) => (id === "SIGI_STATE" ? { firstChild: node } : null),
  };
  const item = { id: post.split("/").pop(), video: { playAddr: url } };
  node.data = JSON.stringify({ ItemModule: { [item.id]: item } });
  assert.equal(matchesTikTokPlayback(url, post, doc), true);
  assert.equal(matchesTikTokPlayback(url, other, doc), false);
  assert.equal(matchesTikTokPlayback(url + "&changed=1", post, doc), null);
  const item2 = { ...item, id: other.split("/").pop() };
  node.data = JSON.stringify({
    ItemModule: { [item.id]: item, [item2.id]: item2 },
  });
  assert.equal(matchesTikTokPlayback(url, post, doc), false);
  assert.equal(matchesTikTokPlayback(url, other, doc), false);
});

test("conflicting TikTok CDN and embedded metadata never authorize fast capture", () => {
  const { matchesTikTokPlayback } = require("../src/extension/social-links");
  const a = "9876543210123456789",
    b = "1234567890123456789";
  const post = "https://www.tiktok.com/@name/video/" + a;
  const url = "https://v.tiktokcdn.com/test.mp4?item_id=" + a;
  const item = (id) => ({ id, video: { playAddr: url } });
  const node = (value) => {
    const data = JSON.stringify(value);
    return { firstChild: { nodeType: 3, length: data.length, data } };
  };
  const detail = node({
    __DEFAULT_SCOPE__: {
      "webapp.video-detail": { itemInfo: { itemStruct: item(a) } },
    },
  });
  const feed = node({ ItemModule: { [b]: item(b) } });
  const doc = {
    getElementById: (key) => (key === "SIGI_STATE" ? feed : detail),
  };
  assert.equal(matchesTikTokPlayback(url, post, doc), false);
  assert.equal(
    matchesTikTokPlayback(url, post, {
      getElementById: (key) => (key === "SIGI_STATE" ? feed : null),
    }),
    false,
  );
});

test("TikTok MSE blob playback keeps its unique card identity for Media Studio fallback", () => {
  const { postForMediaElement } = require("../src/extension/social-links");
  const post = "https://www.tiktok.com/@creator/video/7234567890123456789";
  const video = {
    currentSrc: "blob:https://www.tiktok.com/unique-session",
    closest(selector) {
      return selector === "a[href]" ? { href: post } : card;
    },
  };
  const card = {
    querySelectorAll(selector) {
      return selector === "video" ? [video] : [];
    },
  };
  assert.equal(postForMediaElement(video, "https://www.tiktok.com/en/"), post);
});

test("Instagram and Facebook active media stay bound to the post card that owns the player", () => {
  const { postForMediaElement } = require("../src/extension/social-links");
  for (const [page, post] of [
    ["https://www.instagram.com/", "https://www.instagram.com/reel/AbC123/"],
    [
      "https://www.facebook.com/watch/",
      "https://www.facebook.com/watch/?v=123456789012345",
    ],
  ]) {
    const video = {
      paused: false,
      ended: false,
      readyState: 4,
      closest(selector) {
        return selector === "a[href]" ? null : card;
      },
    };
    const card = {
      parentElement: null,
      querySelectorAll(selector) {
        return selector === "video" ? [video] : [{ href: post }];
      },
    };
    video.parentElement = card;
    video.ownerDocument = { querySelectorAll: () => [video, {}] };
    assert.equal(postForMediaElement(video, page), post);
    assert.equal(
      postForMediaElement(video, page),
      post,
      "the owning card keeps the post identity even when the page has other videos",
    );
  }
});

test("social playback selections require a live active element, platform CDN and supported complete source", () => {
  const {
    validatePlaybackSelection,
  } = require("../src/extension/social-links");
  const capture = {
    captureBinding: "social-playback-v1",
    captureId: "123e4567-e89b-12d3-a456-426614174000",
    postUrl: "https://www.instagram.com/reel/AbC123/",
    streamUrl:
      "https://scontent-lhr6-2.cdninstagram.com/v/t50.2886-16/clip.mp4?token=secret",
    mimeType: "video/mp4",
    width: 720,
    height: 1280,
    duration: 13,
    active: true,
  };
  const result = validatePlaybackSelection(
    capture,
    "https://www.instagram.com/",
  );
  assert.equal(result.sourceType, "progressive");
  assert.equal(result.postUrl, capture.postUrl);
  assert.equal(result.streamUrl, capture.streamUrl);
  assert.equal(Object.hasOwn(result, "cookie"), false);
  assert.equal(
    validatePlaybackSelection(
      { ...capture, active: false },
      "https://www.instagram.com/",
    ),
    null,
  );
  assert.equal(
    validatePlaybackSelection(
      { ...capture, streamUrl: "https://evil.example/clip.mp4" },
      "https://www.instagram.com/",
    ),
    null,
  );
  assert.equal(
    validatePlaybackSelection(
      {
        ...capture,
        streamUrl: "https://scontent-lhr6-2.cdninstagram.com/clip.m4s",
      },
      "https://www.instagram.com/",
    ),
    null,
  );
  assert.equal(
    validatePlaybackSelection(capture, "https://www.tiktok.com/"),
    null,
  );
  const tiktokPost =
    "https://www.tiktok.com/@creator/video/1234567890123456789";
  const tiktokCapture = {
    ...capture,
    postUrl: tiktokPost,
    streamUrl:
      "https://v16.tiktokcdn.com/video.mp4?item_id=9876543210123456789",
  };
  assert.equal(
    validatePlaybackSelection(tiktokCapture, tiktokPost),
    null,
    "an explicit CDN post ID must match the selected TikTok post",
  );
});

test("MSE response candidates accept complete platform media and reject unowned fragments", () => {
  const {
    isFacebookByteRangeRequest,
    playbackResponseSource,
  } = require("../src/extension/social-links");
  assert.deepEqual(
    playbackResponseSource(
      "https://video.xx.fbcdn.net/reel/stream.mp4?token=secret#part",
      "facebook",
      "video/mp4; codecs=avc1",
    ),
    {
      streamUrl: "https://video.xx.fbcdn.net/reel/stream.mp4?token=secret",
      sourceType: "progressive",
      mimeType: "video/mp4",
    },
  );
  assert.deepEqual(
    playbackResponseSource(
      "https://scontent.cdninstagram.com/reel/master.m3u8?token=secret",
      "instagram",
      "application/vnd.apple.mpegurl",
    ).sourceType,
    "hls",
  );
  assert.deepEqual(
    playbackResponseSource(
      "https://video.xx.fbcdn.net/reel/manifest.mpd",
      "facebook",
      "application/dash+xml",
    ).sourceType,
    "dash",
  );
  for (const [url, site, type] of [
    ["https://video.xx.fbcdn.net/reel/seg-1.m4s", "facebook", "video/mp4"],
    ["https://video.xx.fbcdn.net/reel/seg-1.ts", "facebook", "video/mp2t"],
    ["https://evil.example/reel/stream.mp4", "facebook", "video/mp4"],
    ["http://video.xx.fbcdn.net/reel/stream.mp4", "facebook", "video/mp4"],
    ["https://video.xx.fbcdn.net/reel/stream.mp4", "facebook", "text/html"],
  ])
    assert.equal(playbackResponseSource(url, site, type), null);

  const facebookRange =
    "https://video.xx.fbcdn.net/video.mp4?bytestart=0&byteend=524287&token=fixture";
  assert.equal(isFacebookByteRangeRequest(facebookRange), true);
  assert.equal(
    playbackResponseSource(facebookRange, "facebook", "video/mp4"),
    null,
    "an individual Facebook MSE byte range must not be offered as a complete video",
  );
  assert.equal(
    isFacebookByteRangeRequest(
      "https://evil.example/video.mp4?bytestart=0&byteend=99",
    ),
    false,
  );
});

test("browser quality choices include only complete sources tied to the active social post", () => {
  const { browserPlaybackChoices } = require("../src/extension/social-links");
  const cases = [
    {
      post: "https://www.tiktok.com/@creator/video/1234567890123456789",
      host: "v16.tiktokcdn.com",
    },
    {
      post: "https://www.instagram.com/reel/AbC123/",
      host: "scontent.cdninstagram.com",
    },
    {
      post: "https://www.facebook.com/watch/?v=123456789012345",
      host: "video.xx.fbcdn.net",
    },
  ];
  for (const { post, host } of cases) {
    const active = {
      captureBinding: "social-playback-v1",
      captureId: "123e4567-e89b-12d3-a456-426614174004",
      postUrl: post,
      streamUrl: `https://${host}/clip-720.mp4?token=active`,
      mimeType: "video/mp4",
      width: 720,
      height: 1280,
      active: true,
    };
    const choices = browserPlaybackChoices(post, active, [
      {
        streamUrl: `https://${host}/clip-1080.mp4?token=high`,
        mimeType: "video/mp4",
        width: 1080,
        height: 1920,
      },
      {
        streamUrl: `https://${host}/clip-1080-mirror.mp4?token=high-mirror`,
        mimeType: "video/mp4",
        width: 1080,
        height: 1920,
      },
      {
        streamUrl: `https://${host}/clip-720-mirror.mp4?token=active-mirror`,
        mimeType: "video/mp4",
        width: 720,
        height: 1280,
      },
      {
        streamUrl: "https://unrelated.example/clip.mp4",
        mimeType: "video/mp4",
        width: 2160,
        height: 3840,
      },
      {
        streamUrl: `https://${host}/fragment.m4s?token=segment`,
        mimeType: "video/mp4",
        width: 2160,
        height: 3840,
      },
    ]);
    assert.deepEqual(
      choices.map(({ height }) => height),
      [1920, 1280],
    );
    assert.deepEqual(
      choices.map(({ streamUrl }) => streamUrl),
      [`https://${host}/clip-1080.mp4?token=high`, active.streamUrl],
      "each resolution appears once and the current matching stream wins its resolution",
    );
    assert.ok(choices.every((choice) => choice.sourceType === "progressive"));

    const adaptive = browserPlaybackChoices(post, {
      captureBinding: "social-playback-v1",
      captureId: "123e4567-e89b-12d3-a456-426614174014",
      postUrl: post,
      streamUrl: `https://${host}/manifest.m3u8?token=active`,
      mimeType: "application/vnd.apple.mpegurl",
      active: true,
    });
    assert.equal(adaptive.length, 1);
    assert.equal(adaptive[0].sourceType, "hls");
  }
});

test("TikTok metadata renditions can be selected directly without a current playback object", () => {
  const {
    tiktokPlaybackSources,
    validatePlaybackSelection,
  } = require("../src/extension/social-links");
  const post = "https://www.tiktok.com/@creator/video/123";
  const text = JSON.stringify({
    ItemModule: {
      a: {
        id: "123",
        video: {
          playAddr: "https://v16.tiktokcdn.com/low.mp4",
          width: 360,
          height: 640,
          bitrateInfo: [
            {
              PlayAddr: {
                UrlList: ["https://v16.tiktokcdn.com/high.mp4"],
                Width: 1080,
                Height: 1920,
              },
            },
          ],
        },
      },
      b: {
        id: "456",
        video: { playAddr: "https://v16.tiktokcdn.com/other.mp4" },
      },
    },
  });
  const node = { nodeType: 3, length: text.length, data: text };
  const doc = {
    getElementById: (name) =>
      name === "SIGI_STATE" ? { firstChild: node } : null,
  };
  const sources = tiktokPlaybackSources(post, doc);
  assert.equal(sources[0].streamUrl, "https://v16.tiktokcdn.com/high.mp4");
  assert.equal(sources[0].height, 1920);
  const choice = validatePlaybackSelection(
    {
      captureBinding: "social-playback-v1",
      captureId: "00000000-0000-0000-0000-000000000001",
      postUrl: post,
      streamUrl: sources[0].streamUrl,
      width: sources[0].width,
      height: sources[0].height,
      mimeType: "video/mp4",
      active: true,
    },
    post,
  );
  assert.equal(choice.height, 1920);
  assert.equal(
    tiktokPlaybackSources(post.replace("123", "789"), doc).length,
    0,
  );
});

test("TikTok metadata ownership survives URL fragment normalization", () => {
  const { matchesTikTokPlayback } = require("../src/extension/social-links");
  const post = "https://www.tiktok.com/@creator/video/123";
  const raw = "https://v16.tiktokcdn.com/clip.mp4?token=signed#segment";
  const text = JSON.stringify({
    ItemModule: { a: { id: "123", video: { playAddr: raw } } },
  });
  const node = { nodeType: 3, length: text.length, data: text };
  const doc = {
    getElementById: (name) =>
      name === "SIGI_STATE" ? { firstChild: node } : null,
  };
  assert.equal(matchesTikTokPlayback(raw, post, doc), true);
  assert.equal(
    matchesTikTokPlayback(raw.replace("#segment", ""), post, doc),
    true,
  );
});

test("explicit open-post capture refresh only queries matching nonprivate tabs and validates identity after response",async()=>{
  const {resolveOpenPostPlayback}=require("../src/extension/social-links");
  const post="https://www.instagram.com/reel/ABC123/";
  const selection={captureBinding:"social-playback-v1",captureId:"00000000-0000-0000-0000-000000000001",postUrl:post,streamUrl:"https://scontent.cdninstagram.com/video.mp4",mimeType:"video/mp4",sourceType:"progressive",active:true};
  const tabs=[{id:1,url:post,incognito:true},{id:2,url:post.replace("ABC123","OTHER")},{id:3,url:post+"?igsh=example"}];
  const sent=[];
  const api={tabs:{query:async()=>tabs,sendMessage:async(id,message,opts)=>{sent.push({id,message,opts});return {playback:selection};},get:async id=>tabs.find(t=>t.id===id)}};
  const result=await resolveOpenPostPlayback(api,post);
  assert.equal(result.tabId,3);
  assert.equal(result.playback.postUrl,post);
  assert.deepEqual(sent,[{id:3,message:{type:"downbound:resolve-open-post-playback",post},opts:{frameId:0}}]);
  api.tabs.get=async()=>({id:3,url:post.replace("ABC123","OTHER")});
  assert.equal(await resolveOpenPostPlayback(api,post),null);
  api.tabs.get=async()=>tabs[2];
  api.tabs.sendMessage=async()=>({playback:{...selection,postUrl:post.replace("ABC123","OTHER")}});
  assert.equal(await resolveOpenPostPlayback(api,post),null);
  api.tabs.sendMessage=async()=>({playback:{...selection,streamUrl:"https://localhost/video.mp4"}});
  assert.equal(await resolveOpenPostPlayback(api,post),null);
  assert.equal(await resolveOpenPostPlayback(api,"https://www.tiktok.com/@creator/video/123"),null);
});

test("creator-scoped Instagram feed links canonicalize to the exact reel",()=>{
  const {postLink}=require("../src/extension/social-links");
  const page="https://www.instagram.com/reels/";
  assert.equal(postLink("/nasajohnson/reel/DfF3eqGSKKc/?igsh=example",page),"https://www.instagram.com/reel/DfF3eqGSKKc/");
  assert.equal(postLink("/creator.name/reels/New123/",page),"https://www.instagram.com/reel/New123/");
  assert.equal(postLink("/creator.name/p/New123/",page),"https://www.instagram.com/p/New123/");
  assert.equal(postLink("/creator.name/reel/New123/comments/",page),null);
  assert.equal(postLink("https://user@www.instagram.com/reel/New123/",page),null);
  assert.equal(postLink("https://www.instagram.com:8443/reel/New123/",page),null);
  assert.equal(postLink("https://[broken",page),null);
});

test("recycled player with conflicting card links never falls back to the stale permalink",()=>{
  const {postForMediaElement}=require("../src/extension/social-links");
  for(const [old,next] of [
    ["https://www.instagram.com/reel/Old123/","https://www.instagram.com/reel/New456/"],
    ["https://www.facebook.com/watch/?v=12345","https://www.facebook.com/watch/?v=67890"],
    ["https://www.tiktok.com/@test/video/12345","https://www.tiktok.com/@test/video/67890"]
  ]){
    let links=[old,next];
    const video={paused:false,ended:false,readyState:4,currentSrc:"blob:https://fixture.invalid/id",closest:s=>s==="a[href]"?null:card};
    const card={parentElement:null,querySelectorAll:s=>s==="video"?[video]:links.map(href=>({href}))};
    video.parentElement=card;video.ownerDocument={querySelectorAll:()=>[video]};
    assert.equal(postForMediaElement(video,old),null);
    links=[next];
    assert.equal(postForMediaElement(video,old),next);
  }
});

test("active-post refresh rejects a recycled, changed, hidden or ambiguous video",()=>{
  const {activePostSnapshot,matchesActivePostSnapshot}=require("../src/extension/social-links");
  for(const [page,post,next] of [
    ["https://www.instagram.com/reels/","https://www.instagram.com/reel/First123/","https://www.instagram.com/reel/Next456/"],
    ["https://www.facebook.com/reel/","https://www.facebook.com/watch/?v=12345","https://www.facebook.com/watch/?v=67890"]
  ]){
    let href=post;
    let visible=true;
    const video={isConnected:true,paused:false,ended:false,readyState:4,currentSrc:"blob:https://fixture.invalid/first",closest:s=>s==="a[href]"?{href}:null};
    const other={...video,currentSrc:"blob:https://fixture.invalid/other"};
    const area=v=>visible?100:0;
    const snapshot=activePostSnapshot([video],page,post,area);
    assert.equal(snapshot.video,video);
    const matches=videos=>matchesActivePostSnapshot(snapshot,videos,page,post,area);
    assert.equal(matches([video]),true);
    assert.equal(matches([video,other]),false);
    assert.equal(matches([other]),false);
    video.currentSrc="blob:https://fixture.invalid/changed";
    assert.equal(matches([video]),false);
    video.currentSrc=snapshot.source;
    href=next;
    assert.equal(matches([video]),false);
    href=post;
    video.paused=true;
    assert.equal(matches([video]),false);
    video.paused=false;
    visible=false;
    assert.equal(matches([video]),false);
    visible=true;
    video.isConnected=false;
    assert.equal(matches([video]),false);
  }
});

test("Facebook watch identity rejects conflicting or unbound query IDs",()=>{
 const base="https://www.facebook.com";
 for(const route of ["/reel/123?v=456","/watch/?v=123&v=456","/watch/?v=bad","/profile?v=123","/watch/?v=123&v=123"])assert.equal(postLink(base+route,base),null,route);
 for(const route of ["/watch/?v=123","/video.php?v=123","/reel/123?v=123"])assert.equal(postLink(base+route,base),base+"/watch/?v=123");
});
