# Downbound

![Downbound — Everything you download. One place.](docs/visuals/overview.png)

A Windows download manager for files, media and torrents. Resume transfers, organize queues, inspect media formats and send downloads directly from your browser.

**Windows x64 · Open source · Apache-2.0**

[Releases](https://github.com/777world/Downbound/releases) · [Installation](docs/INSTALL_WINDOWS.md) · [Performance](docs/PERFORMANCE_BENCHMARKS.md) · [Documentation](#documentation)

## Downbound in action

![Actual Downbound download workflow, from adding a link to completion](docs/visuals/live-demo.gif)

Real 4 MiB local HTTP transfer with byte-for-byte verification. The source is deliberately rate-limited to make progress visible; the click indicator is added for clarity.

[More desktop interactions (MP4)](docs/visuals/demo.mp4?raw=true) · [Full product gallery](docs/SHOWCASE.md)

## Explore Downbound

<table>
<tr>
<td width="50%" valign="top">
<a href="docs/visuals/downloads.png"><img src="docs/visuals/downloads.png" alt="Actual download workspace" width="100%"></a>
<strong>Download workspace</strong><br>Resume transfers, manage queues and organize files.
</td>
<td width="50%" valign="top">
<a href="docs/visuals/media-studio.png"><img src="docs/visuals/media-studio.png" alt="Actual Media Studio format and metadata views" width="100%"></a>
<strong>Media Studio</strong><br>Inspect available formats, thumbnails and subtitles.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/visuals/torrents.png"><img src="docs/visuals/torrents.png" alt="Actual torrent file selection" width="100%"></a>
<strong>Torrents</strong><br>Choose individual files and download priorities.
</td>
<td width="50%" valign="top">
<a href="docs/visuals/browser-assistant.png"><img src="docs/visuals/browser-gallery.png" alt="Actual connected image picker with verified batch result" width="100%"></a>
<strong>Browser Assistant</strong><br>Send files, discover media and save image batches with explicit consent.
</td>
</tr>
</table>

[Browser setup](docs/NATIVE_MESSAGING.md) · [Themes and personalization](docs/visuals/personalization.png) · [Full-size captures and evidence](docs/SHOWCASE.md)

![YouTube, TikTok, Instagram, Facebook, Reddit and Vimeo media source examples](docs/visuals/media-sources.svg)

YouTube format analysis; browser-assisted playback capture for supported TikTok, Instagram and Facebook posts; dedicated Reddit handling and Vimeo offered-file discovery. Availability depends on the content, source and browser session. These are not guarantees of every platform's current compatibility or speed. Download only content you are authorized to save. No DRM bypass.

## Performance

<table>
<tr>
<td width="50%" valign="top"><a href="docs/visuals/social-performance.png"><img src="docs/visuals/social-performance.png" alt="Four measured public-video downloads and actual completed transfer list" width="100%"></a><strong>Media transfers</strong><br>Real public-video acceptance measurements, November 29, 2026. <a href="docs/SHOWCASE.md#social-media-transfers">Test evidence</a>.</td>
<td width="50%" valign="top"><a href="docs/visuals/browser-assistant.png"><img src="docs/visuals/browser-assistant.png" alt="Real browser extension capture and image picker" width="100%"></a><strong>Batch images</strong><br>50 small local SVG fixtures saved in 2.737 seconds. <a href="docs/SHOWCASE.md#browser-image-collection">Test conditions</a>.</td>
</tr>
</table>


![Selected historical benchmark wins against Mister Download Manager 0.5.2 CLI](docs/benchmarks/selected-wins.svg)

Three selected wins from controlled local HTTP comparisons against MDM 0.5.2 CLI, with three runs per application per workload and verified file integrity. Historical candidate builds, not a universal speed ranking.

[All measured results, raw data and methodology](docs/PERFORMANCE_BENCHMARKS.md) · [Browser image batch evidence](docs/SHOWCASE.md#browser-image-collection)

## Getting started

See [Releases](https://github.com/777world/Downbound/releases) for published installers when available. Verify the published SHA-256 checksum before running an installer. For source builds, follow the [Windows installation and development guide](docs/INSTALL_WINDOWS.md).

Downbound supports HTTP(S), FTP/FTPS, SFTP, MEGA, mirror plans, batch intake, named queues, scheduling, transfer limits, checksum verification and non-overwriting file publication. Twelve themes and seven interface languages are included.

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

The candidate build stays local. Windows verification runs on pull requests and manual dispatch; it does not publish releases automatically.

## Documentation

| Guide | Contents |
| --- | --- |
| [Product gallery](docs/SHOWCASE.md) | Full-size captures and their context |
| [Installation](docs/INSTALL_WINDOWS.md) | Setup, upgrades, uninstall and local builds |
| [Architecture](docs/ARCHITECTURE.md) | Process boundaries, engines and lifecycle |
| [Browser integration](docs/NATIVE_MESSAGING.md) | Setup, permissions and local connection |
| [Headless operation](docs/HEADLESS.md) | Opt-in local automation |
| [Performance](docs/PERFORMANCE_BENCHMARKS.md) | Measurements and limitations |
| [Contributing](CONTRIBUTING.md) | Development and test expectations |
| [Security](SECURITY.md) · [Privacy](PRIVACY.md) | Vulnerability reporting and data handling |

## License

Project code is licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for third-party attribution, tool provenance and brand terms.
