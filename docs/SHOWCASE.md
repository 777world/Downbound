# Product gallery

## Live download

![Real-time public GitHub download](visuals/v1.0.9/live-transfer.gif)

[Full-resolution MP4](visuals/v1.0.9/live-transfer.mp4) ? [Capture evidence](visuals/v1.0.9/live-transfer-report.json)

Recorded on the installed v1.0.9 application, using the public installer and portable release assets. Both transfers completed and matched their published SHA-256 hashes (281,236,392 bytes total). The recording preserves elapsed time; only destination paths are concealed. The sampled peak was 27.44 decimal MB/s for one transfer. Actual rates vary with the network and source server; this is a demonstration, not a comparative benchmark.

## Media Studio and social-media download

![Actual populated Media Studio](visuals/v1.0.9/media-studio-final.png)

![Real-time YouTube transfer](visuals/v1.0.9/social-transfer.gif)

[MP4 recording](visuals/v1.0.9/social-transfer.mp4) &middot; [Capture report](visuals/v1.0.9/social-transfer-report.json)

The installed v1.0.9 app analyzed the public Big Buck Bunny sample on YouTube, selected 720p MP4 and completed a 170,881,203-byte transfer. FFprobe confirmed H.264 video (1280 ? 720), AAC audio and 634.62 seconds of media. The captured transfer sequence is approximately 20.1 seconds, with a sampled peak of 19.66 decimal MB/s. The output hash is a recorded fingerprint, not an independent source checksum. Network and source conditions vary; this is not a comparative benchmark.

Sample: [Big Buck Bunny ? Blender Foundation](https://www.youtube.com/watch?v=aqz-KE-bpKQ). [Original film and credits](https://studio.blender.org/projects/big-buck-bunny/). Download only media you are authorized to save.

## Browser Assistant

<p align="center"><img src="visuals/v1.0.9/browser-assistant.png" alt="Real authenticated Browser Assistant in a disposable Brave profile" width="360"></p>

The actual release extension was opened in a dedicated browser tab, connected through the authenticated local bridge and handed a local brand asset to the desktop application. The saved file matched all 157,310 source bytes. [Handoff report](visuals/v1.0.9/browser-report.json).

## Native Windows installer

![Black branded WPF installer](visuals/v1.0.9/installer-welcome.png)

Capture from the verified v1.0.9 release installer. [Verification](https://github.com/777world/Downbound/actions/runs/48217731002).

## Sharing image

[1280 ? 640 repository preview artwork](visuals/v1.0.9/social-preview.png), composed from the official brand lockup and actual Media Studio capture.

## Downbound 1.0.9 desktop

Actual installed Windows application, captured in a separate profile. Four local project-file downloads completed with byte-for-byte verification. Folder paths have been redacted; no internet speed claim is made.

![Downloads in Obsidian](visuals/v1.0.9/downloads-obsidian.png)

![Downloads in Porcelain](visuals/v1.0.9/downloads-porcelain.png)

![Torrent file selection](visuals/v1.0.9/torrent-selection.png)

The torrent picker shows four inspected files from a local private metadata fixture; no torrent transfer was started. [Download capture report](visuals/v1.0.9/capture.json).

## Earlier captures

Gallery of the current falcon identity, captured using an isolated renderer and Chromium extension. Local paths are redacted. Historical measurements are labeled and were not rerun. The original screenshots and demonstration remain available at the [archived pre-rebrand revision](https://github.com/777world/Downbound/tree/7ed118a/docs/visuals).

## Download workspace

![Download workspace](visuals/downloads.png)

[Looping download and workspace demonstration](visuals/live-demo.gif) uses chronological excerpts from the isolated renderer and real local download backend. Three 4 MiB HTTP fixtures completed with matching SHA-256. The sequence is edited, not a public internet speed benchmark. [Capture report](visuals/capture-report.json).

## Media Studio

![Media Studio](visuals/media-studio.png)

Current Media Studio workspace before analysis. The archived gallery contains historical public YouTube analysis evidence. No completed transfer is implied.

## Torrents

![Torrent workspace](visuals/torrents.png)

Current torrent workspace before a transfer. The archived gallery contains the historical multi-file selection evidence.

## Browser image collection

![Browser Assistant image collection](visuals/browser-gallery.png)

Historical packaged Helium extension acceptance test, November 29, 2026. The current card reports the historical measurement; the archived screenshot captures the three-image selection stage of the same test. The separate measured batch contained 50 small generated SVG fixtures. From the batch action to completion and checksum checks, the recorded time was 2,737 ms. The second batch saved the remaining two images; all 52 matched their source SHA-256 checksums. These local fixtures are not a benchmark of full-resolution photos or public internet speed. [Original test report](benchmarks/browser-image-gallery.json).

## Browser Assistant controls

![Connected browser extension, light and dark](visuals/browser-assistant.png)

Two genuine current Chromium extension captures, dark and light, connected to the isolated preview bridge. Capture sends a direct file or opens media analysis; Images scans the current page and supports search, size, format, orientation and sorting filters. Media detects page resources and Settings controls capture and local pairing. The current artwork shows the Capture tab; see archived evidence for the prior image selection stage.

## Social media transfers

![Historical public media transfer measurements](visuals/social-performance.png)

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
