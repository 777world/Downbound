# Windows installation, development and release

## Install the desktop app

Use [GitHub Releases](https://github.com/777world/Downbound/releases) for official Windows downloads. The installer and portable launcher are supplied with SHA-256 checksums.

1. Download `Downbound.Setup.exe` and the matching `SHA256SUMS.txt` from the same release.
2. In PowerShell, run `Get-FileHash '.\Downbound.Setup.exe' -Algorithm SHA256` and compare the result with the published checksum. Do not run the file if it does not match.
3. Launch the installer. Choose the installation folder and shortcuts. Optionally select **Install media downloading support (yt-dlp)**; Downbound downloads the app-approved binary after installation and verifies its SHA-256 before enabling it.
4. Open Downbound from the Start Menu or desktop shortcut.
5. Choose the download folder and review the settings before starting transfers.

The user-facing Setup EXE is the dark WPF shell with the supplied animated Downbound mark. It verifies and launches the original NSIS engine embedded inside it. NSIS remains responsible for installing application files, shortcuts, registration and the matching uninstaller shell.

The published Windows packages are unsigned. Windows SmartScreen may warn before launch. Verify the checksum and release source before proceeding.

## Portable edition

Download `Downbound.Portable.exe` and compare its SHA-256 hash against `SHA256SUMS.txt` from the same release. Run it directly without the installer. The portable launcher uses an isolated extraction directory; ordinary Windows user settings and browser integration are not guaranteed to be portable across computers. The installed edition is recommended for system integration.

## Browser integration

Open **Browser integration** in Downbound, select the browser, and choose **Set up**. The installer normally prepares the direct connection already; running setup again is a safe repair step.

For Chromium-family browsers, approve the prepared extension through the browser's extensions page and choose **Load unpacked**. Downbound prioritizes connected and detected browsers. If automatic navigation cannot be confirmed, follow the displayed extension-manager address. After refreshing the prepared extension files, reload the unpacked extension. Firefox uses the Firefox Add-ons listing for a regular install; a temporary development add-on must be loaded again after Firefox restarts.

Follow [Browser integration and native messaging](NATIVE_MESSAGING.md) for the exact browser steps, permissions, connection model and troubleshooting. Downbound does not force-install extensions, edit browser profiles or change enterprise policies.

## Upgrade, repair and uninstall

- Use the same Setup EXE installation channel and choose the existing install directory when upgrading. The installer blocks recognized newer installed versions from being overwritten by older packages.
- Settings and download history are stored in the current Windows user's Downbound profile. They are preserved across normal upgrades and uninstalls unless you select **Also remove application data**.
- The optional yt-dlp tool is managed by Downbound and removed on uninstall, even when you keep settings and history. It does not need separate configuration or management.
- Downloaded files are stored in the destination you selected; uninstall does not delete them.
- The installer refreshes browser-specific extension files and native fallback registration. If a browser does not reconnect after an upgrade or install-path change, open Downbound once, run **Browser integration → Set up**, reload the unpacked extension and reconnect.
- Remove the extension itself through each browser's own extensions UI. Downbound does not manipulate personal browser profiles during uninstall.
- Close browsers before uninstalling so native-host executables are not held open.
- Same-version reinstall and uninstall checks are automated in Windows CI. A pristine consumer Windows VM, cross-version migration from older releases, and manual acceptance in every branded browser remain separate checks; a successful build alone does not certify them.

## Development prerequisites

For a Windows source build, use:

- Windows 10/11 x64
- Node.js 22.22 or newer and npm
- Visual Studio C++ Build Tools and Windows SDK
- Python for node-gyp when a native dependency needs source compilation
- .NET 10 SDK for the WPF setup shell
- Network access to the pinned upstream tool releases

The packaged application includes its own Electron/Node runtime and FFmpeg/FFprobe. yt-dlp is optional and installs into Downbound's managed profile only after you select it in Setup or in **Settings → Media / Tools**. End users do not need a separate Node.js or Python installation.

## Run the source tests

From the repository root:

```powershell
npm ci --ignore-scripts
npm run prepare:tools
npm run download-ytdlp
npx playwright install chromium
node node_modules/electron/install.js
node scripts/verify-test-prerequisites.js
npm run build-extension
npm test
npm audit --audit-level=high
npm run audit:locales -- --strict
```

For the renderer and setup UI:

```powershell
npm run build:renderer
npm run build:setup-ui
```

`npm test` is the complete Node test suite. The Windows Actions workflow runs it on release pull requests and by manual dispatch, alongside the install/reinstall/uninstall harness, portable checks and secret scan. A test definition is not evidence of a pass: inspect the exact Actions run and its retained logs/reports.

## Build a local candidate

```powershell
npm run build:win:candidate
```

This produces a local candidate under `installer/artifacts/`. It is for development review, not an official release. The canonical branded installer build uses the Windows Actions workflow, which wraps the NSIS engine, captures the installer/uninstaller UI, exercises the installed application and retains evidence.

## Release process

The Windows verification workflow builds and tests candidate installers, assembles checksums and retains test artifacts. It does not publish GitHub Releases. Public release publication is a separate maintainer decision after review of the exact installer, update metadata and test evidence. See the [latest Windows workflow](https://github.com/777world/Downbound/actions/workflows/release.yml) for current results.

The verified Windows packages are the branded Setup EXE and portable EXE. MSI is not currently distributed.

## Installer branding (permanent)

Official installers and uninstallers always use the black branded WPF shell. Build releases with `npm run build:win:candidate`; never publish the unwrapped white NSIS engine from `dist`. See [AGENTS.md](../AGENTS.md).
