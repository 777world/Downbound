# Performance measurements

## December 1, 2026 — source-engine retests

The new matrices contain **50 head-to-head transfer runs**, all passing SHA-256 verification. Another 19 earlier-source baseline runs are retained in the [December 1 evidence](benchmarks/dec01-source-evidence.json). These source-engine results are distinct from the 102 historical packaged-candidate runs below; they are not a benchmark of the final installer.

![December 1 benchmark comparison: Downbound has the lower median in six of seven workloads](benchmarks/dec01-median-comparison.svg)

### Fresh-process HTTP

Controlled local HTTP on the Ryzen 5 5600X Windows host. Fresh processes, external file sync and SHA-256 verification for both engines. Three runs per engine; 60 ms header delay and 12 MiB/s per connection, 96 MiB/s aggregate in the mixed profile. Actual MDM connection counts sometimes exceeded the configured eight. Earlier Downbound source baseline retained separately. Not a packaged-app or GUI comparison.

| Workload | Size | Downbound (s) | MDM (s) | Runs per engine |
| --- | ---: | ---: | ---: | ---: |
| Loopback | 8 MiB | 0.324 | 0.614 | 3 |
| Latency + bandwidth | 8 MiB | 0.872 | 1.104 | 3 |
| Single stream + latency | 64 MiB | 1.718 | 1.607 | 3 |

### Single-stream checkpoint

Controlled local HTTP. Five fresh-process runs per engine and workload, non-range 64 MiB payloads with and without simulated header latency. Identical external file sync and SHA-256 verification. Earlier Downbound source retained separately. Not a GUI or internet benchmark.

| Workload | Size | Downbound (s) | MDM (s) | Runs per engine |
| --- | ---: | ---: | ---: | ---: |
| Single stream + latency | 64 MiB | 1.254 | 1.614 | 5 |
| Single stream | 64 MiB | 1.190 | 1.611 | 5 |

### Public HTTPS files

Public fixed-version HTTPS files: Python 3.12.10 embeddable Windows ZIP and curl 8.12.1 source archive. Three alternating fresh-process runs per engine, eight configured HTTP connections, external file sync, independent SHA-256 against separately fetched reference. Small files only; network and CDN variability may affect results. No general WAN speed ranking.

| Workload | Size | Downbound (s) | MDM (s) | Runs per engine |
| --- | ---: | ---: | ---: | ---: |
| Python 3.12.10 ZIP | 10.62 MiB | 0.850 | 1.161 | 3 |
| curl 8.12.1 archive | 2.64 MiB | 0.638 | 1.129 | 3 |

### Additional controlled measurements

- Repeated server throttling: 36 × 1 MiB bodies per run, three repeats per policy and capacity. Median 4.511 s → 3.014 s on the persistently constrained server; additional 429 responses across repeats fell from 9 to 3. On the recovered server, 1.443 s → 1.430 s (within variability). This is a local adaptive concurrency experiment, not a universal speed claim.
- Renderer: 10,000 synthetic rows, five visited views and 24 refreshes in instrumented Chrome/Vite development mode. Median script duration 426.016 ms → 340.792 ms; hidden render invocations 376 → 0. Wall time effectively unchanged; no whole-app RAM improvement established.
- Installer extraction: matched local NSIS extraction + staged copy test, two repeats per variant, median 17.532 s → 14.807 s with level-5 compression; all recorded file hashes matched. Not a complete installation benchmark.
- Torrent: six local jobs transferred 48 MiB with verified hashes in a 4.702 s transfer window. A separate private TCP fixture completed in Downbound; MDM found no peers and timed out. No comparable torrent throughput conclusion.

These figures describe the recorded experiments, not guaranteed performance, GUI-to-GUI results, or a universal resource advantage. No current signed installer or complete fresh-install lifecycle has been certified.

## Historical packaged-candidate comparisons

Historical, controlled measurements of identified Windows candidate builds. These are not a benchmark of the current commit or a promise of internet throughput. Downbound used warm desktop submissions and Mister Download Manager (MDM) 0.5.2 used its standalone CLI, both with eight connections. The Windows VM reported a Ryzen 5 5600X, 12 logical CPUs and approximately 8 GiB of RAM. All 102 recorded transfers passed the original integrity checks. Results include wins and losses; no universal speed ranking is implied.

The [run data](benchmarks/results.json) retains every transfer row from the four measured matrices, including package hashes and timing scope. See the [benchmark harness](../scripts/benchmark-mdm.js) for reproduction options.

![Selected benchmark wins](benchmarks/selected-wins.svg)

## Public-media candidate

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. Checksum verification after completed-file timer. Local HTTP controlled workloads, not internet speeds.

| Workload | Size | Downbound (s) | MDM (s) | Faster |
|---|---:|---:|---:|---|
| Loopback | 64 MiB | 1.140 | 1.127 | MDM |
| Bandwidth limited | 64 MiB | 2.355 | 3.124 | Downbound |
| Latency + bandwidth | 64 MiB | 2.267 | 2.116 | MDM |

Timing: completed-file timer; external durability not separately timed.

## Global-checkpoint candidate

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. 64 and 256 MiB. Raw completion and identical external file sync measured separately; checksum verified after both timers. Local HTTP controlled workloads, not internet speeds.

| Workload | Size | Downbound (s) | MDM (s) | Faster |
|---|---:|---:|---:|---|
| Loopback | 64 MiB | 1.683 | 1.635 | MDM |
| Bandwidth limited | 64 MiB | 2.033 | 1.634 | MDM |
| Latency + bandwidth | 64 MiB | 3.240 | 2.120 | MDM |
| Loopback | 256 MiB | 6.871 | 5.636 | MDM |
| Bandwidth limited | 256 MiB | 5.701 | 7.119 | Downbound |
| Latency + bandwidth | 256 MiB | 7.238 | 5.663 | MDM |

Timing: identical external file sync after completion.

## Equal aggregate bandwidth cap

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. 64 MiB, supplemental aggregate-cap comparison; total server link cap 96 MiB/s for both apps, in addition to per-connection 12 MiB/s. Raw completion and identical external file sync measured separately; checksum verified after both timers. Local HTTP controlled workloads, not internet speeds.

| Workload | Size | Downbound (s) | MDM (s) | Faster |
|---|---:|---:|---:|---|
| Bandwidth (equal cap) | 64 MiB | 1.669 | 1.637 | MDM |
| Latency (equal cap) | 64 MiB | 3.025 | 2.612 | MDM |

Timing: identical external file sync after completion.

## VPN-speed candidate

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. 64 and 256 MiB. Raw completion and identical external file sync measured separately; checksum verified after both timers. Local HTTP controlled workloads, not internet speeds.

| Workload | Size | Downbound (s) | MDM (s) | Faster |
|---|---:|---:|---:|---|
| Loopback | 64 MiB | 1.386 | 1.141 | MDM |
| Bandwidth limited | 64 MiB | 2.288 | 1.620 | MDM |
| Latency + bandwidth | 64 MiB | 1.906 | 2.130 | Downbound |
| Loopback | 256 MiB | 5.862 | 5.629 | MDM |
| Bandwidth limited | 256 MiB | 5.672 | 5.617 | MDM |
| Latency + bandwidth | 256 MiB | 5.330 | 5.120 | MDM |

Timing: identical external file sync after completion.

## Limitations

These local synthetic tests do not establish performance against the MDM graphical application, Ghost Downloader or other tools. Network conditions, storage, protocols and workload change the results. The exact current installer has not been benchmarked against these tools. The supplemental equal-aggregate-cap matrix is included to disclose the effect of server bandwidth assumptions.
