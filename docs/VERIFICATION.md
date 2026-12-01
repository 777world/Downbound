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

## Hosted verification

The [Source checks workflow](https://github.com/777world/Downbound/actions/workflows/ci.yml) runs focused source tests, network guard compilation and the locale audit on main and pull requests, without dependency caches or uploaded artifacts. The [Windows verification workflow](https://github.com/777world/Downbound/actions/workflows/release.yml) is manual only, with optional one-day artifact retention. It checks dependencies, packaging and installer lifecycle. Neither publishes releases automatically. Consult actual run results for status.

Final installer acceptance, signing, checksum approval and the first official release are separate.

## Release licensing gate

For GPLv3-covered binaries, provide the exact corresponding source and build/install scripts under the applicable terms when distributing the release. Retain third-party license texts and meet the separate source obligations of bundled tools, including the exact FFmpeg build. Complete a distribution-license review before publishing an official installer. See [LICENSE](../LICENSE) and [NOTICE](../NOTICE).
