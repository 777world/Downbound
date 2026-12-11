# Downbound V7: two-hour endurance qualification

**Result: PASS for the measured workload.** Conducted December 10, 2026 (UTC) on an isolated Windows desktop profile, using V7 candidate version 1.0.9 before the metadata-only 1.0.10 release preparation. Release binaries were separately built and validated by [Windows verification](https://github.com/777world/Downbound/actions/runs/48653867061).

## Test method

- Local loopback HTTP fixtures; 12 concurrent 16 MiB file downloads, 8 configured connections per job, four origins.
- Each completed file independently verified by SHA-256; fixture files cleared between cycles. No public internet throughput benchmark.
- Resource sampling during transfers and after idle worker retirement; renderer metrics sampled after forced garbage collection. Visibility observed, not forced throughout.
- Reproduction: [runner](https://github.com/777world/Downbound/blob/db92d698e5b463d30726644fd20024aec5d2478c/scripts/release-validation/run.cjs) and [configuration](https://github.com/777world/Downbound/blob/db92d698e5b463d30726644fd20024aec5d2478c/scripts/release-validation/two-hour-soak-config.json).
- Candidate installer SHA-256: a2ce7fddd67fdab54caf7dde04ce842f8d4886239cd30dbf574bd6d554f7ba9b (not the release installer hash).

## Measured results

| Metric | Result |
|---|---:|
| Actual elapsed time | 7200.027714 s |
| Completed cycles | 488 |
| SHA-256 verified files | 5,856 |
| Verified data | 98,247,376,896 bytes (91.50 GiB) |
| Recorded renderer exceptions | 0 |
| Maximum retained idle transfer workers | 0 |
| Idle visibility checkpoints | 485 hidden / 3 visible |

| Idle resource | First cycle | Last cycle |
|---|---:|---:|
| Private committed memory (MiB) | 400.19 | 395.42 |
| Working set (MiB) | 432.44 | 366.27 |
| Post-GC JS heap (MiB) | 2.354 | 3.882 |
| DOM nodes | 741 | 650 |
| Event listeners | 213 | 201 |

The heap was elevated relative to the first cycle but held at 3.882011 MiB for the final 88 cycles; DOM nodes and listeners plateaued at 650 and 201. This is evidence against unbounded retention in this workload, not proof of leak-free operation in all scenarios. The process exited and its temporary profile/files were removed.

## Reproducibility and limitations

[Cycle measurements](v7-endurance-cycles.csv) contain all 488 cycle samples, excluding machine paths and private runtime details. CPU values are sampled whole-machine percentages, not application-only CPU. Transfer rate excludes idle time. This local HTTP test does not certify every media provider, torrent, browser, hardware configuration or live update service. Final 1.0.10 packages are independently covered by [CI measured results](https://github.com/777world/Downbound/releases/download/v1.0.10/MEASURED_RESULTS.md). Windows executables are unsigned under the existing release policy.

Verification: [PR #55](https://github.com/777world/Downbound/pull/55) | [Source checks](https://github.com/777world/Downbound/actions/runs/48653866777) | [Windows verification](https://github.com/777world/Downbound/actions/runs/48653867061).
