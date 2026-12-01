# Downbound

![Downbound — Everything you download. One place.](docs/visuals/overview.png)

A Windows download manager for files, media and torrents. Resume transfers, organize queues and send downloads directly from your browser.

**Windows x64 · Open source · GPL-3.0-only**

[Installation & source builds](docs/INSTALL_WINDOWS.md) · [Releases](https://github.com/777world/Downbound/releases) · [Performance](#performance) · [Documentation](#documentation)

Source available now. The first official Windows installer is pending final acceptance.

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
<a href="docs/visuals/browser-assistant.png"><img src="docs/visuals/browser-assistant.png" alt="Actual connected browser capture and image selection controls" width="100%"></a>
<strong>Browser Assistant</strong><br>Send files, discover media and save image batches with explicit consent.
</td>
</tr>
</table>

[Browser setup](docs/NATIVE_MESSAGING.md) · [Image batch test evidence](docs/SHOWCASE.md#browser-image-collection) · [Full-size captures and evidence](docs/SHOWCASE.md)

## Media &amp; social transfers

![Media source examples: YouTube, TikTok, Instagram, Facebook, Reddit, Vimeo, Twitch, Kick, SoundCloud, Dailymotion, Bandcamp and more](docs/visuals/media-sources.svg)

Media discovery and browser-assisted transfers across recognized video, audio and live-stream sources.

[![Four measured public-video transfers and actual completed downloads](docs/visuals/social-performance.png)](docs/visuals/social-performance.png)

Four completed transfers from the November 29, 2026 browser acceptance run. Timings exclude analysis; file sizes and source conditions differ.

[Transfer evidence](docs/SHOWCASE.md#social-media-transfers) · [Recorded results](docs/benchmarks/social-media-acceptance.json)

Availability varies by content and browser session. Download only authorized content. No DRM bypass or affiliation.

## Collect images. Save them together.

[![Actual Browser Assistant image selection and measured local image batch](docs/visuals/browser-gallery.png)](docs/visuals/browser-gallery.png)

50 small SVG fixtures saved in 2.737 seconds; all 52 unique files across two batches matched their source SHA-256 checksums. Historical local acceptance test; the capture shows the three-image selection stage, not the timed batch.

[Batch test evidence](docs/SHOWCASE.md#browser-image-collection) · [Recorded results](docs/benchmarks/browser-image-gallery.json)

## Performance

![Selected historical benchmark wins against Mister Download Manager 0.5.2 CLI](docs/benchmarks/selected-wins.svg)

Three selected wins from controlled local HTTP comparisons against MDM 0.5.2 CLI, with three runs per application per workload and verified file integrity. Historical candidate builds, not a universal speed ranking.

[All measured results, raw data and methodology](docs/PERFORMANCE_BENCHMARKS.md) · [Browser image batch evidence](docs/SHOWCASE.md#browser-image-collection)

## Make it yours

[![Actual Downbound theme selection](docs/visuals/personalization.png)](docs/visuals/personalization.png)

Twelve built-in themes and seven interface languages.

[![Obsidian and Porcelain on the same real Downbound workspace](docs/visuals/appearance.png)](docs/visuals/appearance.png)

Actual packaged desktop captures in dark and light mode.

## Privacy and integrity

**Local workspace.** Transfer history and preferences are stored on the device.

**Authenticated browser connection.** The bridge binds to loopback and validates browser identity; cookie forwarding is configurable.

**Transfer integrity.** Validated ranges, resumable checkpoints, checksum verification when supplied, and non-overwriting file publication.

[Architecture](docs/ARCHITECTURE.md) · [Privacy policy](PRIVACY.md) · [Security policy](SECURITY.md)

## Getting started

See [Releases](https://github.com/777world/Downbound/releases) for published installers when available. Verify the published SHA-256 checksum before running an installer. For source builds, follow the [Windows installation and development guide](docs/INSTALL_WINDOWS.md).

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

The candidate build stays local. Lightweight source checks run on main and pull requests. Full Windows installer verification is manual only; neither workflow publishes releases.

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

## References & technologies

Downbound is built with and integrates the upstream projects below. This is a selected guide to the technologies used directly by the application, its bundled tools and its development checks—not a complete inventory of transitive dependencies.

**Desktop application and interface**

- [Electron](https://github.com/electron/electron) — cross-platform desktop runtime for the Downbound application.
- [React](https://github.com/facebook/react) — component-based desktop interface.
- [Vite](https://github.com/vitejs/vite) — renderer development server and production build tooling.
- [Zustand](https://github.com/pmndrs/zustand) — state management for the interface.
- [Node.js](https://github.com/nodejs/node) — JavaScript runtime for desktop services and development tooling.
- [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) and [SQLite](https://sqlite.org/) — local application data, settings and download history.

**Transfer and media engines**

- [WebTorrent](https://github.com/webtorrent/webtorrent) — torrent transfer engine.
- [basic-ftp](https://github.com/patrickjuchli/basic-ftp) — FTP and FTPS transfers.
- [ssh2](https://github.com/mscdex/ssh2) — SFTP connections and transfers.
- [MEGA.js](https://github.com/meganz/MEGA.js) — MEGA file access and transfers.
- [ws](https://github.com/websockets/ws) — authenticated local WebSocket connection between the desktop app and browser extension.
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — optional media extraction and downloading; installed only through Downbound's managed, checksum-verified tool flow.
- [FFmpeg](https://github.com/FFmpeg/FFmpeg) and [ffprobe](https://ffmpeg.org/ffprobe.html) — media processing and stream inspection.
- [TUF.js](https://github.com/theupdateframework/tuf-js) — signed metadata verification for media-provider updates.

**Windows packaging and verification**

- [.NET 10 and WPF](https://learn.microsoft.com/dotnet/desktop/wpf/) — native Windows Setup and uninstaller shell.
- [electron-builder](https://github.com/electron-userland/electron-builder) — desktop application packaging.
- [Playwright](https://github.com/microsoft/playwright) and [Selenium WebDriver](https://github.com/SeleniumHQ/selenium) — browser automation and integration testing.

**Typography and icons**

- [Inter](https://github.com/google/fonts/tree/main/ofl/inter) and [Cairo](https://github.com/google/fonts/tree/main/ofl/cairo) — bundled interface typefaces from Google Fonts.
- [React Icons](https://github.com/react-icons/react-icons) — bundled interface and browser-brand icon components.

Downbound's own code is licensed under [GPL-3.0-only](LICENSE). These upstream projects and bundled components retain their respective licenses; this section does not relicense them. See [NOTICE](NOTICE) for attribution and distribution details, and [package-lock.json](package-lock.json) for the resolved npm dependency tree.

## License

Distributed under the [GNU General Public License v3.0](LICENSE).

Copyright © 2026 Acevisuals Dev Co.

See [NOTICE](NOTICE) for third-party attribution and [Trademark policy](TRADEMARKS.md) for the Downbound brand.
