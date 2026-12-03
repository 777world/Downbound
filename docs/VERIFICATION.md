# Verification

Evidence is separated by scope. Local tests are not installer acceptance or hosted CI certification.

| Check | Recorded evidence |
| --- | --- |
| Local regression | 759 passed, 0 failed, 0 skipped; November 30, 2026 development run |
| Locale audit | 1,142/1,142 keys in each of seven languages; no missing, empty or mismatched placeholders |
| Historical browser image batch | 52/52 source SHA-256 matches across two batches; [report](benchmarks/browser-image-gallery.json) |
| Historical social transfers | Four completed public-video transfers; [report](benchmarks/social-media-acceptance.json) |
| Historical controlled HTTP comparisons | 102 recorded transfer rows; [methodology](PERFORMANCE_BENCHMARKS.md) |

Local regression and locale counts are recorded development results, not hosted verification of the current commit. Historical records identify their own test conditions and candidates.

## Reproduce

On a prepared Windows development machine:

    npm test
    npm run audit:locales -- --strict

See [installation and development](INSTALL_WINDOWS.md) for prerequisites.

## Current published release: 1.0.2

The [Windows verification run](https://github.com/777world/Downbound/actions/runs/46959123333) passed 899 automated tests with zero failures or skips, plus dependency and secret checks, installer lifecycle, portable runtime and executable branding checks. The [source checks](https://github.com/777world/Downbound/actions/runs/46959123227) also passed.

The [publication run](https://github.com/777world/Downbound/actions/runs/46964740510) verified the retained artifact and uploaded asset digests before publishing. The [official release](https://github.com/777world/Downbound/releases/tag/v1.0.2) includes checksums and measured results. These checks do not certify every live provider, real browser combination or cross-version upgrade.

## Inaugural release verification

The [December 2, 2026 Windows verification run](https://github.com/777world/Downbound/actions/runs/46791786562) and [source checks](https://github.com/777world/Downbound/actions/runs/46791786434) passed. They cover the exact source tree merged at `a81f7aa6`, the installer lifecycle, portable startup and tray wake, dependency audit, secret scan and release assembly. The published release checksums identify the verified binaries. These checks do not certify all real-world browser or provider combinations.

## Media maintenance release verification

Downbound v1.0.1 was published on December 2, 2026 from source commit `c4da557`. The [Windows verification run](https://github.com/777world/Downbound/actions/runs/46802430499) and [source checks](https://github.com/777world/Downbound/actions/runs/46802430434) passed. The [release](https://github.com/777world/Downbound/releases/tag/v1.0.1) records 898 regression tests, installer lifecycle and portable runtime checks, plus separate maintainer verification of a signed yt-dlp upgrade and restart. Published asset SHA-256 digests match the approved artifact manifest. This is not Authenticode signing or live-provider certification.

## Hosted verification

The [Source checks workflow](https://github.com/777world/Downbound/actions/workflows/ci.yml) runs focused source tests, network guard compilation and the locale audit on main and pull requests, without dependency caches or uploaded artifacts. The [Windows verification workflow](https://github.com/777world/Downbound/actions/workflows/release.yml) runs on release pull requests and by manual dispatch, with artifact retention. It checks dependencies, packaging, installer lifecycle and the portable launcher. Verification itself does not publish releases. One-time publication workflows are preserved in release history rather than kept active on main. Consult actual run results for status.

Signing remains separate; published Windows binaries are unsigned. Release publication requires approval and verification of the exact uploaded bytes.

## Release licensing gate

For GPLv3-covered binaries, provide the exact corresponding source and build/install scripts under the applicable terms when distributing the release. Retain third-party license texts and meet the separate source obligations of bundled tools, including the exact FFmpeg build. Complete a distribution-license review before publishing an official installer. See [LICENSE](../LICENSE) and [NOTICE](../NOTICE).
