<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-white.png">
    <img src="assets/brand/lockup-horizontal-black.png" width="380" alt="Downbound">
  </picture>
</p>

<p align="center"><strong>File, media and torrent downloads. One Windows workspace.</strong></p>
<p align="center"><a href="https://github.com/777world/Downbound/releases">Releases</a> &middot; <a href="docs/INSTALL_WINDOWS.md">Installation</a> &middot; <a href="docs/ARCHITECTURE.md">Architecture</a> &middot; <a href="docs/PERFORMANCE_BENCHMARKS.md">Benchmarks</a></p>

Downbound is a Windows-first desktop download manager with resumable transfers, media discovery and an authenticated browser bridge. It keeps transfer history and preferences on the local machine.

## Features

| | |
|---|---|
| **Files** | Resumable HTTP(S), FTP/FTPS, SFTP, MEGA, mirror plans and batch intake. |
| **Media** | Supported media discovery, available format selection, subtitles, metadata, clips and bounded clear HLS recording. |
| **Torrents** | Magnet and torrent files, selective transfers, checkpoints and RSS feeds. |
| **Browser integration** | Local authenticated handoff, supported generated files, image galleries and explicit consent. |
| **Workspace** | Named queues, tags, speed and concurrency limits, scheduling, themes and seven interface languages. |
| **Integrity** | Range validation, durable checkpoints, checksum verification and non-overwriting file publication. |

Downbound does not bypass DRM or access restrictions. Website compatibility depends on the source and authorized access.

## Performance

![Measured comparison with Mister Download Manager](docs/benchmarks/mdm-current-rematch.svg)

In this 64 MiB local HTTP matrix, the tested Downbound candidate finished the bandwidth-limited workload faster than MDM 0.5.2 CLI. MDM was faster in the other two workloads. All 18 transfers passed integrity checks. See [complete results, timing definitions, package hashes and methodology](docs/PERFORMANCE_BENCHMARKS.md), including equal-bandwidth comparisons. These are historical candidate measurements, not a claim about the latest build or general internet speeds.

## Installation

This repository starts with source code. No official installer has been published here yet. Consult [Windows installation](docs/INSTALL_WINDOWS.md) for candidate builds and checksum verification. An unsigned installer may trigger SmartScreen; source tests alone do not certify installation or security.

## Development

Requirements: Windows 10/11 x64, Node.js 22.22+, npm, Visual Studio C++ Build Tools and Windows SDK, Python where native builds require it, and .NET 10 SDK.

```powershell
npm ci
npm run prepare:tools
npm run build:network-guard
npm run build-extension
npm test
npm run audit:locales -- --strict
npm run build:win:candidate
```

The source tree separates the Electron main process, React renderer, browser extension, shared modules, Windows setup shell and tests. See [architecture](docs/ARCHITECTURE.md), [browser integration](docs/NATIVE_MESSAGING.md) and [headless mode](docs/HEADLESS.md). The local candidate command does not publish releases.

## Security and privacy

Read [SECURITY.md](SECURITY.md) for private vulnerability reporting and [PRIVACY.md](PRIVACY.md) for data handling. No absolute security or universal compatibility claim is made.

## License

Apache-2.0 for project code. Third-party attribution and tool provenance are retained in [NOTICE](NOTICE).
