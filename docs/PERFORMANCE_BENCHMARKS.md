# Performance measurements

Historical, controlled measurements of identified Windows candidate builds. These are not a benchmark of the current commit or a promise of internet throughput. Downbound used warm desktop submissions and Mister Download Manager (MDM) 0.5.2 used its standalone CLI, both with eight connections. The Windows VM reported a Ryzen 5 5600X, 12 logical CPUs and approximately 8 GiB of RAM. All 102 recorded transfers passed the original integrity checks. Results include wins and losses; no universal speed ranking is implied.

The [run data](benchmarks/results.json) retains every transfer row from the four measured matrices, including package hashes and timing scope. See the [benchmark harness](../scripts/benchmark-mdm.js) for reproduction options.

## Public-media candidate

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. Checksum verification after completed-file timer. Local HTTP controlled workloads, not internet speeds.

![Median completion comparison](benchmarks/mdm-current-rematch.svg)

| Workload | Size | Downbound (s) | MDM (s) | Faster |
|---|---:|---:|---:|---|
| Loopback | 64 MiB | 1.140 | 1.127 | MDM |
| Bandwidth limited | 64 MiB | 2.355 | 3.124 | Downbound |
| Latency + bandwidth | 64 MiB | 2.267 | 2.116 | MDM |

Timing: completed-file timer; external durability not separately timed.

## Global-checkpoint candidate

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. 64 and 256 MiB. Raw completion and identical external file sync measured separately; checksum verified after both timers. Local HTTP controlled workloads, not internet speeds.

![Median completion comparison](benchmarks/phase1-mdm-final.svg)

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

![Median completion comparison](benchmarks/phase1-mdm-equal-bandwidth.svg)

| Workload | Size | Downbound (s) | MDM (s) | Faster |
|---|---:|---:|---:|---|
| Bandwidth (equal cap) | 64 MiB | 1.669 | 1.637 | MDM |
| Latency (equal cap) | 64 MiB | 3.025 | 2.612 | MDM |

Timing: identical external file sync after completion.

## VPN-speed candidate

Same isolated Windows VM, official MDM v0.5.2 and exact latest Downbound package. Downbound warm desktop submissions; MDM standalone CLI (not UI). Both configured 8 connections. 64 and 256 MiB. Raw completion and identical external file sync measured separately; checksum verified after both timers. Local HTTP controlled workloads, not internet speeds.

![Median completion comparison](benchmarks/mdm-vpn-speed-rematch-2026-11-30.svg)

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
