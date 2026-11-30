# Downbound

![Downbound — Everything you download. One place.](docs/visuals/overview.png)

A Windows download manager for files, media and torrents. Resume interrupted transfers, organize downloads into queues, inspect media before saving it, and send downloads directly from your browser.

**Windows x64 · Open source · Apache-2.0**

[Releases](https://github.com/777world/Downbound/releases) · [Installation](docs/INSTALL_WINDOWS.md) · [Benchmarks](docs/PERFORMANCE_BENCHMARKS.md) · [Documentation](#documentation)

## Getting started

See [Releases](https://github.com/777world/Downbound/releases) for published installers, when available. To build Downbound yourself, follow the [Windows build guide](docs/INSTALL_WINDOWS.md). Verify the published SHA-256 checksum before running a release installer.

## Download workspace

![Actual Downbound completed downloads, queue and tag controls](docs/visuals/downloads.png)

Manage files in one workspace with named queues, tags, search, filters, scheduling and speed limits. HTTP(S), FTP/FTPS, SFTP, MEGA, mirror plans and batch intake are supported.

## Media Studio

![Real Downbound Media Studio showing YouTube quality selection, thumbnail variants and subtitles](docs/visuals/media-studio.png)

Inspect available video and audio formats, preview thumbnails, read descriptions and select subtitle tracks. Tags appear when supplied by the source. Choose a quality, audio track and destination before downloading.

The artwork combines real views of a public YouTube video analyzed by Downbound 2.7.3. It demonstrates metadata discovery, not a completed video transfer. No creator affiliation or endorsement is implied.

## Browser integration

![Actual browser catalog and connection setup in Downbound](docs/visuals/browser-integration.png)

Prepare the browser extension and verify its authenticated local connection. Browser handoff uses explicit consent. The artwork shows the setup interface, not an active browser connection.

[Browser setup and permissions](docs/NATIVE_MESSAGING.md)

## Torrents

![Real Downbound torrent picker showing individual files, selection and priorities](docs/visuals/torrents.png)

Open a magnet link or torrent file, choose the files you want, and set priorities and sharing preferences. Checkpoints and RSS feeds are supported.

The screenshot shows file selection for an original sample bundle before downloading.

## Personalization

![Actual Downbound themes page with twelve built-in themes](docs/visuals/personalization.png)

Choose from twelve built-in themes or follow Windows appearance automatically. Seven interface languages are supported.

## Product demonstration

[Watch Downbound in action (18 seconds, MP4)](docs/visuals/demo.mp4?raw=true)

Actual recording of the packaged desktop application navigating completed sample downloads and switching themes. No simulated UI or transfer statistics.

Downbound supports range validation, durable checkpoints, checksum verification and non-overwriting file publication. It does not bypass DRM or access restrictions. Download only content you are authorized to save.

## Performance

![Three selected historical benchmark wins against Mister Download Manager 0.5.2 CLI](docs/benchmarks/selected-wins.svg)

Three selected wins from controlled local HTTP comparisons against Mister Download Manager 0.5.2 CLI. Each workload used three runs per application with matching file integrity checks. The measurements come from different historical candidate builds, not the current commit or public internet speed tests.

[Full results, raw measurements, package hashes and methodology](docs/PERFORMANCE_BENCHMARKS.md)

## Development

Windows 10/11 x64, Node.js 22.22+, npm, Visual Studio C++ Build Tools, Windows SDK and .NET 10 SDK are required. Python may be required for native dependencies.

```powershell
npm ci
npm run prepare:tools
npm run build:network-guard
npm run build-extension
npm test
npm run audit:locales -- --strict
npm run build:win:candidate
```

The candidate build stays local. Windows verification runs on pull requests and manual dispatch; it does not automatically publish releases. See the [build guide](docs/INSTALL_WINDOWS.md) for details.

## Documentation

| Guide | Contents |
| --- | --- |
| [Installation](docs/INSTALL_WINDOWS.md) | Setup, upgrades, uninstall and local builds |
| [Architecture](docs/ARCHITECTURE.md) | Processes, transfer engines and lifecycle contracts |
| [Browser integration](docs/NATIVE_MESSAGING.md) | Extension setup, consent and local connection |
| [Headless operation](docs/HEADLESS.md) | Opt-in local automation |
| [Performance](docs/PERFORMANCE_BENCHMARKS.md) | Reproducible measurements and limitations |
| [Contributing](CONTRIBUTING.md) | Development and test expectations |
| [Security](SECURITY.md) · [Privacy](PRIVACY.md) | Vulnerability reporting and browser assistant data handling |

## License

Project code is licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution, tool provenance and brand terms.
