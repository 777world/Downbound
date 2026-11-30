"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseHlsPlaylist, parseDashMpd } = require("./adaptive-manifest");

const hlsUrl = "https://v16.tiktokcdn.com/post/master.m3u8?token=x";
const dashUrl = "https://video.xx.fbcdn.net/post/manifest.mpd?token=x";

test("HLS master chooses the best video representation and its default audio rendition", () => {
  const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360,CODECS="avc1.4d,mp4a.40.2",AUDIO="aud"
360.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=1280x720,CODECS="avc1.4d,mp4a.40.2",AUDIO="aud"
720.m3u8
`;
  const parsed = parseHlsPlaylist(master, hlsUrl);
  assert.equal(parsed.kind, "hls-master");
  assert.equal(parsed.variant.height, 720);
  assert.equal(parsed.variant.url, "https://v16.tiktokcdn.com/post/720.m3u8");
  assert.equal(parsed.audioUrl, "https://v16.tiktokcdn.com/post/audio.m3u8");
});

test("HLS VOD parses initialization data, exact byte ranges and ordered media segments", () => {
  const media = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-MAP:URI="archive.mp4",BYTERANGE="4@0"
#EXTINF:1.25,
#EXT-X-BYTERANGE:4@4
archive.mp4
#EXTINF:2,
#EXT-X-BYTERANGE:4
archive.mp4
#EXT-X-ENDLIST
`;
  const parsed = parseHlsPlaylist(media, hlsUrl);
  assert.equal(parsed.kind, "hls-media");
  assert.deepEqual(parsed.map.range, { length: 4, start: 0 });
  assert.deepEqual(parsed.segments.map(({ range }) => range), [
    { length: 4, start: 4 },
    { length: 4, start: 8 },
  ]);
  assert.deepEqual(parsed.segments.map(({ duration }) => duration), [1.25, 2]);
});

test("HLS fails closed for live, encrypted, gapped and low-latency playlists", () => {
  const cases = [
    ["#EXTM3U\n#EXTINF:1,\nseg.ts\n", /Live HLS playlists/],
    ["#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key\"\n", /Encrypted HLS/],
    ["#EXTM3U\n#EXTINF:1,\n#EXT-X-GAP\nseg.ts\n#EXT-X-ENDLIST\n", /unavailable/],
    ["#EXTM3U\n#EXT-X-PART:DURATION=0.5,URI=\"part.m4s\"\n", /Low-latency/],
  ];
  for (const [input, error] of cases)
    assert.throws(() => parseHlsPlaylist(input, hlsUrl), error);
});

test("DASH static SegmentTemplate expands inherited timelines and chooses the highest video", () => {
  const mpd = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT3S">
 <Period><AdaptationSet contentType="video" mimeType="video/mp4">
  <SegmentTemplate timescale="1000" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/chunk-$Number%03d$.m4s" startNumber="1">
   <SegmentTimeline><S t="0" d="1000" r="2"/></SegmentTimeline>
  </SegmentTemplate>
  <Representation id="v360" bandwidth="300000" width="640" height="360"/>
  <Representation id="v720" bandwidth="1200000" width="1280" height="720"/>
 </AdaptationSet><AdaptationSet contentType="audio" mimeType="audio/mp4">
  <SegmentTemplate timescale="1000" initialization="audio/init.mp4" media="audio/chunk-$Number$.m4s" duration="1000"/>
  <Representation id="a1" bandwidth="128000"/>
 </AdaptationSet></Period></MPD>`;
  const parsed = parseDashMpd(mpd, dashUrl);
  assert.equal(parsed.video.height, 720);
  assert.equal(parsed.video.initialization.url, "https://video.xx.fbcdn.net/post/v720/init.mp4");
  assert.deepEqual(parsed.video.segments.map(({ url }) => url), [
    "https://video.xx.fbcdn.net/post/v720/chunk-001.m4s",
    "https://video.xx.fbcdn.net/post/v720/chunk-002.m4s",
    "https://video.xx.fbcdn.net/post/v720/chunk-003.m4s",
  ]);
  assert.equal(parsed.audio.segments.length, 3);
});

test("DASH SegmentList byte ranges and simple progressive BaseURL are represented", () => {
  const ranged = `<MPD type="static" mediaPresentationDuration="PT2S"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v1" width="320" height="180"><SegmentList><Initialization sourceURL="all.mp4" range="0-3"/><SegmentURL media="all.mp4" mediaRange="4-7"/><SegmentURL media="all.mp4" mediaRange="8-11"/></SegmentList></Representation></AdaptationSet></Period></MPD>`;
  const listed = parseDashMpd(ranged, dashUrl);
  assert.deepEqual(listed.video.initialization, {
    url: "https://video.xx.fbcdn.net/post/all.mp4",
    range: { start: 0, length: 4 },
  });
  assert.deepEqual(listed.video.segments[1].range, { start: 8, length: 4 });

  const direct = `<MPD type="static"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v1"><BaseURL>full.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;
  const single = parseDashMpd(direct, dashUrl);
  assert.equal(single.video.fullFile, true);
  assert.deepEqual(single.video.segments, [
    { url: "https://video.xx.fbcdn.net/post/full.mp4", range: null },
  ]);
});

test("DASH rejects live, DRM, external XML entities and unsupported segment-base inputs", () => {
  const unsafe = [
    [`<MPD type="dynamic"><Period/></MPD>`, /Live DASH/],
    [`<MPD><Period><AdaptationSet><ContentProtection schemeIdUri="urn:uuid:x"/></AdaptationSet></Period></MPD>`, /Protected DASH/],
    [`<!DOCTYPE MPD [<!ENTITY x SYSTEM "file:///secret">]><MPD><Period/></MPD>`, /DTD/],
    [`<MPD type="static"><Period><AdaptationSet contentType="video"><Representation id="v"><SegmentBase indexRange="0-100"/></Representation></AdaptationSet></Period></MPD>`, /unsupported segment addressing/],
    [`<MPD type="static"><Period><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="v"><BaseURL>full.mp4</BaseURL><SegmentBase indexRange="0-100"/></Representation></AdaptationSet></Period></MPD>`, /unsupported segment addressing/],
  ];
  for (const [input, error] of unsafe)
    assert.throws(() => parseDashMpd(input, dashUrl), error);
});
