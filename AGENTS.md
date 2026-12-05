# Instructions for developers and coding agents

Read this before changing installer, packaging or release code.

## Permanent rule: black branded installer and uninstaller

Every official Downbound installer and uninstaller, for every version, uses the black branded design:

- black or deep charcoal backgrounds, white typography, restrained silver and gray accents;
- the same Downbound branding on every installer and uninstaller screen.

**The default white NSIS installer or uninstaller interface must never ship.** The raw NSIS build is only an engine; users must always see the WPF shell.

### What enforces it

| Part | File |
| --- | --- |
| Black theme colours | `installer/Downbound.Setup/Themes/Theme.xaml` |
| Installer and uninstaller screens | `installer/Downbound.Setup/Views/ShellWindow.xaml`, `Views/Pages.xaml` |
| Local branded build | `npm run build:win:candidate` (`scripts/windows/build-local-candidate.ps1`) |
| Wrapping the NSIS engine in the shell | `scripts/windows/installer-wrapper.js`, `wrap-installer-candidate.js`, `wrap-installer-release.js` |
| Wrapper verification (CI) | `scripts/windows/verify-installer-wrapper.js`, `.github/workflows/release.yml` |
| Regression tests | `tests/installer-black-theme.test.js`, `tests/installer-wrapper.test.js` |

### Required process

- Build release installers with `npm run build:win:candidate -- -CandidateDirectory installer/artifacts/<name>`. Do not publish `dist\Downbound Setup.exe` from `npm run build:win`: that is the unwrapped white NSIS engine.
- After any installer-related change, capture and inspect every screen: `"Downbound Setup.exe" --capture "<folder>"` covers the installer and uninstaller pages.
- Never weaken the regression tests to make a build pass.

## Other standing rules

- No AI co-author trailers or attribution in commits. Keep authorship accurate; never rewrite published history.
- Never claim universal site support or unmeasured performance.
- MEGA decryption keys must never be stored or shown in history, logs, UI or errors (`src/main/engine/mega-links.js`, `MegaKeyVault.js`).
