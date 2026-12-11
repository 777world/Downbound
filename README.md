<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-white.png">
    <img src="assets/brand/lockup-horizontal-black.png" alt="Downbound" width="300">
  </picture>
</h1>

<p align="center">A free, open-source Windows download manager for files, media and torrents.</p>

<p align="center">
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Setup.exe"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/visuals/buttons/download.svg"><img src="docs/visuals/buttons/download-light.svg" alt="Download installer for Windows" width="224" height="48"></picture></a>
  &nbsp;
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Portable.exe"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/visuals/buttons/portable.svg"><img src="docs/visuals/buttons/portable-light.svg" alt="Download portable edition" width="224" height="48"></picture></a>
</p>

<p align="center"><a href="https://github.com/777world/Downbound/releases/latest">v1.0.10</a> &middot; Windows 10/11 x64</p>

<p align="center">
  <a href="https://777world.github.io/Downbound/">Website</a> &middot;
  <a href="docs/INSTALL_WINDOWS.md">Installation</a> &middot;
  <a href="docs/SHOWCASE.md">Gallery</a> &middot;
  <a href="docs/VERIFICATION.md">Verification</a>
</p>

<p align="center">
  <a href="docs/visuals/v1.0.9/live-transfer.mp4"><img src="docs/visuals/v1.0.9/live-transfer.gif" alt="Real-time Downbound 1.0.9 download of both official release packages from GitHub, showing progress, live transfer speeds and completion" width="960"></a>
</p>

<p align="center"><sub>Downbound 1.0.9 &middot; Real-time download of 281.24 MB from GitHub. Both files verified. <a href="docs/visuals/v1.0.9/live-transfer.mp4">Watch MP4</a> &middot; <a href="docs/visuals/v1.0.9/downloads-porcelain.png">Light appearance</a></sub></p>

## Downloads

HTTP(S), FTP/FTPS, SFTP and MEGA transfers with pause, resume, queues, schedules, mirrors and checksum verification.

## Media Studio

Inspect video and audio formats, subtitles, thumbnails and metadata from supported media and social platforms, including YouTube, Facebook, Instagram and TikTok. Availability depends on the source and post.

<p align="center"><a href="docs/visuals/v1.0.9/social-transfer.mp4"><img src="docs/visuals/v1.0.9/social-transfer.gif" alt="Downbound analyzing and downloading a real YouTube video, with live speed and progress" width="960"></a></p>

<p align="center"><sub>YouTube &middot; 170.88 MB &middot; 720p MP4 &middot; Original playback timing. <a href="docs/visuals/v1.0.9/social-transfer.mp4">Watch MP4</a> &middot; <a href="docs/visuals/v1.0.9/media-studio-final.png">Format selection</a></sub></p>

## Torrents and browser integration

<table><tr><td width="65%"><a href="docs/visuals/v1.0.9/torrent-selection.png"><img src="docs/visuals/v1.0.9/torrent-selection.png" alt="Torrent file selection with individual priorities" width="520"></a></td><td width="35%"><a href="docs/visuals/v1.0.9/browser-assistant.png"><img src="docs/visuals/v1.0.9/browser-assistant.png" alt="Connected Browser Assistant capture interface in Brave" width="220"></a></td></tr><tr><td><strong>Torrents</strong><br>Select files and set individual priorities.</td><td><strong>Browser Assistant</strong><br>Send files, discover media and collect images.</td></tr></table>

Twelve themes and seven interface languages. [Light appearance](docs/visuals/v1.0.9/downloads-porcelain.png) &middot; [Product gallery](docs/SHOWCASE.md)

## Windows packages

| Installer | Portable | Endurance qualification |
| ---: | ---: | ---: |
| **158.81 MB** | **122.43 MB** | **2 hours** |
| 158,806,016 bytes | 122,429,234 bytes | 5,856 verified files |

Current v1.0.10 download sizes (decimal MB). The endurance run used the preceding V7 candidate; the published 1.0.10 packages passed separate Windows CI. The installer combines a native C++ launcher, compressed .NET 10/WPF shell and separate NSIS engine. The desktop application uses Electron.

[Packaging details](docs/PACKAGING.md) &middot; [Native setup preview](docs/visuals/v1.0.9/installer-welcome.png) &middot; [Release checksums](https://github.com/777world/Downbound/releases/latest/download/SHA256SUMS.txt)

## Installation and verification

Run the installer for desktop shortcuts and browser integration, or choose the portable edition to run without installation. Both are for 64-bit Windows 10/11. The executables are unsigned; Windows SmartScreen may warn. Verify the release checksums before running either file.

The v1.0.10 release passed Windows CI, including **833 desktop and 177 browser-handoff source tests** with zero failures or skips in those groups, installer lifecycle and portable verification. All 11 published assets were independently re-downloaded and hash verified. The V7 candidate completed 488 workload cycles (91.50 GiB) with zero recorded renderer exceptions and no retained idle transfer workers.

[Installation guide](docs/INSTALL_WINDOWS.md) &middot; [Windows CI results](https://github.com/777world/Downbound/actions/runs/48653867061) &middot; [Endurance report](docs/benchmarks/v7-endurance.md) &middot; [Cycle measurements](docs/benchmarks/v7-endurance-cycles.csv)

## Technology and privacy

Electron 45 · React 18 · JavaScript · Node.js · SQLite · WebTorrent · FFmpeg · optional yt-dlp · native WPF installer.

The renderer is sandboxed and context-isolated. Privileged operations use validated IPC. Transfer history and preferences are stored locally; browser communication is authenticated. Cookie forwarding is configurable. Download only content you are authorized to save.

[Architecture](docs/ARCHITECTURE.md) &middot; [Privacy](PRIVACY.md) &middot; [Security](SECURITY.md) &middot; [Benchmarks](docs/PERFORMANCE_BENCHMARKS.md)

## Documentation

| Using Downbound | Development |
| --- | --- |
| [Installation and upgrades](docs/INSTALL_WINDOWS.md) | [Build and test setup](docs/INSTALL_WINDOWS.md) |
| [Product gallery](docs/SHOWCASE.md) | [Architecture](docs/ARCHITECTURE.md) |
| [Browser integration](docs/NATIVE_MESSAGING.md) | [Verification](docs/VERIFICATION.md) |
| [Command line](docs/COMMAND_LINE.md) | [Media maintenance](docs/MEDIA_MAINTENANCE.md) |
| [Troubleshooting](docs/FAQ.md) | [Headless operation](docs/HEADLESS.md) |
| [Changelog](CHANGELOG.md) | [Contributing](CONTRIBUTING.md) |
| [Report an issue](https://github.com/777world/Downbound/issues/new/choose) | [Roadmap](docs/ROADMAP.md) |

## Support

Downbound is free and open source. Contributions, bug reports and optional donations are welcome. Donations do not unlock features.

<p align="center">
  <a href="https://www.paypal.com/paypalme/aceevisuals"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/visuals/buttons/support.svg"><img src="docs/visuals/buttons/support-light.svg" alt="Support Downbound" width="224" height="48"></picture></a>
</p>

[GPL-3.0-only](LICENSE) &middot; [Third-party notices](NOTICE) &middot; [Trademark policy](TRADEMARKS.md)

Copyright © 2026 Acevisuals Dev Co.
