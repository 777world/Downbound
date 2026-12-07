#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { Worker } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");

const ROOT = path.resolve(__dirname, "..");
const MIB = 1024 ** 2;
const DEFAULT_RUNS = 5;
const MAX_RUNS = 7;
const CHILD_TIMEOUT_MS = 120_000;
const WORKER_TIMEOUT_MS = 10_000;
const MDM_ARCHIVE_SHA256 =
  "703c1676c90e34869dfd8e7fb675e06c9093bb5e23db92232a6a7534a50b9f63";
const PAYLOAD_BLOCK = Buffer.alloc(MIB);
for (let index = 0; index < PAYLOAD_BLOCK.length; index++)
  PAYLOAD_BLOCK[index] = index % 251;

const PROFILES = [
  {
    profile: "small-single",
    display: "16 MiB · single connection",
    bytes: 16 * MIB,
    connections: 1,
    firstByteDelayMs: 0,
    perConnectionMiBps: 0,
  },
  {
    profile: "single-stream",
    display: "64 MiB · single stream",
    bytes: 64 * MIB,
    connections: 1,
    firstByteDelayMs: 0,
    perConnectionMiBps: 0,
  },
  {
    profile: "loopback-parallel",
    display: "64 MiB · 8-connection loopback",
    bytes: 64 * MIB,
    connections: 8,
    firstByteDelayMs: 0,
    perConnectionMiBps: 0,
  },
  {
    profile: "bandwidth-limited",
    display: "64 MiB · 8 connections · 12 MiB/s each",
    bytes: 64 * MIB,
    connections: 8,
    firstByteDelayMs: 0,
    perConnectionMiBps: 12,
  },
  {
    profile: "latency-and-bandwidth",
    display: "64 MiB · 8 connections · 60 ms body delay · 12 MiB/s each",
    bytes: 64 * MIB,
    connections: 8,
    firstByteDelayMs: 60,
    perConnectionMiBps: 12,
  },
];

function parseConfiguration(args) {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      "mdm-cli": { type: "string" },
      "mdm-connections": { type: "string" },
      runs: { type: "string" },
      output: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (parsed.values.help) return { help: true };
  const mdmCli = parsed.values["mdm-cli"];
  if (!mdmCli || !mdmCli.trim())
    throw new Error("Pass the verified MDM executable with --mdm-cli PATH.");
  const rawRuns = parsed.values.runs ?? String(DEFAULT_RUNS);
  if (!/^[1-7]$/u.test(rawRuns))
    throw new Error(`--runs must be an integer from 1 to ${MAX_RUNS}.`);
  const rawMdmConnections = parsed.values["mdm-connections"];
  if (
    rawMdmConnections !== undefined &&
    (!/^[1-9]\d*$/u.test(rawMdmConnections) || Number(rawMdmConnections) > 64)
  )
    throw new Error("--mdm-connections must be an integer from 1 to 64.");
  const output =
    parsed.values.output ?? "docs/benchmarks/mdm-v0.5.2-2026-12-07.json";
  if (!output.trim() || /[\x00-\x1f\x7f]/u.test(output))
    throw new Error("--output must be a valid filesystem path.");
  return {
    help: false,
    mdmCli: path.resolve(mdmCli),
    runs: Number(rawRuns),
    mdmConnections:
      rawMdmConnections === undefined ? null : Number(rawMdmConnections),
    output: path.resolve(ROOT, output),
  };
}

function printHelp() {
  process.stdout.write(
    [
      "Run a controlled local HTTP benchmark against the MDM 0.5.2 CLI.",
      "",
      "Usage:",
      "  node scripts/benchmark-mdm.js --mdm-cli <path> [--mdm-connections 4] [--runs 5] [--output <path>]",
      "",
      "The default matrix is five workloads and five fresh-process repetitions per app.",
      "Each successful transfer is checked against the same SHA-256 digest.",
    ].join("\n") + "\n",
  );
}

function gitText(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function ensureCleanCheckout() {
  const dirty = gitText(["status", "--porcelain"]);
  if (dirty)
    throw new Error(
      "Benchmark requires a clean checkout so its source commit is exact. Commit the candidate source before running it.",
    );
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fsSync.createReadStream(filePath))
    hash.update(chunk);
  return hash.digest("hex");
}

function expectedPayloadHash(bytes) {
  const hash = crypto.createHash("sha256");
  for (let offset = 0; offset < bytes; offset += PAYLOAD_BLOCK.length)
    hash.update(
      PAYLOAD_BLOCK.subarray(0, Math.min(PAYLOAD_BLOCK.length, bytes - offset)),
    );
  return hash.digest("hex");
}

function appendTail(previous, chunk, limit = 16 * 1024) {
  const next = previous + chunk.toString("utf8");
  return next.length > limit ? next.slice(-limit) : next;
}

function runProcess(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: ROOT,
      env: options.env ?? process.env,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdoutTail = "";
    let stderrTail = "";
    let timedOut = false;
    let forceKill;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
      forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
    }, options.timeoutMs ?? CHILD_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdoutTail = appendTail(stdoutTail, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrTail = appendTail(stderrTail, chunk);
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      clearTimeout(forceKill);
      reject(
        new Error(
          `Could not start ${options.label ?? "benchmark process"}: ${error.message}`,
        ),
      );
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      clearTimeout(forceKill);
      resolve({ code, signal, timedOut, stdoutTail, stderrTail });
    });
  });
}

async function verifyMdm(cliPath) {
  const stat = await fs.stat(cliPath).catch(() => null);
  if (!stat?.isFile())
    throw new Error("--mdm-cli must point to an existing file.");
  const version = await runProcess(cliPath, ["--version"], {
    label: "MDM version check",
    timeoutMs: 10_000,
  });
  if (version.code !== 0 || !/mdm-cli\s+0\.5\.2\b/iu.test(version.stdoutTail))
    throw new Error(
      "The selected MDM executable did not identify itself as mdm-cli 0.5.2.",
    );
  return {
    version: "0.5.2",
    cliSha256: await hashFile(cliPath),
    archive: "MisterDownloadManager-0.5.2-x64.zip",
    archiveSha256: MDM_ARCHIVE_SHA256,
  };
}

function waitForWorker(worker, predicate, timeoutMs = WORKER_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      worker.off("message", onMessage);
      worker.off("error", onError);
      worker.off("exit", onExit);
    };
    const onMessage = (message) => {
      if (!predicate(message)) return;
      cleanup();
      resolve(message);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code) => {
      cleanup();
      reject(
        new Error(`Benchmark payload worker exited early with code ${code}.`),
      );
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for the benchmark payload server."));
    }, timeoutMs);
    worker.on("message", onMessage);
    worker.on("error", onError);
    worker.on("exit", onExit);
  });
}

async function startPayloadServer(profile) {
  const worker = new Worker(
    path.join(ROOT, "scripts", "benchmark-payload-server.js"),
    {
      workerData: {
        bytes: profile.bytes,
        firstByteDelayMs: profile.firstByteDelayMs,
        perConnectionMiBps: profile.perConnectionMiBps,
      },
    },
  );
  let workerError;
  let firstRequestAt = null;
  const onWorkerError = (error) => {
    workerError = error;
  };
  const onWorkerMessage = (message) => {
    if (message.type === "first-request" && firstRequestAt === null)
      firstRequestAt = performance.now();
  };
  worker.on("error", onWorkerError);
  worker.on("message", onWorkerMessage);
  try {
    const ready = await waitForWorker(
      worker,
      (message) => message.type === "ready",
    );
    return {
      worker,
      url: `http://127.0.0.1:${ready.port}/benchmark.bin`,
      getWorkerError: () => workerError,
      getFirstRequestAt: () => firstRequestAt,
    };
  } catch (error) {
    await worker.terminate();
    throw error;
  }
}

async function readPayloadStats(worker) {
  const id = crypto.randomUUID();
  const response = waitForWorker(
    worker,
    (message) => message.id === id && message.stats !== undefined,
  );
  worker.postMessage({ type: "stats", id });
  return (await response).stats;
}

async function closePayloadServer(worker) {
  if (worker.threadId === -1) return;
  const exit = new Promise((resolve) => worker.once("exit", resolve));
  worker.postMessage({ type: "close" });
  let timeout;
  const forcedClose = new Promise((resolve) => {
    timeout = setTimeout(() => {
      void worker.terminate().finally(resolve);
    }, 2_000);
    timeout.unref();
  });
  await Promise.race([exit, forcedClose]);
  clearTimeout(timeout);
}

function commandFor(app, url, output, profile, sha256, mdmConnections) {
  const connections =
    app === "MDM" && mdmConnections !== null
      ? Math.min(profile.connections, mdmConnections)
      : profile.connections;
  if (app === "Downbound")
    return {
      executable: process.execPath,
      args: [
        path.join(ROOT, "src", "main", "cli", "main.js"),
        "get",
        url,
        "--output",
        output,
        "--connections",
        String(connections),
        "--sha256",
        sha256,
        "--json",
      ],
    };
  return {
    executable: MDM_CLI,
    args: [
      "get",
      url,
      "--output",
      output,
      "--connections",
      String(connections),
      "--checksum",
      `sha256:${sha256}`,
      "--json",
    ],
  };
}

let MDM_CLI = "";

async function measureTransfer(app, profile, run, tempRoot, mdmConnections) {
  const expectedHash = expectedPayloadHash(profile.bytes);
  const server = await startPayloadServer(profile);
  let runFolder;
  try {
    runFolder = await fs.mkdtemp(
      path.join(tempRoot, `${app.toLowerCase()}-${profile.profile}-${run}-`),
    );
    const output = path.join(runFolder, "benchmark.bin");
    const profileHome = path.join(runFolder, "profile");
    await fs.mkdir(profileHome, { recursive: true });
    const env = {
      ...process.env,
      APPDATA: path.join(profileHome, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(profileHome, "AppData", "Local"),
      USERPROFILE: profileHome,
      HOME: profileHome,
      TEMP: runFolder,
      TMP: runFolder,
    };
    await fs.mkdir(env.APPDATA, { recursive: true });
    await fs.mkdir(env.LOCALAPPDATA, { recursive: true });
    const command = commandFor(
      app,
      server.url,
      output,
      profile,
      expectedHash,
      mdmConnections,
    );
    const started = performance.now();
    const result = await runProcess(command.executable, command.args, {
      env,
      label: `${app} transfer`,
    });
    const processFinishedAt = performance.now();
    const elapsedMs = processFinishedAt - started;
    if (result.timedOut)
      throw new Error(`${app} timed out in ${profile.profile} run ${run}.`);
    if (result.code !== 0)
      throw new Error(
        `${app} failed in ${profile.profile} run ${run} with exit code ${result.code ?? result.signal}. ${result.stderrTail.slice(-1_000)}`,
      );
    const firstRequestAt = server.getFirstRequestAt();
    if (!Number.isFinite(firstRequestAt) || firstRequestAt > processFinishedAt)
      throw new Error(
        `${app} did not make a valid HTTP request in ${profile.profile} run ${run}.`,
      );
    const transferWindowMs = processFinishedAt - firstRequestAt;
    const file = await fs.stat(output).catch(() => null);
    if (!file?.isFile() || file.size !== profile.bytes)
      throw new Error(
        `${app} produced an invalid file in ${profile.profile} run ${run}.`,
      );
    const actualHash = await hashFile(output);
    if (actualHash !== expectedHash)
      throw new Error(
        `${app} SHA-256 mismatch in ${profile.profile} run ${run}.`,
      );
    const serverStats = await readPayloadStats(server.worker);
    if (server.getWorkerError())
      throw new Error(
        `Benchmark payload server failed: ${server.getWorkerError().message}`,
      );
    if (
      !Number.isFinite(serverStats.requestWindowMs) ||
      serverStats.requestWindowMs <= 0
    )
      throw new Error(
        `Benchmark server did not observe a complete response window for ${profile.profile} run ${run}.`,
      );
    return {
      app,
      profile: profile.profile,
      run,
      bytes: profile.bytes,
      outputBytes: file.size,
      passed: true,
      sha256: actualHash,
      elapsedMs,
      transferWindowMs,
      connectionsRequested:
        app === "MDM" && mdmConnections !== null
          ? Math.min(profile.connections, mdmConnections)
          : profile.connections,
      serverRequests: serverStats.requests,
      serverResponseWindowMs: serverStats.requestWindowMs,
      uniqueSockets: serverStats.uniqueSockets,
      maximumConcurrentResponses: serverStats.maxActive,
      firstByteDelayMs: profile.firstByteDelayMs,
      perConnectionMiBps: profile.perConnectionMiBps,
    };
  } finally {
    await closePayloadServer(server.worker);
    if (runFolder) await fs.rm(runFolder, { recursive: true, force: true });
  }
}

function summarize(rows, runs) {
  return PROFILES.map((profile) => {
    const downboundRows = rows.filter(
      (row) => row.profile === profile.profile && row.app === "Downbound",
    );
    const mdmRows = rows.filter(
      (row) => row.profile === profile.profile && row.app === "MDM",
    );
    const downboundMs = median(
      downboundRows.map((row) => row.transferWindowMs),
    );
    const mdmMs = median(mdmRows.map((row) => row.transferWindowMs));
    const downboundProcessMs = median(
      downboundRows.map((row) => row.elapsedMs),
    );
    const mdmProcessMs = median(mdmRows.map((row) => row.elapsedMs));
    const winner =
      downboundMs < mdmMs ? "Downbound" : mdmMs < downboundMs ? "MDM" : "Tie";
    const faster = Math.min(downboundMs, mdmMs);
    const slower = Math.max(downboundMs, mdmMs);
    return {
      profile: profile.profile,
      display: profile.display,
      MiB: profile.bytes / MIB,
      downboundMs,
      mdmMs,
      downboundProcessMs,
      mdmProcessMs,
      runsPerApp: runs,
      winner,
      lowerMedianByPercent:
        slower === 0 ? 0 : ((slower - faster) / slower) * 100,
    };
  });
}

function hostDetails() {
  const cpus = os.cpus();
  return {
    cpu: cpus[0]?.model ?? "Unknown CPU",
    logicalCpus: cpus.length,
    ramGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    os: `${os.type()} ${os.release()}`,
    architecture: os.arch(),
    node: process.versions.node,
  };
}

async function benchmark(config) {
  ensureCleanCheckout();
  const packageInfo = JSON.parse(
    await fs.readFile(path.join(ROOT, "package.json"), "utf8"),
  );
  if (!/^\d+\.\d+\.\d+$/u.test(packageInfo.version))
    throw new Error("package.json does not contain a stable semantic version.");
  const mdm = await verifyMdm(config.mdmCli);
  MDM_CLI = config.mdmCli;
  const sourceCommit = gitText(["rev-parse", "HEAD"]);
  const runnerSha256 = await hashFile(__filename);
  const downboundCliSha256 = await hashFile(
    path.join(ROOT, "src", "main", "cli", "main.js"),
  );
  const startedAt = new Date().toISOString();
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-mdm-benchmark-"),
  );
  const rows = [];
  try {
    for (const [profileIndex, profile] of PROFILES.entries()) {
      for (let run = 1; run <= config.runs; run++) {
        const order =
          (profileIndex + run) % 2 === 0
            ? ["MDM", "Downbound"]
            : ["Downbound", "MDM"];
        for (const app of order) {
          const measurement = await measureTransfer(
            app,
            profile,
            run,
            tempRoot,
            config.mdmConnections,
          );
          rows.push(measurement);
          process.stdout.write(
            `${app} · ${profile.profile} · ${run}/${config.runs} · transfer ${measurement.transferWindowMs.toFixed(1)} ms · process ${measurement.elapsedMs.toFixed(1)} ms · SHA-256 verified\n`,
          );
        }
      }
    }
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
  const summary = summarize(rows, config.runs);
  const report = {
    id:
      config.mdmConnections === null
        ? "mdm-current-cli-2026-12-07"
        : "mdm-current-cli-normalized-2026-12-07",
    title: `Downbound ${packageInfo.version} CLI vs MDM ${mdm.version} CLI${config.mdmConnections === null ? "" : ` (MDM cap ${config.mdmConnections})`}`,
    startedAt,
    generatedAt: new Date().toISOString(),
    mdmVersion: `${mdm.version} CLI`,
    referenceLabel: `MDM ${mdm.version} CLI${config.mdmConnections === null ? "" : ` (max ${config.mdmConnections} requested connections)`}`,
    metric: "transferWindowMs",
    scope:
      "Fresh-process command-line transfers against an isolated 127.0.0.1 HTTP server. Five workload conditions, five alternating runs per application, identical deterministic payload bytes, requested connection count, per-run SHA-256 verification, and output-size verification. Ranked transfer window starts at the first HTTP request and ends when the download process exits; process spawn-to-exit is recorded separately. Checksum verification follows the timer. Not a GUI, packaged-installer, public-internet, social-media, or universal-site comparison. The latency profile delays each GET response body by 60 ms; the bandwidth profile caps each connection at 12 MiB/s.",
    methodology: {
      workloadCount: PROFILES.length,
      runsPerApp: config.runs * PROFILES.length,
      individualTransfers: rows.length,
      outputBytesVerified: rows.every(
        (row) => row.passed && row.outputBytes === row.bytes,
      ),
      allSha256Verified: rows.every((row) => row.passed),
      processOrder: "Alternated by workload and repetition.",
      mdmConnectionCap: config.mdmConnections,
      connectionPolicy:
        config.mdmConnections === null
          ? "Both applications receive the profile's requested connection count."
          : `Downbound receives each profile's requested connection count; MDM receives the lesser of that count and ${config.mdmConnections}. The actual active HTTP responses are recorded separately.`,
      rankedMetric:
        "First HTTP request to CLI process exit; excludes process startup and the independent post-timer hash pass.",
      secondaryMetric:
        "CLI process spawn-to-exit elapsed time, recorded on every run.",
      scopeLimit:
        "Measures headless CLI transfers on local HTTP, not the graphical application or internet throughput.",
    },
    host: hostDetails(),
    downbound: {
      version: packageInfo.version,
      sourceCommit,
      worktreeCleanAtStart: true,
      cliSha256: downboundCliSha256,
      runnerSha256,
    },
    mdm: {
      version: mdm.version,
      asset: mdm.archive,
      assetSha256: mdm.archiveSha256,
      cliSha256: mdm.cliSha256,
    },
    rows,
    summary,
    wins: {
      downbound: summary.filter((row) => row.winner === "Downbound").length,
      mdm: summary.filter((row) => row.winner === "MDM").length,
      ties: summary.filter((row) => row.winner === "Tie").length,
      countedBy:
        "Per-workload median transferWindowMs; individual repetitions are not counted as separate wins.",
    },
  };
  await fs.mkdir(path.dirname(config.output), { recursive: true });
  const json = JSON.stringify(report, null, 2) + "\n";
  const outputHandle = await fs.open(config.output, "wx");
  try {
    await outputHandle.writeFile(json, "utf8");
    await outputHandle.sync();
  } catch (error) {
    await outputHandle.close();
    await fs.rm(config.output, { force: true });
    throw error;
  }
  await outputHandle.close();
  process.stdout.write(
    `\nSummary (${report.wins.downbound}/${PROFILES.length} Downbound median wins):\n`,
  );
  for (const row of summary)
    process.stdout.write(
      `${row.display}: transfer Downbound ${row.downboundMs.toFixed(1)} ms · MDM ${row.mdmMs.toFixed(1)} ms · ${row.winner}; process ${row.downboundProcessMs.toFixed(1)} ms / ${row.mdmProcessMs.toFixed(1)} ms\n`,
    );
  process.stdout.write(`\nSaved evidence: ${config.output}\n`);
}

async function main() {
  const config = parseConfiguration(process.argv.slice(2));
  if (config.help) {
    printHelp();
    return;
  }
  await benchmark(config);
}

main().catch((error) => {
  process.stderr.write(`Benchmark failed: ${error.message}\n`);
  process.exitCode = 1;
});
