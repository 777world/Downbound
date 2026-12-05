# Manual validation — Phases 2–4

Status: **partly executed (2026-12-05).** Results are in
`docs/manual-validation-results-phase2-4.md`.

- **Tested on real public URLs (all PASS after F1–F3):** 1, 1b, 2, 2b, 4, 4b,
  5a, 5b, 7, 9a, 10, S1, S3 (S3 limited: no real token was present).
- **Not tested on real sites:** 3, 6, 8, 9b, S2, S4. S2 and S4 have simulated
  fixture passes only, which are not real-world evidence.

Passing these cases covers only the specific URLs listed in the results; it
does not establish compatibility with other websites.

Rules: use only publicly accessible pages, or accounts you are authorized to use.
Do not bypass logins, age gates, DRM, paywalls or anti-bot checks. A refusal
counts as a pass when Downbound reports it clearly.

For each case, record: the site (or "own test server"), date, Downbound build,
the format chosen, the outcome, and the exact error text. Check
`%APPDATA%\Downbound` logs for tokens, query strings or fragments.

| # | Case | Steps | Expected |
|---|------|-------|----------|
| 1 | Direct MP4 | Paste a public `.mp4` link | Downloads as before; no Referer; no source context stored |
| 2 | JW Player page | Paste a public page using `jwplayer().setup` | Formats labelled "Player configuration"; download completes |
| 3 | Multiple servers | Episode page with a server picker | One entry per server with its label; each download uses its own player page (check the stored item's `sourceContext.server`) |
| 4 | HLS + separate audio | Master playlist with `EXT-X-MEDIA TYPE=AUDIO` | Output has both video and audio streams (check with ffprobe) |
| 5 | DASH split A/V | Public static MPD | Init and media segments for both tracks; merged MP4 |
| 6 | Multiple CDN hosts | Manifest whose segments are on another host | Completes; a host *not* named in the manifest is refused |
| 7 | Live HLS | Public live stream, 60 s recording | Bounded recording; cross-CDN live segments are expected to fail (known limitation) |
| 8 | Browser MSE capture | Play in a connected browser, then use Website resources scan | Unchanged behavior; no source context attached |
| 9 | Expired/failed URL | Let a signed URL expire, then retry | Clear failure; no retry with altered headers |
| 10 | Auth/refusal | Page that returns 401/403 or needs login | "Access restricted"-style message; no fallback loop, no credential use |

Fixture coverage vs. real-site coverage must be kept separate in the results.
