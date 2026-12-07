# Downbound vs. Mister Download Manager: 7 December 2026

These are controlled command-line measurements on one Windows 11 machine. They do not establish a general product ranking. The runs use a local HTTP server, not public internet hosts, social platforms, the graphical applications, or packaged installers.

## Results

Each matrix contains five workload conditions and five alternating repetitions per application: 25 transfers per application and 50 per matrix. Every completed output matched the deterministic payload's byte count and SHA-256 digest.

Lower median time is faster. Medians are measured from the first observed HTTP request until the CLI process exits. CLI spawn-to-exit time and server concurrency observations are also recorded in each raw report.

| Workload                                             | Downbound / MDM, same requested cap | Lower median | Downbound / MDM, MDM cap 4 | Lower median |
| ---------------------------------------------------- | ----------------------------------: | ------------ | -------------------------: | ------------ |
| 16 MiB, one connection                               |                    415.5 / 575.6 ms | Downbound    |           422.6 / 569.0 ms | Downbound    |
| 64 MiB, one stream                                   |                1,601.3 / 1,558.9 ms | MDM          |       1,758.0 / 1,560.5 ms | MDM          |
| 64 MiB, loopback                                     |                2,509.3 / 1,577.9 ms | MDM          |       1,934.2 / 1,209.9 ms | MDM          |
| 64 MiB, 12 MiB/s per connection                      |                2,375.5 / 2,264.1 ms | MDM          |       2,181.0 / 2,681.2 ms | Downbound    |
| 64 MiB, 60 ms body delay and 12 MiB/s per connection |                2,155.4 / 2,319.2 ms | Downbound    |       2,523.6 / 3,555.6 ms | Downbound    |

With the same requested connection setting, Downbound has the lower median in two of five workloads; MDM has the lower median in three. In the lower-MDM-cap sensitivity run, Downbound is lower in three of five and MDM in two. That sensitivity run is not an equal-active-connections comparison: the raw server observations show Downbound peaking at 8–11 active responses and MDM at 4–8, depending on profile. The same-requested-cap run also records MDM above eight active responses in some profiles. Inspect the raw rows before drawing conclusions from connection counts.

## Test conditions

- Host: AMD Ryzen 5 5600X, 12 logical CPUs, 15.9 GiB RAM, Windows 11 build 10.0.26300, Node.js 24.20.0.
- Downbound: version 1.0.6 command-line interface from source commits recorded in the raw files.
- MDM: official 0.5.2 standalone CLI. The archive and executable SHA-256 digests are in both raw reports.
- Each transfer ran in a fresh process with a separate temporary profile and output directory. Workload order alternated between applications.
- All payloads came from an isolated `127.0.0.1` HTTP server and used identical deterministic bytes.
- Workloads include single-connection transfers, eight-request-setting loopback transfers, a per-connection bandwidth limit, and a 60 ms response-body delay plus that bandwidth limit.
- The independent output size and SHA-256 checks run after the timed interval. Process spawn-to-exit is recorded as a secondary metric.

## Scope and limits

These results compare the headless CLIs on one host and one local HTTP fixture. They do not measure the renderer, installer, browser extensions, MEGA, torrents, social-video providers, public network throughput, CPU/RAM behavior at scale, or reliability across every website. Provider availability and authentication are not tested. Do not interpret a single workload as a universal speed guarantee.

## Raw reports and reproduction

- [Same requested connection settings: raw per-run JSON](benchmarks/mdm-v0.5.2-2026-12-07-same-cli-cap.json)
- [MDM requested cap 4 sensitivity: raw per-run JSON](benchmarks/mdm-v0.5.2-2026-12-07-mdm-cap-4.json)

The runner alternates five repetitions by default, verifies output size and SHA-256, stores request counts/socket observations, and refuses to overwrite its output file. It requires a clean checkout. Obtain the official MDM 0.5.2 CLI, verify it against the archive digest in the report, and choose a new output path for each run:

```powershell
node scripts/benchmark-mdm.js --mdm-cli PATH_TO_MDM_CLI --runs 5 --output docs/benchmarks/reproduction-same-cap.json
node scripts/benchmark-mdm.js --mdm-cli PATH_TO_MDM_CLI --mdm-connections 4 --runs 5 --output docs/benchmarks/reproduction-mdm-cap-4.json
```
