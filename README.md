<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-white.png">
    <img src="assets/brand/lockup-horizontal-black.png" alt="Downbound" width="320">
  </picture>
</h1>

<p align="center">A Windows download manager for files, media and torrents.</p>

<p align="center">
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Setup.exe"><img src="docs/visuals/buttons/download.svg" alt="Download Downbound installer for Windows" width="192" height="42"></a>
  &nbsp;
  <a href="https://github.com/777world/Downbound/releases/latest/download/Downbound.Portable.exe"><img src="docs/visuals/buttons/portable.svg" alt="Download Downbound portable edition" width="192" height="42"></a>
</p>

<p align="center">
  <a href="https://github.com/777world/Downbound/releases/latest"><img src="https://img.shields.io/github/v/release/777world/Downbound?label=release&amp;color=1a7f37&amp;style=flat" alt="Latest GitHub release"></a>
  <a href="https://github.com/777world/Downbound/actions/workflows/ci.yml"><img src="https://github.com/777world/Downbound/actions/workflows/ci.yml/badge.svg?branch=main" alt="Source checks on main"></a>
  <a href="https://github.com/777world/Downbound/actions/workflows/release.yml"><img src="https://github.com/777world/Downbound/actions/workflows/release.yml/badge.svg" alt="Windows verification"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/777world/Downbound?style=flat" alt="License"></a>
</p>

<p align="center"><sub>Windows 10/11 x64 &middot; GPL-3.0-only</sub></p>

<p align="center">
  <a href="https://777world.github.io/Downbound/">Website</a>
  &nbsp;&middot;&nbsp;
  <a href="docs/INSTALL_WINDOWS.md">Installation guide</a>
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

## Getting started

Use the installer for desktop shortcuts and browser integration, or choose the portable edition to run without installation. Verify the [SHA-256 checksums](https://github.com/777world/Downbound/releases/latest/download/SHA256SUMS.txt) before running either unsigned executable. Windows SmartScreen may warn.

- **Requirements:** Windows 10 or 11, 64-bit. No administrator rights needed (per-user install).
- **Install:** run `Downbound Setup.exe` and follow the setup screens.
- **Upgrade:** run the newer installer over the existing one; downloads, history and settings are kept.
- **Uninstall:** use *Settings → Apps* or the Start Menu entry. Downloaded files, history and settings are kept unless you tick *Also remove application data*.
- **Portable:** `Downbound Portable.exe` runs without installing; it stores settings and history in `%APPDATA%\Downbound`, the same place as the installed app.
- **MEGA:** paste `/file/`, `/folder/` or `/embed/` links in *New download*. Decryption keys are never saved in history; unfinished downloads keep them in Windows-encrypted storage.

[Installation and upgrades](docs/INSTALL_WINDOWS.md) · [Release verification](docs/VERIFICATION.md) · [Troubleshooting](docs/FAQ.md) · [Wiki](https://github.com/777world/Downbound/wiki) · [Report a bug](https://github.com/777world/Downbound/issues/new/choose)

## Performance

<p align="center">
  <a href="docs/PERFORMANCE_BENCHMARKS.md"><img src="docs/benchmarks/performance-panel.gif" alt="December 1 source-engine retests: Downbound had lower median completion time in six of seven workloads. Python ZIP: 0.850 vs 1.161 s; curl archive: 0.638 vs 1.129 s; local single stream with latency: 1.718 vs 1.607 s, favoring MDM." width="960"></a>
</p>

50 checksum-verified source-engine runs and 102 historical packaged transfers are documented, including results favoring MDM. These are not benchmarks of the current installer or guarantees of internet speed.

[Full benchmarks and methodology](docs/PERFORMANCE_BENCHMARKS.md) &middot; [Interactive dashboard](https://777world.github.io/Downbound/performance.html)

## Privacy and security

Transfer history and preferences stay on the device. Browser connections use authenticated loopback communication. Cookie forwarding is configurable. Signed media-tool updates and transfer-integrity checks are maintained separately from app releases.

[Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Architecture](docs/ARCHITECTURE.md)

Download only content you are authorized to save. No DRM bypass or platform affiliation is implied.

## Development

The [Windows development guide](docs/INSTALL_WINDOWS.md) is the canonical source for prerequisites, tool preparation, tests and local builds. Follow its complete setup sequence before running tests or packaging; a plain dependency install is not sufficient.

[Verification](docs/VERIFICATION.md) · [Contributing](CONTRIBUTING.md) · [Brand assets](assets/brand)

## Documentation

| Product | Development |
| --- | --- |
| [Installation](docs/INSTALL_WINDOWS.md) | [Architecture](docs/ARCHITECTURE.md) |
| [Product gallery](docs/SHOWCASE.md) | [Verification](docs/VERIFICATION.md) |
| [Browser setup](docs/NATIVE_MESSAGING.md) | [Media maintenance](docs/MEDIA_MAINTENANCE.md) |
| [FAQ](docs/FAQ.md) | [Headless operation](docs/HEADLESS.md) |
| [Changelog](CHANGELOG.md) | [Roadmap](docs/ROADMAP.md) |

## Support

Downbound is free and open source. If it is useful to you, a voluntary contribution helps support its continued development. Donations are optional and do not unlock features.

<p align="center">
  <a href="https://www.paypal.com/paypalme/aceevisuals"><img src="docs/visuals/buttons/support.svg" alt="Support Downbound via PayPal" width="192" height="42"></a>
</p>

You can also help by reporting reproducible bugs, contributing improvements, or starring the repository.

## License

[GPL-3.0-only](LICENSE) · [Third-party notices](NOTICE) · [Trademark policy](TRADEMARKS.md)

Copyright © 2026 Acevisuals Dev Co.
