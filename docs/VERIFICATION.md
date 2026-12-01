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

The [Windows verification workflow](https://github.com/777world/Downbound/actions/workflows/release.yml) runs on pull requests and manual dispatch. It checks source, dependencies, packaging and installer lifecycle; it does not publish releases automatically. Consult actual run results for status.

Final installer acceptance, signing, checksum approval and the first official release are separate.
