# Windows packaging

## Measured release sizes

| Package | v1.0.8 | v1.0.9 | v1.0.10 |
| --- | ---: | ---: | ---: |
| Installer | 263,982,437 bytes | 158,814,720 bytes | 158,806,016 bytes |
| Portable | 177,033,657 bytes | 122,421,672 bytes | 122,429,234 bytes |

These are compressed download sizes, not installed disk usage or memory consumption.

The Windows installer is a native C++ resource launcher with a compressed, self-contained .NET 10/WPF shell and a separate NSIS installation engine. This avoids duplicating the setup shell inside the engine. LZMA2/BCJ2 compression preserves the application payload and black branded setup and uninstall experience. Embedded resources are verified with SHA-256. The release gate enforces the approved 159,252,992-byte installer ceiling.

The application itself uses Electron 45 (Chromium and Node.js), React 18, JavaScript, CSS and Vite 6. Transfers use Node.js asynchronous streams and WebTorrent. Local storage uses SQLite via better-sqlite3. Media processing uses FFmpeg with software AV1 decoding and optional yt-dlp. Browser integration uses a JavaScript extension, authenticated local WebSocket and compiled C# native messaging bootstrap.

## Verification

The [published 1.0.10 package](https://github.com/777world/Downbound/releases/tag/v1.0.10) passed the [Windows verification workflow](https://github.com/777world/Downbound/actions/runs/48653867061). See [current verification](VERIFICATION.md) and the [V7 endurance report](benchmarks/v7-endurance.md) for exact scope and measurements.

The historical 1.0.9 package passed 1,097 automated tests with zero failures or skips, exact installed-file comparisons for 397 application files after installation/reinstallation/repair, portable verification, and an actual previous-release upgrade preserving history and settings. The exact upgrade test exercised updater-style arguments, not the entire live update service. The EXEs are unsigned.

- [Official release](https://github.com/777world/Downbound/releases/latest)
- [Complete Windows verification](https://github.com/777world/Downbound/actions/runs/48217731002)
- [Exact upgrade verification](https://github.com/777world/Downbound/actions/runs/48242065273)
- [Verification documentation](VERIFICATION.md)
- [Build and installation guide](INSTALL_WINDOWS.md)
- [Architecture](ARCHITECTURE.md)
