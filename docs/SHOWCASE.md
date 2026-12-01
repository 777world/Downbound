# Product gallery

Genuine Downbound desktop and browser extension captures, composited using the official logo. The visuals show historical version 2.7.3 sessions. Screens may be cropped for presentation; no application UI or measured values are invented.

## Download workspace

![Download workspace](visuals/downloads.png)

Four real sample transfers completed with matching source bytes. [Looping local download demonstration](visuals/live-demo.gif) shows a new 4 MiB transfer, paced by the fixture server at 64 KiB every 125 ms. The output was verified byte-for-byte, SHA-256 `90b722777c1ac7ab91a86dae7ec635027aabf75ee59cf22ecc65fbbca10da011`. A cursor indicator is a presentation overlay. This is not a speed benchmark.

## Media Studio

![Media Studio](visuals/media-studio.png)

Actual public YouTube metadata analysis, including available qualities, thumbnails and subtitle options. This does not demonstrate a completed video transfer; no creator affiliation is implied.

## Torrents

![Torrent picker](visuals/torrents.png)

Real multi-file sample torrent selection before transfer. No completed torrent transfer is implied by this image.

## Browser image collection

![Browser Assistant image collection](visuals/browser-gallery.png)

Historical packaged Helium extension acceptance test, November 29, 2026. The screenshot captures the three-image selection stage of the same test. The separate measured batch contained 50 small generated SVG fixtures. From the batch action to completion and checksum checks, the recorded time was 2,737 ms. The second batch saved the remaining two images; all 52 matched their source SHA-256 checksums. These local fixtures are not a benchmark of full-resolution photos or public internet speed. [Original test report](benchmarks/browser-image-gallery.json).

## Browser setup

![Browser setup](visuals/browser-integration.png)

Actual desktop setup controls, cropped to exclude local paths. This view does not show an active connection.

## Personalization

![Personalization](visuals/personalization.png)

Twelve built-in themes. [Desktop navigation and theme switching (MP4)](visuals/demo.mp4?raw=true).

## Media sources

![Examples of sources with dedicated handling](visuals/media-sources.svg)

Source handling is documented in [MediaProviderRegistry](../src/main/media/MediaProviderRegistry.js) and [MediaDetector](../src/main/media/MediaDetector.js). Platform marks are from Simple Icons via the project's react-icons dependency and belong to their respective owners; no endorsement or affiliation is implied. Compatibility is conditional on content and browser access.
