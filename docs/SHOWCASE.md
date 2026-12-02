# Product gallery

Current branded gallery: genuine isolated renderer and Chromium extension captures. Local paths are redacted; historical performance results are re-presented as labeled measurement cards, not recaptured tests. The original screenshots and demonstration remain available at the [archived pre-rebrand revision](https://github.com/777world/Downbound/tree/7ed118a/docs/visuals).

## Download workspace

![Download workspace](visuals/downloads.png)

[Looping download and workspace demonstration](visuals/live-demo.gif) uses chronological excerpts from the isolated renderer and real local download backend. Three 4 MiB HTTP fixtures completed with matching SHA-256. The sequence is edited, not a public internet speed benchmark. [Capture report](visuals/capture-report.json).

## Media Studio

![Media Studio](visuals/media-studio.png)

Current Media Studio workspace before analysis. The archived gallery contains historical public YouTube analysis evidence. No completed transfer is implied.

## Torrents

![Torrent picker](visuals/torrents.png)

Current torrent workspace before a transfer. The archived gallery contains the historical multi-file selection evidence.

## Browser image collection

![Browser Assistant image collection](visuals/browser-gallery.png)

Historical packaged Helium extension acceptance test, November 29, 2026. The current card reports the historical measurement; the archived screenshot captures the three-image selection stage of the same test. The separate measured batch contained 50 small generated SVG fixtures. From the batch action to completion and checksum checks, the recorded time was 2,737 ms. The second batch saved the remaining two images; all 52 matched their source SHA-256 checksums. These local fixtures are not a benchmark of full-resolution photos or public internet speed. [Original test report](benchmarks/browser-image-gallery.json).

## Browser Assistant controls

![Connected capture and image selection](visuals/browser-assistant.png)

Two genuine current Chromium extension captures, dark and light, connected to the isolated preview bridge. Capture sends a direct file or opens media analysis; Images scans the current page and supports search, size, format, orientation and sorting filters. Media detects page resources and Settings controls capture and local pairing. The current artwork shows the Capture tab; see archived evidence for the prior image selection stage.

## Social media transfers

![Measured public media transfers and genuine completed downloads](visuals/social-performance.png)

Historical November 29, 2026 public-media acceptance test in a fresh Helium browser profile. Each of the four tested URLs completed a real transfer; the report records output size, download and analysis timing, SHA-256, stream codecs and duration. The output hashes are recorded fingerprints, not a claim of independently supplied source checksums. The current card reports these historical figures; the original desktop capture is available in the archived revision.

| Source | Output bytes | Recorded download time |
| --- | ---: | ---: |
| tiktok | 583510 | 1.058 s |
| instagram | 7807859 | 0.829 s |
| facebook | 147824 | 0.379 s |
| youtube | 98334953 | 8.872 s |

Individual media sizes and source conditions differ; timings exclude the separate analysis stage. These are selected historical successful transfers, not comparable benchmark workloads, a universal speed claim, or current certification of every post. Other historical scrolling tests encountered unavailable posts and feeds that did not expose a new verified video. Download only authorized content. [Recorded acceptance report](benchmarks/social-media-acceptance.json).

## Browser setup

![Browser setup](visuals/browser-integration.png)

Actual isolated renderer setup controls, with local paths redacted. This view does not show an active connection.

## Personalization

![Personalization](visuals/personalization.png)

Twelve built-in themes. [Desktop navigation and theme switching (MP4)](visuals/demo.mp4?raw=true).

![Real Obsidian and Porcelain appearance comparison](visuals/appearance.png)

Actual current isolated renderer captured using the same three-file checksum-verified workspace. Both views are composited for presentation.

## Media sources

![Examples of sources with dedicated handling](visuals/media-sources.svg)

Source handling is documented in [MediaProviderRegistry](../src/main/media/MediaProviderRegistry.js) and [MediaDetector](../src/main/media/MediaDetector.js). Platform marks are from Simple Icons via the project's react-icons dependency and belong to their respective owners; no endorsement or affiliation is implied. Compatibility is conditional on content and browser access.
