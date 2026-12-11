# Verification

Evidence is separated by scope. Local tests are not installer acceptance or hosted CI certification.

## 1.0.6 candidate — local Windows verification

The complete local `npm test` suite passed 1,074 tests with zero failures on December 7, 2026, using Node 24.20.0. This includes the MEGA long-stream timeout, interrupted-range recovery, retry exhaustion, source-error propagation, filesystem publication fallback and bandwidth-limit cases. The run used the pinned Windows FFmpeg and Playwright dependencies. It does not certify the installer, hosted CI, every browser or live media provider.

These local results are historical candidate evidence. The official v1.0.6 release has separate hosted verification and asset checksums below.

| Check | Recorded evidence |
| --- | --- |
| Local regression | 1,074 passed, 0 failed; December 7, 2026 Windows development run |
| Locale audit | 1,199/1,199 keys in each of seven languages; no missing, empty or mismatched placeholders |
| Historical browser image batch | 52/52 source SHA-256 matches across two batches; [report](benchmarks/browser-image-gallery.json) |
| Historical social transfers | Four completed public-video transfers; [report](benchmarks/social-media-acceptance.json) |
| Current MDM head-to-head | 100/100 outputs passed size and SHA-256 verification across two five-workload matrices; [methodology and raw reports](PERFORMANCE_BENCHMARKS.md) |

Local regression and locale counts are recorded development results, not hosted verification of the current commit. Historical records identify their own test conditions and candidates.

## Reproduce

On a prepared Windows development machine:

    npm test
    npm run audit:locales -- --strict

See [installation and development](INSTALL_WINDOWS.md) for prerequisites.

## Current published release: 1.0.10

[Official release](https://github.com/777world/Downbound/releases/tag/v1.0.10) | [Windows CI](https://github.com/777world/Downbound/actions/runs/48653867061) | [Source checks](https://github.com/777world/Downbound/actions/runs/48653866777)

The tested source commit is 0fae286dc8f9aa2f3c4d22a0cfb3439ee5714956. The published tag points to merged commit c946fb83c85f282bfafa7c5a745562e7486ca810; both have identical source tree 53510c440c7cd10ebb93e1edafde7ae48185cd30.

- 833 desktop source tests and 177 browser-handoff source tests passed, with zero failures or skips in those groups. The complete npm test suite and dependency audit also passed CI.
- Installer lifecycle, reinstall, updater-style repair and portable launcher verification passed.
- All 11 published assets were independently downloaded and SHA-256 verified, including the update metadata and exact corresponding-source archive.
- [Two-hour V7 candidate endurance report](benchmarks/v7-endurance.md) and [488 cycle measurements](benchmarks/v7-endurance-cycles.csv) identify the measured workload, resource behavior and limitations. Candidate evidence is not a second endurance run on the published 1.0.10 binaries.
- The executables remain unsigned. Real-browser and live public update service coverage are separate from CI.

## Historical published release: 1.0.9

The [official v1.0.9 release](https://github.com/777world/Downbound/releases/tag/v1.0.9) is built from tested commit `a2c5d3631a9f6a766537d482016eca3d2c07cbcc`. The [complete Windows verification](https://github.com/777world/Downbound/actions/runs/48217731002) passed 1,097 automated tests with zero failures or skips, plus fresh installation, reinstallation, updater-style repair, actual uninstall, profile retention and portable launcher checks. All 397 installed application files matched their expected hashes in each installation/repair comparison.

The [exact v1.0.8 to v1.0.9 upgrade test](https://github.com/777world/Downbound/actions/runs/48242065273) verified both public/candidate installer hashes, installed the previous release, upgraded in place, retained history and settings and uninstalled the new version. This exercised updater-style arguments, not the entire live public update service.

The setup is 158,814,720 bytes and the portable edition is 122,421,672 bytes. All eight published assets were independently downloaded and SHA-256 verified. [Checksums](https://github.com/777world/Downbound/releases/latest/download/SHA256SUMS.txt), the exact FFmpeg corresponding-source archive and build manifest accompanied that release. Its old executables and update feed have been retired; the exact corresponding source and historical records remain at their original URLs. The EXEs were unsigned.

## Historical release evidence

- v1.0.8: [source tag](https://github.com/777world/Downbound/tree/v1.0.8); superseded by the size-optimized v1.0.9 release.
- v1.0.7: [source tag](https://github.com/777world/Downbound/tree/v1.0.7), [Windows verification](https://github.com/777world/Downbound/actions/runs/47916564324). 1,085 tests passed; actual AV1 decoding and AAC merge passed. Owner-confirmed Facebook download using the identical installer candidate.
- v1.0.6: [source tag](https://github.com/777world/Downbound/tree/v1.0.6), [Windows verification](https://github.com/777world/Downbound/actions/runs/47877155287). Historical installer lifecycle and dependency verification passed.

Older release binaries are no longer listed publicly. Historical source and workflow records remain available where retained. These results do not certify every live provider, browser combination or future release.

## Inaugural release verification

The [December 2, 2026 Windows verification run](https://github.com/777world/Downbound/actions/runs/46791786562) and [source checks](https://github.com/777world/Downbound/actions/runs/46791786434) passed. They cover the exact source tree merged at `a81f7aa6`, the installer lifecycle, portable startup and tray wake, dependency audit, secret scan and release assembly. The published release checksums identify the verified binaries. These checks do not certify all real-world browser or provider combinations.

## Hosted verification

The [Source checks workflow](https://github.com/777world/Downbound/actions/workflows/ci.yml) runs focused source tests, network guard compilation and the locale audit on main and pull requests, without dependency caches or uploaded artifacts. The [Windows verification workflow](https://github.com/777world/Downbound/actions/workflows/release.yml) runs on release pull requests and by manual dispatch, with artifact retention. It checks dependencies, packaging, installer lifecycle and the portable launcher. Verification itself does not publish releases. One-time publication workflows are preserved in release history rather than kept active on main. Consult actual run results for status.

Signing remains separate; published Windows binaries are unsigned. Release publication requires approval and verification of the exact uploaded bytes.

## Release licensing gate

For GPLv3-covered binaries, provide the exact corresponding source and build/install scripts under the applicable terms when distributing the release. Retain third-party license texts and meet the separate source obligations of bundled tools, including the exact FFmpeg build. Complete a distribution-license review before publishing an official installer. See [LICENSE](../LICENSE) and [NOTICE](../NOTICE).
