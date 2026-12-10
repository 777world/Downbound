# Changelog

## 1.0.10 - December 10, 2026

- Reduce transfer-queue and progress-persistence overhead with batched SQLite transactions and efficient queue scheduling.
- Reduce hidden-window rendering, bound preview caches, reconcile unchanged download snapshots and retire idle HTTP workers sooner.
- Improve checksum streaming, torrent progress accounting, media format processing and startup resource usage.
- Add reproducible Windows resource benchmarks and endurance diagnostics. The 1.0.9 V7 candidate completed 488 isolated workload cycles (5,856 SHA-256-verified files, 91.5 GiB) over two hours with no recorded renderer exceptions or idle transfer workers. This is candidate evidence, not a claim that the rebuilt 1.0.10 installer has passed the release gate.

## 1.0.9 - December 9, 2026

- Restore size-optimized split packaging with the black branded WPF installer and uninstaller.
- Independently verify embedded installer resources, installed application files and repair integrity.
- Retain the existing application features and align the desktop and browser extension versions.

[Release notes](https://github.com/777world/Downbound/releases/tag/v1.0.9)

## 1.0.8 - December 8, 2026

- Refine desktop workspaces, Media Studio, Torrents and settings for cleaner spacing, responsive layouts, readable long filenames and fewer redundant actions.
- Improve browser extension pairing and recovery flow, and verify direct download handoff plus normal Brave download fallback.
- Tighten the branded installer and uninstaller layouts while preserving the existing download, media, torrent and security behavior.
- Expand responsive UI and installer regression coverage, including real Brave browser download checks.

[Historical source](https://github.com/777world/Downbound/tree/v1.0.8)

## 1.0.7 - December 7, 2026

- Add pinned, statically linked dav1d software AV1 decoding to the Windows media tools. This addresses failed validation of Facebook AV1 video and separate AAC audio without changing transfer engines or relaxing integrity checks.
- Require actual AV1 frame decoding and AV1/AAC stream-copy merge tests in the release dependency workflow.
- Synchronize browser extension release versions with the desktop application.

[Historical source](https://github.com/777world/Downbound/tree/v1.0.7)

## 1.0.6 - December 7, 2026

- Keep long MEGA transfers alive with an idle-progress timeout and bounded recovery for interrupted encrypted byte ranges; preserve MEGA's authenticated completion before publishing plaintext.
- Improve HTTP resume identity, durable partial recovery and per-site cookie scoping.
- Preserve no-overwrite file publication when a Windows policy or removable filesystem denies hard links, including adaptive media segments.
- Add structured media failure guidance and bounded browser scan recovery, including an optional local-language-model recommendation with deterministic fallback.
- Add the documented headless HTTP download and resume CLI.
- Record a reproducible local HTTP CLI comparison against MDM 0.5.2 with per-run SHA-256 results and published raw measurements.
- Expand fault-injection, transfer-integrity, media-discovery, browser-handoff and MEGA regression coverage.

[Historical source](https://github.com/777world/Downbound/tree/v1.0.6)

## 1.0.3 - December 5, 2026

- Expand bounded public-page media discovery for declared media, lazy attributes, recognized player metadata, structured JSON and embedded players.
- Allow validated public HTTPS origins for HLS and DASH manifests that they explicitly reference.
- Keep browser-observed handoffs tied to the selected tab, frame and source page, and discard stale document observations.
- Add provider-resolution diagnostics without logging credentials or query values.
- Preserve Automatic Capture behavior and refresh the Windows packaging pipeline.
- Fix the completed-download action row so status and action controls no longer overlap at narrow workspace widths.
- Align the app, browser extensions, installer and release metadata at version 1.0.3.

Historical release (superseded).

## 1.0.2 - December 2, 2026

- Adopt the falcon identity across Windows icons, tray, installer, uninstaller and browser extensions.
- Restore the staged installer animation and refresh the product gallery.
- Block accidental downgrades and synchronize app and extension versions.
- Complete hosted Windows verification and publish the verified binaries.

Historical release (superseded).

## 1.0.1 - December 2, 2026

- Add independently signed media-tool updates and provider maintenance.
- Publish verified Windows installer and portable binaries.

Historical release (superseded).

## 1.0.0 - Public release preparation — December 1, 2026

- Prepare the inaugural Downbound release (internal version 1.0.0); earlier versions below are development history, not public releases.
- Keep the browser bridge available in tray, safely release idle resources, retain active and paused transfers, and preserve browser quality selections.
- Improve exact-post social media handling, installer registration and upgrade retention, and completion alerts.
- Improve HTTP response reuse, durable range accounting and adaptive throttling; preserve transfer integrity checks.
- Reduce hidden download-view work and group completion alerts; refine settings, provider readiness and completed-file actions.
- Prioritize detected browsers, unify Helium and Comet branding, and stabilize initial extension connection handling.
- Resolve exact TikTok player identity from static and dynamically loaded feed metadata; retain conflict and protected-media checks.
- Verify Windows executable branding and improve installer progress reporting. Local candidate builds remain unsigned; installation lifecycle and signed-in TikTok acceptance are outstanding.


## Internal QA build 2.7.3 — 2026-11-25

- Reduce the Windows runtime package by shipping only required application resources and removing a redundant development dependency.
- Reduce background work while an after-queue action is armed, and refine adaptive HTTP range scaling and transfer checkpoint accounting.
- Publish the measured transfer, package-size, memory, and recovery results with their test scope and limitations in the accompanying performance report.
- Build and verify the branded Windows installer through the release workflow before publishing.
- Fix TikTok Fetch from browser selecting stale or unrelated videos by rejecting conflicting post-to-stream identity evidence and retaining the last verified capture.

## Internal QA build 2.7.2 — 2026-11-23

- Keep ordinary website controls clickable by running download detection after page handlers and limiting takeover to real download links or explicit download targets.
- Preserve direct file and torrent link handoff, including generated AI-platform Blob downloads.
- Capture explicit video file and download links from supported services even when a page stops click propagation, while keeping ordinary navigation untouched.
- Run the media extractor with a writable per-user temporary directory so media downloads do not fall back to Windows system folders.
- Give TikTok extraction a longer connection window and bounded retries for transient timeouts.
- Use short, readable video thumbnail filenames instead of saving long post captions and engagement counts.
- Decode media and download preview images asynchronously to keep the interface responsive while thumbnails load.

## Internal QA build 2.7.1 — 2026-11-23

- Made large HTTP transfers more resilient with durable range checkpoints, adaptive splitting of slow ranges, and stricter representation validation before combining partial data.
- Improved transfer recovery and connection budgeting, including safer FTP partial-file handling and torrent peer-budget updates.
- Hardened media-extractor retries and state while preserving the existing opt-in behavior and video format selection.
- Added regression coverage for interrupted transfers, changed server representations, packaging resources, and media-tool recovery.
- Kept the redesigned browser extension, current Downbound interface, and branded dark setup and uninstaller from 2.7.0.

## Internal QA build 2.7.0 — 2026-11-22

- Added optional, SHA-256-verified media-extractor installation and update/repair status in Media settings. Downbound setup offers the option, and uninstall removes the managed media tools.
- Added opt-in social media auto-download for supported TikTok, Instagram and Facebook post links. When enabled, Downbound selects the highest playable quality and queues it in the background; YouTube keeps its normal format picker.
- Improved YouTube DASH/HLS download throughput by fetching up to four fragments concurrently.
- Improved media format fallback, TikTok metadata reuse, torrent handoff and save-location routing, and AI-platform file capture.
- Updated the browser extension popup and recent-download experience, and refined the app's sidebar controls, theme-aware icons, animation and active-download tray details.
- Preserved the current main-branch app, browser integration, download engine, and dark branded installer and uninstaller.

## Internal QA build 2.6.6 — 2026-11-21

- Intercept explicit HTTP(S) download links before the browser starts the transfer, with a controlled browser fallback when Downbound definitively refuses the request.
- Transfer same-origin generated blob downloads from any HTTP(S) page instead of restricting them to a short AI-provider allowlist.
- Expand AI platform recognition and classify ordinary attachment responses from any website.
- Preserve ambiguous handoffs without launching duplicate browser downloads.

## Internal QA build 2.6.5 — 2026-11-19

- Gave the trim editor its own view with one set of download and close controls.
- Anchored the sidebar toggle and kept selected media formats visible when opening the format list.
- Synchronized transfer speeds, showed the source format while the output is undecided, and simplified Browser integration.
- Made the branded uninstaller recognize the current and legacy removal engine filenames.

## Internal QA build 2.6.4 — Local review build

- Added a collapsible sidebar with library and tools icons.
- Added space between Media Studio controls and Browser integration panels.
- Showed browser setup and live connection status while Windows finishes checking installed browsers.

## Internal QA build 2.6.3 — Local review build

- Kept download search, categories, sorting and relevant bulk actions together at desktop widths.
- Made codec and audio details easier to scan in Media Studio and kept the download button in the output panel when its settings scroll.
- Simplified browser setup, Settings and first-run setup.

## Internal QA build 2.6.2 — Local review build

- Added right-click video actions for YouTube, TikTok and Dribbble cards.
- Improved AI-service file handoffs and browser recovery for restricted downloads.
- Moved paused items into Paused and kept one browser connection indicator in the status bar.

## Internal QA build 2.6.1 — Local review build

- Added batch review for file, media and torrent links, with duplicate detection, type and priority controls, folder overrides, and per-link results.
- Added no-overwrite torrent finalization and save-only recovery. Optional sharing starts after files are available. The file picker can sort by size or select the main media file.
- Matched audio and subtitle preferences by language, added media format presets, and made subtitle rate limits recoverable. Trim exports can optionally continue without captions.
- Unified browser setup and added per-site browser capture and cookie controls.
- Fixed live transfer totals, format metadata, file-type destination routing, and dialog scrolling. HTTP transfers share adaptive connection budgets.
- Prepared release tooling to attach update metadata and checksums for the exact verified installer.

## Internal QA build 2.6.0 — 2026-11-14

- Added a safe fallback for generating the one-time welcome animation when the embedded legacy motion clip is invalid.
- Added a release workflow that gates publication on secret scanning, source checks, and Windows installer verification.
- Preserved owner-tested browser connection, media, torrent, settings, and download-folder behavior.

Historical release details remain available in the Git commit history. Current setup, architecture and browser integration guidance is maintained in the README and the three focused guides under `docs/`.
