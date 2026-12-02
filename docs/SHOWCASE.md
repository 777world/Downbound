# Product gallery

Genuine Downbound desktop and browser extension captures, composited using the official logo. The gallery includes historical 2.7.3 sessions and a new 1.0.0 download and Media Studio demonstration. Screens may be cropped for presentation; no application UI or measured values are invented.

## Download workspace

![Download workspace](visuals/downloads.png)

[Looping download and Media Studio demonstration](visuals/live-demo.gif) is captured in an isolated Downbound 1.0.0 Windows session. Four real ZIP fixtures (4, 64, 128 and 192 MiB) completed with matching SHA-256 hashes; the three larger files transferred concurrently. The 4 MiB fixture completed in 267 ms, and the concurrent batch completed in 23.8 s using a controlled local HTTP server. The Media Studio then analyzed and downloaded the original public-domain NASA [Landsat 8 flyover animation](https://commons.wikimedia.org/wiki/File:Landsat_8_flyover_animation_2.webm) from Wikimedia Commons (12,383,499 bytes; video stream verified with FFprobe). The GIF uses chronological excerpts with waiting periods omitted, not simulated UI or a public internet speed benchmark.

## Media Studio

![Media Studio](visuals/media-studio.png)

Actual public YouTube metadata analysis, including available qualities, thumbnails and subtitle options. This does not demonstrate a completed video transfer; no creator affiliation is implied.

## Torrents

![Torrent picker](visuals/torrents.png)

Real multi-file sample torrent selection before transfer. No completed torrent transfer is implied by this image.

## Browser image collection

![Browser Assistant image collection](visuals/browser-gallery.png)

Historical packaged Helium extension acceptance test, November 29, 2026. The screenshot captures the three-image selection stage of the same test. The separate measured batch contained 50 small generated SVG fixtures. From the batch action to completion and checksum checks, the recorded time was 2,737 ms. The second batch saved the remaining two images; all 52 matched their source SHA-256 checksums. These local fixtures are not a benchmark of full-resolution photos or public internet speed. [Original test report](benchmarks/browser-image-gallery.json).

## Browser Assistant controls

![Connected capture and image selection](visuals/browser-assistant.png)

Two genuine connected browser extension captures from separate acceptance-test stages. Capture sends a direct file or opens media analysis; Images scans the current page and supports search, size, format, orientation and sorting filters. Media detects page resources and Settings controls capture and local pairing. The artwork shows the image selection stage, not a continuous video recording of the batch.

## Social media transfers

![Measured public media transfers and genuine completed downloads](visuals/social-performance.png)

Historical November 29, 2026 public-media acceptance test in a fresh Helium browser profile. Each of the four tested URLs completed a real transfer; the report records output size, download and analysis timing, SHA-256, stream codecs and duration. The output hashes are recorded fingerprints, not a claim of independently supplied source checksums. Local destination paths in the desktop capture are redacted.

| Source | Output bytes | Recorded download time |
| --- | ---: | ---: |
| tiktok | 583510 | 1.058 s |
| instagram | 7807859 | 0.829 s |
| facebook | 147824 | 0.379 s |
| youtube | 98334953 | 8.872 s |

Individual media sizes and source conditions differ; timings exclude the separate analysis stage. These are selected historical successful transfers, not comparable benchmark workloads, a universal speed claim, or current certification of every post. Other historical scrolling tests encountered unavailable posts and feeds that did not expose a new verified video. Download only authorized content. [Recorded acceptance report](benchmarks/social-media-acceptance.json).

## Browser setup

![Browser setup](visuals/browser-integration.png)

Actual desktop setup controls, cropped to exclude local paths. This view does not show an active connection.

## Personalization

![Personalization](visuals/personalization.png)

Twelve built-in themes. [Desktop navigation and theme switching (MP4)](visuals/demo.mp4?raw=true).

![Real Obsidian and Porcelain appearance comparison](visuals/appearance.png)

Actual packaged Downbound 2.7.3 candidate captured using the same isolated four-file sample workspace. Both views are cropped for presentation.

## Media sources

![Examples of sources with dedicated handling](visuals/media-sources.svg)

Source handling is documented in [MediaProviderRegistry](../src/main/media/MediaProviderRegistry.js) and [MediaDetector](../src/main/media/MediaDetector.js). Platform marks are from Simple Icons via the project's react-icons dependency and belong to their respective owners; no endorsement or affiliation is implied. Compatibility is conditional on content and browser access.
