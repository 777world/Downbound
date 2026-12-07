"use strict";

// Internal evidence only. This measures this machine against a local fixture;
// it is not a published benchmark and must not be quoted as a speed claim.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ChunkDownloader } = require("../src/main/engine/ChunkDownloader");
const { startFaultServer } = require("../tests/helpers/fault-server");

const MIB = 1024 * 1024;
const MATRIX = [
  {
    label: "1 connection, no latency, 16 MiB",
    connections: 1,
    size: 16 * MIB,
  },
  {
    label: "4 connections, 30 ms latency, 32 MiB",
    connections: 4,
    size: 32 * MIB,
    latencyMs: 30,
  },
  {
    label: "8 connections, 4 MiB/s each, 32 MiB",
    connections: 8,
    size: 32 * MIB,
    perConnectionBytesPerSecond: 4 * MIB,
  },
];

function quantile(sorted, fraction) {
  if (sorted.length === 0) return NaN;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

async function measure(scenario) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-bench-"));
  const fixture = await startFaultServer(null, {
    size: scenario.size,
    latencyMs: scenario.latencyMs || 0,
    perConnectionBytesPerSecond: scenario.perConnectionBytesPerSecond || 0,
  });
  try {
    const engine = new ChunkDownloader({
      url: `${fixture.url}/file.bin`,
      savePath: folder,
      tempPath: path.join(folder, ".work"),
      connections: scenario.connections,
      timeout: 30000,
    });
    const startedAt = performance.now();
    await engine.start();
    const seconds = (performance.now() - startedAt) / 1000;
    return scenario.size / MIB / seconds;
  } finally {
    await fixture.close();
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const runsFlag = process.argv.indexOf("--runs");
  const runs =
    runsFlag > 0 ? Math.max(1, Number(process.argv[runsFlag + 1]) || 3) : 3;
  console.log(
    `Node ${process.versions.node} on ${os.platform()} ${os.arch()}, ${os.cpus().length} cores`,
  );
  console.log(
    `${os.cpus()[0]?.model || "unknown CPU"}, ${runs} runs per scenario`,
  );
  console.log("\nInternal evidence only; not a published speed measurement.\n");
  const rows = [];
  for (const scenario of MATRIX) {
    const samples = [];
    for (let run = 0; run < runs; run++) samples.push(await measure(scenario));
    samples.sort((left, right) => left - right);
    rows.push({
      scenario: scenario.label,
      median: quantile(samples, 0.5),
      iqr: [quantile(samples, 0.25), quantile(samples, 0.75)],
    });
  }
  for (const row of rows) {
    console.log(
      `${row.scenario.padEnd(38)} median ${row.median.toFixed(1)} MiB/s  IQR ${row.iqr[0].toFixed(1)}–${row.iqr[1].toFixed(1)}`,
    );
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
