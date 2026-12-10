# Release validation (Windows)
The runner uses the packaged application, not a mock download engine. Configuration is validated at entry in config.json. The local HTTP fixture exposes only deterministic ranged payloads on ephemeral loopback ports. The controller drives existing authorized preload IPC through the isolated renderer CDP interface, samples the owned process tree, independently streams SHA-256 verification, clears only the test history, and removes the temporary profile and payloads. The first wave measures heavy load; subsequent waves test repeated worker startup/retirement and memory retention. A short soak is not proof of the absence of leaks; use a larger minimumDurationMs for multi-hour qualification. Run only on an isolated test profile. No installer installation, production profile mutations, public network transfers, or repository publication are performed.

    node scripts/release-validation/run.cjs <candidate-exe> <report-json>

The checked-in application already uses JavaScript/Electron with a lockfile and .NET/C++ Windows packaging. This validation does not introduce a production dependency or Docker deployment; Windows desktop packaging and GUI tests require a Windows host.

Use the optional config argument scripts/release-validation/soak-config.json for the five-minute controlled-GC soak. Natural and post-GC heap/DOM counts are recorded separately. Forced collection is diagnostic only, not a production behavior or RAM optimization.

For aggregate renderer heap composition, use heap-diagnostics-config.json as the optional config. Heap snapshots are held only in the isolated test controller, summarized by node type, and not written to disk. The report contains shallow object sizes, not retained-size/dominator analysis.

For a true two-hour qualification, use two-hour-soak-config.json. This configuration runs the existing isolated download waves for at least two hours. Do not claim a pass unless the report has completed=true and the elapsed duration meets the configured minimum. The controller retains only the recent process samples after each completed wave, and the report is replaced atomically.

Use native-minimized-config.json for a minimum two-minute real-window-minimized screening. This uses the existing window minimize action and requires hidden visibility at every workload checkpoint, no retained idle workers, no rendered download rows and independent payload verification. It is distinct from visibility-gate-config.json, which overrides document.visibilityState to isolate renderer behavior and verifies foreground list restoration.
