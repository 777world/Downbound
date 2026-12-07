# Verification

Evidence is separated by scope. Local tests are not installer acceptance or hosted CI certification.

## 1.0.6 candidate — local Windows verification

The complete local `npm test` suite passed 1,074 tests with zero failures on December 7, 2026, using Node 24.20.0. This includes the MEGA long-stream timeout, interrupted-range recovery, retry exhaustion, source-error propagation, filesystem publication fallback and bandwidth-limit cases. The run used the pinned Windows FFmpeg and Playwright dependencies. It does not certify the installer, hosted CI, every browser or live media provider.

The candidate has not been published. Check the linked GitHub Actions runs and exact release asset checksums before describing it as an official release.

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

## Current published release: 1.0.5

The [official release](https://github.com/777world/Downbound/releases/tag/v1.0.5) is the current published build. Its verification evidence remains attached to its release and workflow history; the local v1.0.6 results above are not a substitute for hosted checks.

The [publication run](https://github.com/777world/Downbound/actions/runs/46964740510) verified the retained artifact and uploaded asset digests before publishing. The [official release](https://github.com/777world/Downbound/releases/tag/v1.0.2) includes checksums and measured results. These checks do not certify every live provider, real browser combination or cross-version upgrade.

## Inaugural release verification

The [December 2, 2026 Windows verification run](https://github.com/777world/Downbound/actions/runs/46791786562) and [source checks](https://github.com/777world/Downbound/actions/runs/46791786434) passed. They cover the exact source tree merged at `a81f7aa6`, the installer lifecycle, portable startup and tray wake, dependency audit, secret scan and release assembly. The published release checksums identify the verified binaries. These checks do not certify all real-world browser or provider combinations.

## Hosted verification

The [Source checks workflow](https://github.com/777world/Downbound/actions/workflows/ci.yml) runs focused source tests, network guard compilation and the locale audit on main and pull requests, without dependency caches or uploaded artifacts. The [Windows verification workflow](https://github.com/777world/Downbound/actions/workflows/release.yml) runs on release pull requests and by manual dispatch, with artifact retention. It checks dependencies, packaging, installer lifecycle and the portable launcher. Verification itself does not publish releases. One-time publication workflows are preserved in release history rather than kept active on main. Consult actual run results for status.

Signing remains separate; published Windows binaries are unsigned. Release publication requires approval and verification of the exact uploaded bytes.

## Release licensing gate

For GPLv3-covered binaries, provide the exact corresponding source and build/install scripts under the applicable terms when distributing the release. Retain third-party license texts and meet the separate source obligations of bundled tools, including the exact FFmpeg build. Complete a distribution-license review before publishing an official installer. See [LICENSE](../LICENSE) and [NOTICE](../NOTICE).
