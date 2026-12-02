# Downbound

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-white.png">
  <img src="assets/brand/lockup-horizontal-black.png" alt="Downbound" width="360">
</picture>

![Downbound — Everything you download. One place.](docs/visuals/overview.png)

A Windows download manager for files, media and torrents. Resume transfers, organize queues and send downloads directly from your browser.

**Windows x64 · Open source · GPL-3.0-only**

[![Explore Downbound — Official website](https://img.shields.io/badge/Explore%20Downbound-Official%20Website-111111?style=for-the-badge&labelColor=111111)](https://777world.github.io/Downbound/)

[Installation & source builds](docs/INSTALL_WINDOWS.md) · [Releases](https://github.com/777world/Downbound/releases) · [Performance](#performance) · [Documentation](#documentation)

Official Windows downloads are listed on [GitHub Releases](https://github.com/777world/Downbound/releases). The installer and portable edition are distributed with SHA-256 checksums.

The approved falcon identity is maintained in [the source brand assets](assets/brand) and the product gallery. Download the latest verified Windows release from GitHub Releases.

## Downbound in action

![Actual Downbound download workflow, from adding a link to completion](docs/visuals/live-demo.gif)

Three real 4 MiB local HTTP fixture transfers, all SHA-256 verified, captured in the isolated renderer with the new identity. This edited sequence is not a public internet speed benchmark. Local paths are redacted.

[More desktop interactions (MP4)](docs/visuals/demo.mp4?raw=true) · [Full product gallery](docs/SHOWCASE.md)

## Explore Downbound

<table>
<tr>
<td width="50%" valign="top">
<a href="docs/visuals/downloads.png"><img src="docs/visuals/downloads.png" alt="Actual download workspace" width="100%"></a>
<strong>Download workspace</strong><br>Resume transfers, manage queues and organize files.
</td>
<td width="50%" valign="top">
<a href="docs/visuals/media-studio.png"><img src="docs/visuals/media-studio.png" alt="Media Studio workspace" width="100%"></a>
<strong>Media Studio</strong><br>Inspect available formats, thumbnails and subtitles.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/visuals/torrents.png"><img src="docs/visuals/torrents.png" alt="Torrent workspace" width="100%"></a>
<strong>Torrents</strong><br>Choose individual files and download priorities.
</td>
<td width="50%" valign="top">
<a href="docs/visuals/browser-assistant.png"><img src="docs/visuals/browser-assistant.png" alt="Actual authenticated Chromium extension" width="100%"></a>
<strong>Browser Assistant</strong><br>Send files, discover media and save image batches with explicit consent.
</td>
</tr>
</table>

[Browser setup](docs/NATIVE_MESSAGING.md) · [Image batch test evidence](docs/SHOWCASE.md#browser-image-collection) · [Full-size captures and evidence](docs/SHOWCASE.md)

## Media &amp; social transfers

![Media source examples: YouTube, TikTok, Instagram, Facebook, Reddit, Vimeo, Twitch, Kick, SoundCloud, Dailymotion, Bandcamp and more](docs/visuals/media-sources.svg)

Media discovery and browser-assisted transfers across recognized video, audio and live-stream sources.

[![Four historical measured public-media transfers](docs/visuals/social-performance.png)](docs/visuals/social-performance.png)

Four completed transfers from the November 29, 2026 browser acceptance run. Timings exclude analysis; file sizes and source conditions differ.

[Transfer evidence](docs/SHOWCASE.md#social-media-transfers) · [Recorded results](docs/benchmarks/social-media-acceptance.json)

Availability varies by content and browser session. Download only authorized content. No DRM bypass or affiliation.

## Collect images. Save them together.

[![Historical measured local image batch](docs/visuals/browser-gallery.png)](docs/visuals/browser-gallery.png)

50 small SVG fixtures saved in 2.737 seconds; all 52 unique files across two batches matched their source SHA-256 checksums. Historical local acceptance test; the original evidence is linked in the product gallery.

[Batch test evidence](docs/SHOWCASE.md#browser-image-collection) · [Recorded results](docs/benchmarks/browser-image-gallery.json)

## Performance

[Explore the benchmark dashboard](https://777world.github.io/Downbound/performance.html) · [Methodology and complete results](docs/PERFORMANCE_BENCHMARKS.md)

December 1 source-engine tests compare fresh-process HTTP transfers with MDM 0.5.2 CLI, including local and small public HTTPS workloads. All 50 head-to-head transfers passed SHA-256 verification. Downbound had the lower median in six of seven new workload comparisons; MDM won the remaining workload. The earlier 102 packaged-candidate measurements remain available, including workloads where MDM completed faster. Results are workload-specific; they do not establish a universal speed ranking or certify the current installer.

[![December 1 benchmark comparison against MDM 0.5.2 CLI](docs/benchmarks/dec01-median-comparison.svg)](docs/benchmarks/dec01-median-comparison.svg)

## Make it yours

[![Actual Downbound theme selection](docs/visuals/personalization.png)](docs/visuals/personalization.png)

Twelve built-in themes and seven interface languages.

[![Obsidian and Porcelain on the same real Downbound workspace](docs/visuals/appearance.png)](docs/visuals/appearance.png)

Actual isolated renderer captures in dark and light mode, with local paths redacted.

## Privacy and integrity

**Local workspace.** Transfer history and preferences are stored on the device.

**Authenticated browser connection.** The bridge binds to loopback and validates browser identity; cookie forwarding is configurable.

**Transfer integrity.** Validated ranges, resumable checkpoints, checksum verification when supplied, and non-overwriting file publication.

[Architecture](docs/ARCHITECTURE.md) · [Privacy policy](PRIVACY.md) · [Security policy](SECURITY.md)

## Getting started

Download **Downbound.Setup.exe** or **Downbound.Portable.exe** from [Releases](https://github.com/777world/Downbound/releases). Verify the SHA-256 checksum before running either file. For source builds, see the [Windows installation and development guide](docs/INSTALL_WINDOWS.md).

Downbound supports HTTP(S), FTP/FTPS, SFTP, MEGA, mirror plans, batch intake, named queues, scheduling, transfer limits, checksum verification and non-overwriting file publication.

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

The candidate build stays local. Lightweight source checks run on main and pull requests. Full Windows installer and portable verification runs manually or for release pull requests. Publication is separate and uses only approved, checksum-verified artifacts.

## Documentation

| Guide | Contents |
| --- | --- |
| [Product gallery](docs/SHOWCASE.md) | Full-size captures and their context |
| [Installation](docs/INSTALL_WINDOWS.md) | Setup, upgrades, uninstall and local builds |
| [Architecture](docs/ARCHITECTURE.md) | Process boundaries, engines and lifecycle |
| [Browser integration](docs/NATIVE_MESSAGING.md) | Setup, permissions and local connection |
| [Headless operation](docs/HEADLESS.md) | Opt-in local automation |
| [Performance](docs/PERFORMANCE_BENCHMARKS.md) | Measurements and limitations |
| [FAQ](docs/FAQ.md) | Platforms, browser integration and transfer behavior |
| [Roadmap](docs/ROADMAP.md) | Priorities and outstanding validation |
| [Verification](docs/VERIFICATION.md) | Local evidence and hosted verification scope |
| [Contributing](CONTRIBUTING.md) | Development and test expectations |
| [Security](SECURITY.md) · [Privacy](PRIVACY.md) | Vulnerability reporting and data handling |

## References

**Runtime & UI:** [Electron](https://github.com/electron/electron) · [Node.js](https://github.com/nodejs/node) · [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [SQLite](https://sqlite.org/)

**Transfers & media:** [WebTorrent](https://github.com/webtorrent/webtorrent) · [basic-ftp](https://github.com/patrickjuchli/basic-ftp) · [ssh2](https://github.com/mscdex/ssh2) · [MEGA.js](https://github.com/meganz/MEGA.js) · [ws](https://github.com/websockets/ws) · [yt-dlp](https://github.com/yt-dlp/yt-dlp) · [FFmpeg](https://github.com/FFmpeg/FFmpeg) · [TUF.js](https://github.com/theupdateframework/tuf-js)

**Windows & testing:** [.NET / WPF](https://learn.microsoft.com/dotnet/desktop/wpf/) · [electron-builder](https://github.com/electron-userland/electron-builder) · [Playwright](https://github.com/microsoft/playwright) · [Selenium](https://github.com/SeleniumHQ/selenium)

**Design assets:** [Inter](https://github.com/google/fonts/tree/main/ofl/inter) · [Cairo](https://github.com/google/fonts/tree/main/ofl/cairo) · [React Icons](https://github.com/react-icons/react-icons)

Third-party components retain their original licenses. See [NOTICE](NOTICE).

## License

Distributed under the [GNU General Public License v3.0](LICENSE).

Copyright © 2026 Acevisuals Dev Co.

See [NOTICE](NOTICE) for third-party attribution and [Trademark policy](TRADEMARKS.md) for the Downbound brand.
