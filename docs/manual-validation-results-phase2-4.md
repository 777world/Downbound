# Manual validation results — Phases 2–4

- **Date:** 2026-12-05
- **Build:** working tree with Phases 2–4 uncommitted (base v1.0.3 `ef474ac`).
  The first pass ran before fixes F1–F3; the affected cases were re-run after
  them (see "Post-fix re-run" below). The table shows the latest result.
- **Platform:** Windows, with the bundled `bin/ffmpeg.exe` and `bin/ffprobe.exe`

## Method

The **real-world** runs used a headless Node harness, kept outside the repository
at `%TEMP%\opencode\validate\run.js`. It drives the production code over the live
internet:

1. `MediaDetector.getFormats`: page or manifest analysis with the real `UniversalMediaProvider` and `http.js`.
2. `MediaDetector.selection`.
3. `PlaybackDownloadRouter` → `DownloadManager`, with a real SQLite repository.
4. The real `TransferWorker` child process running the real downloader engines.
5. The output is checked with `ffprobe`, then fully decoded with `ffmpeg -xerror -f null`, which plays every frame.

**Not exercised by the harness:**
- The Electron UI and renderer IPC.
- The browser extension.
- Inspecting outgoing request headers on the real network: the worker runs in a
  separate process, so the Referer could not be observed in real traffic.

Only public test streams and demo pages were used. No accounts, cookies, age
gates, DRM, paywalls or anti-bot systems were involved. No site was retried to get
around a refusal.

**Simulated** results refer to the automated fixture tests:
`tests/extraction-fallback.test.js`, `tests/player-discovery.test.js` and
`tests/source-context-download.test.js`. The last full suite run had 956 passing
tests and 0 failures.

## Results

| # | Case | Website / fixture | Type | Result | Evidence |
|---|------|-------------------|------|--------|----------|
| 1 | Direct MP4 (link) | `test-videos.co.uk/.../Big_Buck_Bunny_360_10s_1MB.mp4` | Real | **PASS** | Direct route (`networkPolicy: universal-public`), 991,017 bytes in 1.7 s. h264 640×360, 10.0 s, full decode OK. Stored `headers:{}`, no source context. The source file has no audio track. |
| 1b | Direct MP4 (page) | `test-videos.co.uk/bigbuckbunny/mp4-h264` | Real | **PASS** | 18 media links found and labelled. The first was selected: 1080p, 1,046,987 bytes, decode OK. |
| 2 | JW Player page | `swarm-cloud.github.io/hls-p2p-engine/demo/jwplayer.html` (inline `jwplayer().setup({file: …m3u8})`) | Real | **PASS** | Player configuration read as data, HLS on `test-streams.mux.dev`. Source context stored: `pageUrl` = demo page, `playerUrl: null`, `mediaOrigin` = mux host. Completed 20,049,945 bytes in 9.3 s. h264 320×184 + AAC stereo, 634.6 s (the variant the page itself specifies), decode OK. |
| 2b | JW Player page, dead source | `cdnbye.github.io/hlsjs-p2p-engine/demo/jwplayer.html` | Real | **PASS (correct refusal)** | Config read; its manifest host `wowza.peer5.com` no longer resolves (ENOTFOUND). After F3 the format is labelled "HLS - analyze manifest directly (DNS lookup failed)" and is still unavailable. Selecting it is refused with `This source is unavailable (DNS lookup failed). Analyze the HLS manifest directly to retry.` Nothing was queued. |
| 3 | Multiple servers / nested embeds | No authorized public site with a server picker was identified | — | **NOT TESTED** (real) | Simulated only: labelled servers, base64 server, redirect to another domain, 3-level nesting, per-server context reaching the queue. All pass in fixtures. |
| 4 | HLS + separate audio | Apple `img_bipbop_adv_example_fmp4/master.m3u8` (`EXT-X-MEDIA TYPE=AUDIO`, `a1/`–`a3/`) | Real | **PASS** | 614,355,597 bytes in 38 s. h264 1920×1080 + AC-3 5.1, 600.0 s, full decode OK. |
| 4b | HLS + separate audio (multi-language) | Shaka `angel-one-hls/hls.m3u8` | Real | **PASS** | 11,795,110 bytes in 6.8 s. h264 768×576 + AAC stereo, 60.0 s, decode OK. Only the default audio track is downloaded; there is no language choice (known limitation). |
| 5a | DASH split A/V (SegmentTemplate) | Akamai `dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd` | Real | **PASS** | Init and media segments for both tracks; 939,106,117 bytes in 89 s. h264 3840×2160 + AAC stereo, 634.6 s, full decode OK. |
| 5b | DASH split A/V (SegmentBase / on-demand) | Shaka `angel-one/dash.mpd` | Real | **PASS** (after F1; FAIL before) | Before F1: `This DASH representation uses an unsupported segment addressing mode.` After F1: the WebM alternatives and text tracks were skipped; `video_576p_1.5M_h264.mp4` + `audio_en_2c_128k_aac.mp4` were downloaded as complete files. 12,261,730 bytes in 2.4 s. h264 720×576 + AAC stereo, 60.0 s, full decode OK. |
| 6 | Multiple CDN hosts | No public manifest with segments on another host was found | — | **NOT TESTED** (real) | Simulated only: HLS master, nested playlist, audio and segments on 3 hosts, and DASH `BaseURL` on another host all pass. A host not named in the manifest is refused. |
| 7 | Live HLS, 60 s | `demo.unified-streaming.com/k8s/live/stable/live.isml/.m3u8` | Real | **PASS** (after F2; PASS with defect before) | Before F2: recorded 61.4 s but the file was named **`mp4`**. After F2: `demo.unified-streaming.com - live.mp4`, 61.4 s, h264 1280×720 + AAC mono, 4,616,094 bytes, decode OK. |
| 8 | Browser MSE capture | — | — | **NOT TESTED** | Needs the desktop app plus a connected browser. The code path was not changed by Phase 4 (no source context attached), and the Phase 3 manifest ranking is covered by fixtures only. |
| 9a | Failed / missing URL | `test-videos.co.uk/.../does-not-exist.mp4` | Real | **PASS** | `Public source returned HTTP 404; use the authorized browser session if required.` No fallback attempts, nothing queued. |
| 9b | Expired signed URL, then retry | — | — | **NOT TESTED** | No authorized expiring public URL was available. Segment retry after a 503 is simulated only. |
| 10 | Access refused | `cph-p2p-msl.akamaized.net/hls/live/2000341/test/master.m3u8` (returns 403 to all clients) | Real | **PASS** | `Public source returned HTTP 403; use the authorized browser session if required.` No credentials sent, no retry with other headers, nothing queued. |
| S1 | Cancellation | `test-streams.mux.dev/x36xhzz/x36xhzz.m3u8` | Real | **PASS** | Cancelled after 4 s at 82,993,804 bytes. Status `cancelled`, temp folder empty 1.5 s later. |
| S2 | Referer across redirects | — | Simulated | **NOT TESTED (real)**; fixtures pass | No authorized public server that requires a Referer was available, and real request headers could not be observed (see Method). |
| S3 | Token / fragment redaction | Stored rows from the runs above | Real (partial) | **PASS (limited)** | Stored rows contained no `playbackUrl` and `headers:{}`. The stored source context had no query string or fragment. None of the test URLs carried tokens, so redaction of a real token was **not** exercised. |
| S4 | Isolation between servers | — | Simulated | **NOT TESTED (real)**; fixtures pass | Needs case 3. |


## Findings and fixes

**F1 — DASH on-demand profile (SegmentBase) rejected for generic pages. Fixed.**
- **Root cause:** `parseDashMpd` accepted `SegmentBase` only with the
  Reddit-only `allowFullSegmentBase` option. Universal analysis also parsed
  every representation before discarding text tracks, so a subtitle track or a
  WebM alternative alone rejected the whole manifest.
- **Fix (`adaptive-manifest.js`, `AdaptivePlaybackDownloader.js`):**
  - A generic on-demand representation is accepted only when all of these hold:
    an MP4 MIME type, a `BaseURL` ending in `.mp4`/`.m4v`/`.m4a`, an
    `Initialization range` starting at byte 0, a valid `indexRange` that does
    not overlap it, and no `sourceURL`, `RepresentationIndex` or template.
  - The whole file (which contains the initialization data and index) is
    fetched as one resource through the existing path. The response must be
    at least as long as the declared ranges.
  - Non-A/V representations and WebM alternatives are skipped instead of
    rejecting the manifest.
  - Unchanged: host authorization, the public-network rules, redirect checks,
    retry, cancel, resume, DRM refusal, the 128 MB per-resource limit and the
    Reddit path.

**F2 — Live recording saved as `mp4` with no name. Fixed.**
- **Root cause:** the name came only from the last URL path segment. For
  `/live.isml/.m3u8`, that is `.m3u8`. Removing the extension left nothing, and
  sanitization then removed the leading dot.
- **Fix (`UniversalMediaProvider.js`):** if the sanitized name has no letters
  or digits before the extension, the page title is used. Without a title, the
  name is the host plus the last meaningful path segment, for example
  `demo.unified-streaming.com - live.mp4`. Query strings are never used. Names
  that already had a base name are unchanged.

**F3 — Unreachable manifests are offered without a reason. Fixed.**
- **Fix (`UniversalMediaProvider.js`, `MediaDetector.js`):** a failed probe is
  mapped to one fixed label:
  - `DNS lookup failed`
  - `connection timed out`
  - `connection failed`
  - `access refused`
  - `not found`
  - `rate limited`
  - `server error`
  - `blocked by network policy`
  - `invalid source`
  - `not checked` (when the probe limit is reached)
- The label is shown in the format name and as `unavailableReason`, and is
  repeated in the refusal message.
- **Limitation:** only HLS sources found on a page are probed. Unavailable DASH
  sources do not yet receive the same explanation; they fail at analysis or
  download time with the existing error.
- No error text, URL, host or token is passed through. The format stays
  unavailable, and the discovery and security rules are unchanged.

No security failures were observed in the real-world runs.

## Post-fix re-run (real-world, 2026-12-05)

| Case | Purpose | Result |
|---|---|---|
| 5b Shaka `angel-one/dash.mpd` | F1 | PASS (details in the table) |
| 7 Unified Streaming live, 60 s | F2 | PASS: `demo.unified-streaming.com - live.mp4` |
| 2b cdnbye JW page (dead host) | F3 | PASS: reason `DNS lookup failed`, still unavailable |
| 5a Akamai `bbb_30fps.mpd` (SegmentTemplate) | DASH regression | PASS: 939,106,117 bytes, 3840×2160 + AAC, full decode OK, name `bbb_30fps.mp4` |
| 4 Apple bipbop fMP4 + separate audio | HLS regression | PASS: 614,355,597 bytes, 1080p + AC-3 5.1, full decode OK, name `master.mp4` |
| 4b Shaka `angel-one-hls` | HLS regression | PASS: 11,795,110 bytes, decode OK, name `hls.mp4` |
| 2 swarm-cloud JW page | Player config + HLS regression | PASS: 20,049,945 bytes, decode OK, source context stored as before |
| 1 Direct MP4 | Direct-download regression | PASS: 991,017 bytes, name unchanged |

## Simulated (automated) results

These are fixture tests, not real-world evidence.

- **F1 scope:** generic SegmentBase is enabled only for the universal website
  grabber (`genericSegmentBase`). Browser captures (TikTok, Instagram,
  Facebook), Reddit and the default parser keep their original strict
  behaviour.
- **F1:** `tests/dash-segmentbase.test.js` (9 tests) covers:
  - the scope: the default parse and a browser-capture engine still refuse
    SegmentBase, and no media file is fetched
  - a valid on-demand MPD, with text tracks ignored and WebM skipped
  - malformed, reversed and overlapping ranges
  - missing or empty `Initialization` and missing `indexRange`
  - external `sourceURL`, `RepresentationIndex` and wrong file types
  - DRM refusal
  - a too-short response, HTTP 403/404 and unexpected encoding
  - private, plaintext and credentialed URLs
  - a cross-domain redirect, retry after a 503, and cancellation

  `RedditManifestProvider.test.js` is unchanged and passes.
- **Additional yt-dlp sites:** `tests/extractor-sites.test.js` (2 tests) covers
  the exact host and video route for each of the ten sites. It also rejects
  lookalike domains, the wrong scheme, credentials, ports and non-video paths.
  Login and age refusals stop with "access required" and no generic fallback.
  Consent or anti-bot messages are not labelled, but they also stop with no
  fallback.
- **F2 and F3:** `tests/universal-naming-status.test.js` (5 tests) covers:
  - the `/.m3u8` live name and the title fallback, without the query token
  - unchanged MP4, HLS and DASH names
  - the reason classification table
  - per-server reasons, with no leaks in labels or errors
- **Focused groups** (the files above, plus `adaptive-manifest.test.js` and
  `extraction-fallback.test.js`): 40/40 passing.
- **Full suite:** 972 passed, 0 failed (previously 956). **Production build:**
  succeeded.

## Count reconciliation

The earlier summary said "15 checks", which was wrong. The results table has 19
rows:

- **13 executed in the real world:** 1, 1b, 2, 2b, 4, 4b, 5a, 5b, 7, 9a, 10, S1
  and S3.
- **6 not tested in the real world:** 3, 6, 8, 9b, S2 and S4. S2 and S4 have
  simulated passes only.

| Pass | Executed | Passed | Passed with defect | Failed | Not tested |
|---|---|---|---|---|---|
| Before F1–F3 | 13 | 11 | 1 (7) | 1 (5b) | 6 |
| After F1–F3 | 13 | 13 | 0 | 0 | 6 |

"Passed" includes 2b, a correct refusal, and S3, which was a limited check. Of
the 13 executed cases, 8 were re-run after the fixes: 1, 2, 2b, 4, 4b, 5a, 5b and
7. The other 5 (9a, 10, S1, S3 and 1b) depend on code paths that the fixes do
not touch, and were not re-run.

## Not established by this validation

- Any anime or embedded-player site, server picker, or real Referer-protected
  server.
- Real token redaction, browser MSE capture, or real expired-URL retry.
- Compatibility with sites beyond the specific URLs above.
- **SegmentBase limits:**
  - WebM-only on-demand manifests are still refused.
  - A single representation file over 128 MB is refused by the existing
    per-resource limit.
  - The whole representation file is fetched rather than individual
    sub-segments.

## Recommended next steps (awaiting approval)

1. Run cases 3, 6, 8, 9b, S2 and S4 inside the desktop app with a connected
   browser, using sites the tester is authorized to use. To check the Referer
   without weakening any network rules, capture the traffic with a local
   debugging proxy.
2. If large on-demand DASH files are common, consider index-based sub-segment
   requests instead of the whole-file fetch. This needs approval because it
   changes the download plan.
