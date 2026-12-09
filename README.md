<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-white.png">
    <img src="assets/brand/lockup-horizontal-black.png" alt="Downbound" width="320">
  </picture>
</h1>

<p align="center">A Windows download manager for files, media and torrents.</p>

<p align="center">
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Setup.exe"><img src="docs/visuals/buttons/download.svg" alt="Download Downbound installer for Windows" width="224" height="48"></a>
  &nbsp;
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Portable.exe"><img src="docs/visuals/buttons/portable.svg" alt="Download Downbound portable edition" width="224" height="48"></a>
</p>

<p align="center">
  <a href="https://github.com/777world/Downbound/releases/latest"><img src="https://img.shields.io/github/v/release/777world/Downbound?label=release&amp;color=1a7f37&amp;style=flat" alt="Latest GitHub release"></a>
  <a href="https://github.com/777world/Downbound/actions/workflows/ci.yml"><img src="https://github.com/777world/Downbound/actions/workflows/ci.yml/badge.svg?branch=main" alt="Source checks on main"></a>
  <a href="https://github.com/777world/Downbound/actions/runs/48217731002"><img src="https://github.com/777world/Downbound/actions/workflows/release.yml/badge.svg?branch=verify%2F1.0.8-split-installer&amp;event=workflow_dispatch" alt="Windows verification for Downbound 1.0.9"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/777world/Downbound?style=flat" alt="License"></a>
</p>

<p align="center"><strong>158.81 MB installer</strong> &middot; 122.42 MB portable &middot; Windows 10/11 x64</p>
<p align="center"><sub>Electron desktop application &middot; GPL-3.0-only &middot; Release 1.0.9</sub></p>

<p align="center">
  <a href="https://777world.github.io/Downbound/">Website</a>
  &nbsp;&middot;&nbsp;
  <a href="docs/INSTALL_WINDOWS.md">Installation guide</a>
  &nbsp;&middot;&nbsp;
  <a href="docs/PERFORMANCE_BENCHMARKS.md">Benchmarks</a>
  &nbsp;&middot;&nbsp;
  <a href="docs/VERIFICATION.md">Verification</a>
  &nbsp;&middot;&nbsp;
  <a href="#support">Support</a>
</p>

<p align="center">
  <a href="docs/SHOWCASE.md"><img src="docs/visuals/live-demo.gif" alt="Downbound download workspace: three verified local transfers and interface navigation" width="960"></a>
</p>

<p align="center"><sub>Three verified local 4 MiB transfers. Edited capture; not an internet speed benchmark.</sub></p>

## Features

- **Downloads:** resumable HTTP(S), FTP/FTPS, SFTP and MEGA transfers, mirror plans, queues, schedules and checksum verification.
- **Media Studio:** inspect formats, audio and subtitles for supported sources; media availability depends on content and browser access.
- **Torrents:** select files and manage transfer priorities.
- **Browser Assistant:** send downloads, discover media and collect images through an authenticated local connection.
- **Personalization:** twelve themes and seven interface languages.

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/visuals/media-studio.png"><img src="docs/visuals/media-studio.png" alt="Media Studio workspace" width="100%"></a>
      <strong>Media Studio</strong>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/visuals/torrents.png"><img src="docs/visuals/torrents.png" alt="Torrent workspace" width="100%"></a>
      <strong>Torrents</strong>
    </td>
  </tr>
</table>

[Full product gallery](docs/SHOWCASE.md) · [Browser integration](docs/NATIVE_MESSAGING.md)

## Optimized Windows distribution

Downbound 1.0.9 reduces download size through optimized packaging rather than removing application features. The installer includes the Electron application, its required runtime, and a self-contained native Windows setup experience.

| Package | v1.0.8 | v1.0.9 | Size reduction |
| --- | ---: | ---: | ---: |
| Windows x64 installer | 263.98 MB | **158.81 MB** | **39.84%** |
| Portable edition | 177.03 MB | **122.42 MB** | **30.85%** |

Sizes are measured release downloads (decimal MB, rounded to two places), not installed disk usage or memory consumption. The current installer is exactly 158,814,720 bytes.

- **Split installer:** a native C++ launcher contains a compressed WPF setup shell and a separate NSIS installation engine, avoiding duplicate installer payloads.
- **Compression:** 7-Zip LZMA2/BCJ2 compression reduces distribution size while retaining the full WPF runtime and the black branded installer and uninstaller.
- **Integrity:** embedded components are checked using SHA-256; release assembly requires verified installation, repair and uninstall evidence and enforces the approved 159,252,992-byte installer ceiling.

**Verified for v1.0.9:** 1,097 automated regression tests passed with zero failures or skips; all 397 application files matched after fresh installation, reinstallation and updater-style repair. The exact v1.0.8 to v1.0.9 upgrade also passed with history and settings retained. Portable operation was tested separately.

[Official release and checksums](https://github.com/777world/Downbound/releases/tag/v1.0.9) · [Windows verification](https://github.com/777world/Downbound/actions/runs/48217731002) · [Cross-version upgrade verification](https://github.com/777world/Downbound/actions/runs/48242065273)

## Technology

| Component | Implementation |
| --- | --- |
| Desktop runtime | Electron 45 (Chromium and Node.js) |
| Interface | React 18, JavaScript, CSS and Vite 6 |
| Transfer services | Node.js asynchronous streams; WebTorrent for torrents |
| Local storage | SQLite via better-sqlite3, durable transfer checkpoints |
| Media processing | FFmpeg with software AV1 decoding; optional yt-dlp |
| Windows installer | C# / .NET 10 / WPF, native C++ launcher, electron-builder and NSIS |
| Browser integration | JavaScript browser extension, authenticated local WebSocket and compiled C# native messaging bootstrap |

The desktop renderer is sandboxed and context-isolated. Privileged transfer, filesystem and database operations remain in the main process behind validated IPC. The setup executable is native Windows software; the installed desktop application uses Electron.

[Architecture and lifecycle contracts](docs/ARCHITECTURE.md) · [Build and installation guide](docs/INSTALL_WINDOWS.md)

## Getting started

Use the installer for desktop shortcuts and browser integration, or choose the portable edition to run without installation. Verify the [SHA-256 checksums](https://github.com/777world/Downbound/releases/latest/download/SHA256SUMS.txt) before running either unsigned executable. Windows SmartScreen may warn.

- **Requirements:** Windows 10 or 11, 64-bit. No administrator rights needed (per-user install).
- **Install:** run `Downbound Setup.exe` and follow the setup screens.
- **Upgrade:** run the newer installer over the existing one; downloads, history and settings are kept.
- **Uninstall:** use *Settings → Apps* or the Start Menu entry. Downloaded files, history and settings are kept unless you tick *Also remove application data*.
- **Portable:** `Downbound Portable.exe` runs without installing; it stores settings and history in `%APPDATA%\Downbound`, the same place as the installed app.
- **MEGA:** paste `/file/`, `/folder/` or `/embed/` links in *New download*. Decryption keys are never saved in history; unfinished downloads keep them in Windows-encrypted storage.

[Installation and upgrades](docs/INSTALL_WINDOWS.md) · [Release verification](docs/VERIFICATION.md) · [Troubleshooting](docs/FAQ.md) · [Wiki](https://github.com/777world/Downbound/wiki) · [Report a bug](https://github.com/777world/Downbound/issues/new/choose)

## Privacy and security

Transfer history and preferences stay on the device. Browser connections use authenticated loopback communication. Cookie forwarding is configurable. Signed media-tool updates and transfer-integrity checks are maintained separately from app releases.

[Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Architecture](docs/ARCHITECTURE.md)

Download only content you are authorized to save. No DRM bypass or platform affiliation is implied.

## Development

[Downbound command line](docs/COMMAND_LINE.md) covers direct HTTP(S) downloads, resume, destination inspection, and JSON output for scripts.

The [Windows development guide](docs/INSTALL_WINDOWS.md) is the canonical source for prerequisites, tool preparation, tests and local builds. Follow its complete setup sequence before running tests or packaging; a plain dependency install is not sufficient.

[Verification](docs/VERIFICATION.md) · [Contributing](CONTRIBUTING.md) · [Brand assets](assets/brand)

## Documentation

| Product | Development |
| --- | --- |
| [Installation](docs/INSTALL_WINDOWS.md) | [Architecture](docs/ARCHITECTURE.md) |
| [Product gallery](docs/SHOWCASE.md) | [Verification](docs/VERIFICATION.md) |
| [Performance benchmarks](docs/PERFORMANCE_BENCHMARKS.md) | [Command line](docs/COMMAND_LINE.md) |
| [Browser setup](docs/NATIVE_MESSAGING.md) | [Media maintenance](docs/MEDIA_MAINTENANCE.md) |
| [FAQ](docs/FAQ.md) | [Headless operation](docs/HEADLESS.md) |
| [Changelog](CHANGELOG.md) | [Roadmap](docs/ROADMAP.md) |

## Support

Downbound is free and open source. If it is useful to you, a voluntary contribution helps support its continued development. Donations are optional and do not unlock features.

<p align="center">
  <a href="https://www.paypal.com/paypalme/aceevisuals"><img src="docs/visuals/buttons/support.svg" alt="Support Downbound" width="224" height="48"></a>
</p>

You can also help by reporting reproducible bugs, contributing improvements, or starring the repository.

## License

[GPL-3.0-only](LICENSE) · [Third-party notices](NOTICE) · [Trademark policy](TRADEMARKS.md)

Copyright © 2026 Acevisuals Dev Co.
