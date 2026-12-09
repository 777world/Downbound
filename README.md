<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-white.png">
    <img src="assets/brand/lockup-horizontal-black.png" alt="Downbound" width="300">
  </picture>
</h1>

<p align="center">A free, open-source Windows download manager for files, media and torrents.</p>

<p align="center">
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Setup.exe"><img src="docs/visuals/buttons/download.svg" alt="Download installer for Windows" width="224" height="48"></a>
  &nbsp;
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Portable.exe"><img src="docs/visuals/buttons/portable.svg" alt="Download portable edition" width="224" height="48"></a>
</p>

<p align="center"><a href="https://github.com/777world/Downbound/releases/latest">v1.0.9</a> &middot; Windows 10/11 x64 &middot; 158.81 MB installer / 122.42 MB portable</p>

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

## Features

- **Downloads** — HTTP(S), FTP/FTPS, SFTP and MEGA; pause, resume, queues, schedules, mirrors and checksum verification.
- **Media Studio** — inspect available video and audio formats, subtitles and metadata on supported sources.
- **Torrents** — inspect individual files, select what to download and set priorities.
- **Browser Assistant** — send downloads, discover media and collect images through an authenticated local connection.
- **Appearance** — twelve themes and seven interface languages.

<p align="center">
  <a href="docs/visuals/v1.0.9/torrent-selection.png"><img src="docs/visuals/v1.0.9/torrent-selection.png" alt="Actual Downbound 1.0.9 torrent file selection dialog with four files and per-file priorities" width="960"></a>
</p>

<p align="center"><sub>Torrent file selection &middot; Local metadata inspection, before starting a transfer. <a href="docs/SHOWCASE.md">More screenshots</a></sub></p>

## Windows packages

| | v1.0.9 | Smaller than v1.0.8 |
| --- | ---: | ---: |
| Installer | **158.81 MB** | 39.84% |
| Portable | **122.42 MB** | 30.85% |

Download sizes use decimal MB. The desktop application uses Electron; the installer uses a native C++ launcher, a compressed C#/.NET 10 WPF shell and a separate NSIS engine. Split packaging and LZMA2/BCJ2 compression avoid duplicate payloads while retaining the branded setup experience.

[Packaging details](docs/PACKAGING.md) &middot; [Release checksums](https://github.com/777world/Downbound/releases/latest/download/SHA256SUMS.txt)

## Installation and verification

Run the installer for desktop shortcuts and browser integration, or choose the portable edition to run without installation. Both are for 64-bit Windows 10/11. The executables are unsigned; Windows SmartScreen may warn. Verify the release checksums before running either file.

The v1.0.9 release passed **1,097 automated tests**, with no failures or skips. Fresh installation, reinstallation and repair verified all 397 application files. Uninstallation, portable operation and the exact upgrade from v1.0.8 were tested.

[Installation guide](docs/INSTALL_WINDOWS.md) &middot; [Windows CI results](https://github.com/777world/Downbound/actions/runs/48217731002) &middot; [Upgrade verification](https://github.com/777world/Downbound/actions/runs/48242065273)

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
  <a href="https://www.paypal.com/paypalme/aceevisuals"><img src="docs/visuals/buttons/support.svg" alt="Support Downbound" width="224" height="48"></a>
</p>

[GPL-3.0-only](LICENSE) &middot; [Third-party notices](NOTICE) &middot; [Trademark policy](TRADEMARKS.md)

Copyright © 2026 Acevisuals Dev Co.
