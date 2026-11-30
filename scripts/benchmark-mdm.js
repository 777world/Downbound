// Compare Downbound's source engine with Mister Download Manager's documented
// CLI using generated payloads under several controlled network conditions.
// These are not public-network or installed-Electron benchmarks.
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { Worker } = require("node:worker_threads");

const args = Object.fromEntries(
  process.argv.slice(2).map((argument) => {
    const [key, ...rest] = argument.replace(/^--/, "").split("=");
    return [key, rest.join("=") || true];
  }),
);
const bytes = Number(args.bytes || 1024 ** 3);
const connections = Math.max(1, Math.min(64, Number(args.connections || 8)));
const mdmConnections = Math.max(
  1,
  Math.min(128, Number(args["mdm-connections"] || connections)),
);
const globalConnections = Math.max(
  1,
  Math.min(128, Number(args["global-connections"] || 48)),
);
const initialConnectionsPerOrigin = Math.max(
  1,
  Math.min(64, Number(args["initial-per-origin"] || 8)),
);
const maximumConnectionsPerOrigin = Math.max(
  initialConnectionsPerOrigin,
  Math.min(64, Number(args["maximum-per-origin"] || 24)),
);
const repetitions = Math.max(1, Math.min(7, Number(args.runs || 3)));
const sampleResources = args["sample-resources"] === true || args["sample-resources"] === "true";
const profiles = {
  loopback: { firstByteDelayMs: 0, perConnectionMiBps: 0 },
  latency: { firstByteDelayMs: 60, perConnectionMiBps: 0 },
  bandwidth: { firstByteDelayMs: 0, perConnectionMiBps: 12 },
  mixed: { firstByteDelayMs: 60, perConnectionMiBps: 12 },
};
const profileName = String(args.profile || "loopback").toLowerCase();
const profile = profiles[profileName];
const storageMode = String(args.storage || "positioned").toLowerCase();
const mdmCli = path.resolve(args.mdm || "");
const baselineCommit = args.baseline || "origin/main";
const block = Buffer.alloc(1024 * 1024);
for (let index = 0; index < block.length; index++) block[index] = index % 251;

if (!args.mdm)
  throw new Error("Use --mdm=<path-to-misterdownloadmanager-cli.exe>");
if (!profile)
  throw new Error(
    `Unknown --profile=${profileName}; choose ${Object.keys(profiles).join(", ")}`,
  );
if (!["positioned", "parts"].includes(storageMode))
  throw new Error("Choose --storage=positioned or --storage=parts");
if (!Number.isSafeInteger(bytes) || bytes < 1)
  throw new Error("--bytes must be a positive safe integer");

function expectedHash() {
  const hash = createHash("sha256");
  for (let offset = 0; offset < bytes; offset += block.length)
    hash.update(block.subarray(0, Math.min(block.length, bytes - offset)));
  return hash.digest("hex");
}

async function payloadServer() {
  const worker = new Worker(path.join(__dirname, "benchmark-payload-server.js"), {
    workerData: { bytes, ...profile },
  });
  const pending = new Map();
  let nextId = 0;
  let readyResolve;
  let firstRequestResolve;
  let firstPayloadByteResolve;
  const firstRequest = new Promise((resolve) => {
    firstRequestResolve = resolve;
  });
  const firstPayloadByte = new Promise((resolve) => {
    firstPayloadByteResolve = resolve;
  });
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    worker.once("error", reject);
  });
  worker.on("message", (message) => {
    if (message.type === "ready") readyResolve(message);
    else if (message.type === "first-request")
      firstRequestResolve(performance.now());
    else if (message.type === "first-payload-byte")
      firstPayloadByteResolve(performance.now());
    else if (pending.has(message.id)) {
      pending.get(message.id)(message.stats);
      pending.delete(message.id);
    }
  });
  const { port } = await ready;
  return {
    url: `http://127.0.0.1:${port}/benchmark.bin`,
    firstRequest,
    firstPayloadByte,
    stats: () =>
      new Promise((resolve) => {
        const id = ++nextId;
        pending.set(id, resolve);
        worker.postMessage({ type: "stats", id });
      }),
    close: () => worker.terminate(),
  };
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of fsSync.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function instrumentWriteBatchDecisions(ChunkDownloader, DurablePartials) {
  const original = ChunkDownloader.prototype.runSegment;
  const originalPreparePositioned = DurablePartials.prototype.preparePositioned;
  const counts = { small: 0, large: 0 };
  const sparseFiles = [];
  ChunkDownloader.prototype.runSegment = async function (part, ...args) {
    try {
      return await original.call(this, part, ...args);
    } finally {
      if (this.partials?.storage === "positioned") {
        const batchBytes = part.positionedWriteBatchBytes || 256 * 1024;
        counts[batchBytes >= 4 * 1024 * 1024 ? "large" : "small"]++;
      }
    }
  };
  DurablePartials.prototype.preparePositioned = async function (...args) {
    const result = await originalPreparePositioned.apply(this, args);
    if (this.storage === "positioned")
      sparseFiles.push(Boolean(this.positionedSparse));
    return result;
  };
  return {
    counts,
    sparseFiles,
    restore() {
      ChunkDownloader.prototype.runSegment = original;
      DurablePartials.prototype.preparePositioned = originalPreparePositioned;
    },
  };
}

async function stageBaselineSparseHelper(baseline) {
  if (process.platform !== "win32") return null;

  const relativeHelper = path.join("bin", "Downbound.SparseFile.exe");
  const relativeSource = path.join(
    "scripts",
    "windows",
    "SparseFileHelper.cs",
  );
  const currentHelper = path.resolve(process.cwd(), relativeHelper);
  const baselineHelper = path.join(baseline, relativeHelper);
  const currentSource = (await fs.readFile(
    path.resolve(process.cwd(), relativeSource),
    "utf8",
  )).replace(/\r\n/g, "\n");
  const baselineSource = (await fs.readFile(
    path.join(baseline, relativeSource),
    "utf8",
  )).replace(/\r\n/g, "\n");
  if (currentSource !== baselineSource)
    throw new Error(
      "The baseline sparse-file helper source differs; build matching runtime helpers before comparing positioned storage.",
    );

  const helper = await fs.readFile(currentHelper);
  await fs.mkdir(path.dirname(baselineHelper), { recursive: true });
  await fs.writeFile(baselineHelper, helper);
  const sha256 = createHash("sha256").update(helper).digest("hex");
  const stagedSha256 = createHash("sha256")
    .update(await fs.readFile(baselineHelper))
    .digest("hex");
  if (sha256 !== stagedSha256)
    throw new Error("The baseline sparse-file helper did not stage cleanly.");
  return sha256;
}

function sampleBenchmarkProcess() {
  const startedCpu = process.cpuUsage();
  let peakRssBytes = process.memoryUsage.rss();
  const sample = () => {
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage.rss());
  };
  const timer = setInterval(sample, 100);
  timer.unref();
  return () => {
    clearInterval(timer);
    sample();
    const cpu = process.cpuUsage(startedCpu);
    return {
      benchmarkProcessCpuMs: (cpu.user + cpu.system) / 1000,
      benchmarkProcessPeakRssMiB: peakRssBytes / 1024 ** 2,
    };
  };
}

async function createWindowsProcessTreeSampler() {
  if (process.platform !== "win32") return null;
  const script = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ProcessTreeNative {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    public struct PROCESSENTRY32 {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern bool Process32First(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern bool Process32Next(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    public static Dictionary<int, int> ParentMap() {
        var result = new Dictionary<int, int>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) return result;
        try {
            var entry = new PROCESSENTRY32();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
            if (Process32First(snapshot, ref entry)) {
                do { result[(int)entry.th32ProcessID] = (int)entry.th32ParentProcessID; }
                while (Process32Next(snapshot, ref entry));
            }
        } finally { CloseHandle(snapshot); }
        return result;
    }
}
'@
Write-Output READY
$rootPidLine = [Console]::In.ReadLine()
if ($rootPidLine -notmatch '^\d+$') { exit 0 }
$rootPid = [int]$rootPidLine
$seenCpuSeconds = @{}
$peakWorkingSetBytes = 0L
$peakPrivateBytes = 0L
$peakProcessCount = 0
while ($true) {
  $parentMap = [ProcessTreeNative]::ParentMap()
  $treeIds = [System.Collections.Generic.HashSet[int]]::new()
  [void]$treeIds.Add([int]$rootPid)
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($entry in $parentMap.GetEnumerator()) {
      if ($treeIds.Contains([int]$entry.Value) -and $treeIds.Add([int]$entry.Key)) { $changed = $true }
    }
  }
  $processes = @()
  foreach ($treeId in $treeIds) {
    $target = Get-Process -Id $treeId -ErrorAction SilentlyContinue
    if ($null -ne $target) {
      $processes += $target
      if ($null -ne $target.CPU) {
        $key = [string]$target.Id
        if (-not $seenCpuSeconds.ContainsKey($key) -or $target.CPU -gt $seenCpuSeconds[$key]) { $seenCpuSeconds[$key] = [double]$target.CPU }
      }
    }
  }
  if ($processes.Count -eq 0) { break }
  $workingSetBytes = [long](($processes | Measure-Object -Property WorkingSet64 -Sum).Sum)
  $privateBytes = [long](($processes | Measure-Object -Property PrivateMemorySize64 -Sum).Sum)
  $peakWorkingSetBytes = [Math]::Max($peakWorkingSetBytes, $workingSetBytes)
  $peakPrivateBytes = [Math]::Max($peakPrivateBytes, $privateBytes)
  $peakProcessCount = [Math]::Max($peakProcessCount, $processes.Count)
  Start-Sleep -Milliseconds 100
}
$cpuSeconds = [double](($seenCpuSeconds.Values | Measure-Object -Sum).Sum)
[pscustomobject]@{ cpuMs = $cpuSeconds * 1000; peakWorkingSetMiB = $peakWorkingSetBytes / 1MB; peakPrivateMiB = $peakPrivateBytes / 1MB; peakProcessCount = $peakProcessCount } | ConvertTo-Json -Compress
`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const monitor = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  let buffered = "";
  let resultLine = "";
  let readyResolve;
  let readyReject;
  let readySettled = false;
  let resultResolve;
  const ready = new Promise((resolve, reject) => {
    readyResolve = () => {
      readySettled = true;
      resolve();
    };
    readyReject = (error) => {
      readySettled = true;
      reject(error);
    };
  });
  const result = new Promise((resolve) => {
    resultResolve = resolve;
  });
  monitor.stdout.setEncoding("utf8");
  monitor.stdout.on("data", (chunk) => {
    buffered += chunk;
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() || "";
    for (const line of lines.map((value) => value.trim()).filter(Boolean)) {
      if (line === "READY") readyResolve();
      else if (line.startsWith("{")) resultLine = line;
    }
  });
  monitor.once("error", (error) => readyReject(error));
  monitor.once("close", (code) => {
    if (!readySettled) {
      readyReject(
        new Error(`MDM resource sampler exited before ready (code ${code})`),
      );
    }
    if (buffered.trim().startsWith("{")) resultLine = buffered.trim();
    let metrics = null;
    try {
      metrics = JSON.parse(resultLine);
    } catch {}
    if (
      code !== 0 ||
      !Number.isFinite(metrics?.cpuMs) ||
      !Number.isFinite(metrics?.peakWorkingSetMiB) ||
      !Number.isFinite(metrics?.peakPrivateMiB) ||
      !Number.isFinite(metrics?.peakProcessCount) ||
      metrics.peakProcessCount < 1
    ) {
      resultResolve(null);
      return;
    }
    resultResolve({
      mdmProcessTreeCpuMs: metrics.cpuMs,
      mdmProcessTreePeakWorkingSetMiB: metrics.peakWorkingSetMiB,
      mdmProcessTreePeakPrivateMiB: metrics.peakPrivateMiB,
      mdmProcessTreePeakCount: metrics.peakProcessCount,
    });
  });
  const readyTimeout = setTimeout(() => {
    const error = new Error("Timed out waiting for MDM resource sampler");
    readyReject(error);
    if (!monitor.killed && monitor.exitCode === null) monitor.kill();
  }, 15_000);
  try {
    await ready;
  } catch (error) {
    if (!monitor.killed && monitor.exitCode === null) monitor.kill();
    throw error;
  } finally {
    clearTimeout(readyTimeout);
  }
  return {
    sample(pid) {
      monitor.stdin.write(`${Number(pid)}\n`);
      return result;
    },
    stop() {
      if (!monitor.killed && monitor.exitCode === null) monitor.kill();
    },
  };
}

async function measureDownbound(source) {
  const { ChunkDownloader } = require(
    path.join(source, "src/main/engine/ChunkDownloader.js"),
  );
  const { HttpConnectionBudget } = require(
    path.join(source, "src/main/engine/http-connection-budget.js"),
  );
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-mdm-bench-"));
  const fixture = await payloadServer();
  try {
    const requestBudget = new HttpConnectionBudget({
      global: globalConnections,
      initial: initialConnectionsPerOrigin,
      maximum: maximumConnectionsPerOrigin,
    });
    const downloader = new ChunkDownloader({
      id: `benchmark-${process.pid}-${performance.now()}`,
      url: fixture.url,
      savePath: root,
      filename: "benchmark.bin",
      connections,
      requestBudget,
      partialStorageMode: storageMode,
    });
    // The benchmark owns a newly created, empty directory. A same-volume
    // rename safely publishes into it while keeping the measurement focused on
    // transfer and verification; some Windows sandboxes deny the app's
    // production hard-link publication primitive even within writable paths.
    downloader.publish = (target) => fs.rename(downloader.partialPath, target);
    let failure;
    let transferFinishedAt = null;
    downloader.on("error", (_id, error) => (failure = error));
    const transfer = downloader.transfer.bind(downloader);
    downloader.transfer = async (...transferArgs) => {
      const result = await transfer(...transferArgs);
      transferFinishedAt = performance.now();
      return result;
    };
    const startedAt = performance.now();
    const { DurablePartials } = require(
      path.join(source, "src/main/engine/durable-partials.js"),
    );
    const batchDecisions = instrumentWriteBatchDecisions(
      ChunkDownloader,
      DurablePartials,
    );
    const sampleProcessResources = sampleResources
      ? sampleBenchmarkProcess()
      : null;
    let resourceMetrics;
    try {
      await downloader.start();
    } finally {
      batchDecisions.restore();
      resourceMetrics = sampleProcessResources ? sampleProcessResources() : {};
    }
    const finishedAt = performance.now();
    const payloadStartedAt = await fixture.firstPayloadByte;
    const elapsedMs = finishedAt - startedAt;
    const transferMs = (transferFinishedAt ?? finishedAt) - payloadStartedAt;
    const fileReadyFromFirstByteMs = finishedAt - payloadStartedAt;
    if (failure) throw failure;
    if (downloader.status !== "completed")
      throw new Error(`Downbound ended in ${downloader.status}`);
    const actualSha256 = await digest(path.join(root, "benchmark.bin"));
    if (actualSha256 !== expectedHash())
      throw new Error("Downbound benchmark output hash mismatch");
    const server = await fixture.stats();
    const originBudget = requestBudget.origins.get(new URL(fixture.url).origin);
    return {
      elapsedMs,
      transferMs,
      fileReadyFromFirstByteMs,
      postTransferMs: fileReadyFromFirstByteMs - transferMs,
      serverRequestToFirstByteMs: server.serverRequestToFirstByteMs,
      serverPayloadRequestToFirstByteMs:
        server.serverPayloadRequestToFirstByteMs,
      requestWindowMs: server.requestWindowMs,
      throughputMiBps: bytes / 1024 ** 2 / (transferMs / 1000),
      requests: server.requests,
      peakConnections: server.maxActive,
      uniqueSockets: server.uniqueSockets,
      finalOriginConnectionLimit: originBudget?.limit,
      completeResponseSamples: originBudget?.observedSamples,
      positionedWriteBatchResponses: batchDecisions.counts,
      positionedSparseFiles: batchDecisions.sparseFiles,
      ...resourceMetrics,
      sha256: actualSha256,
    };
  } finally {
    await fixture.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function measureMdm() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mdm-downbound-bench-"));
  const fixture = await payloadServer();
  let processTreeSampler;
  try {
    const output = path.join(root, "benchmark.bin");
    processTreeSampler = sampleResources
      ? await createWindowsProcessTreeSampler()
      : null;
    const startedAt = performance.now();
    const payloadStarted = fixture.firstPayloadByte;
    const sampleProcessResources = sampleResources
      ? sampleBenchmarkProcess()
      : null;
    const child = spawn(
      mdmCli,
      ["get", fixture.url, "-o", output, "-c", String(mdmConnections)],
      { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
    );
    const mdmProcessMetrics = processTreeSampler
      ? processTreeSampler.sample(child.pid)
      : Promise.resolve(null);
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timeout = setTimeout(() => child.kill(), 10 * 60_000);
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    }).finally(() => clearTimeout(timeout));
    const benchmarkProcessMetrics = sampleProcessResources
      ? sampleProcessResources()
      : {};
    const mdmMetrics = await mdmProcessMetrics;
    const finishedAt = performance.now();
    const payloadStartedAt = await payloadStarted;
    const elapsedMs = finishedAt - startedAt;
    const transferMs = finishedAt - payloadStartedAt;
    if (exitCode !== 0)
      throw new Error(`MDM exited ${exitCode}: ${stderr.slice(-4000)}`);
    const actualSha256 = await digest(output);
    if (actualSha256 !== expectedHash())
      throw new Error("MDM benchmark output hash mismatch");
    const server = await fixture.stats();
    return {
      elapsedMs,
      transferMs,
      fileReadyFromFirstByteMs: transferMs,
      postTransferMs: 0,
      serverRequestToFirstByteMs: server.serverRequestToFirstByteMs,
      serverPayloadRequestToFirstByteMs:
        server.serverPayloadRequestToFirstByteMs,
      requestWindowMs: server.requestWindowMs,
      throughputMiBps: bytes / 1024 ** 2 / (transferMs / 1000),
      requests: server.requests,
      peakConnections: server.maxActive,
      uniqueSockets: server.uniqueSockets,
      ...benchmarkProcessMetrics,
      ...(mdmMetrics || {}),
      sha256: actualSha256,
    };
  } finally {
    processTreeSampler?.stop();
    await fixture.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

async function run() {
  const temporary = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-mdm-baseline-"),
  );
  const archive = path.join(temporary, "baseline.tar");
  const baseline = path.join(temporary, "baseline");
  await fs.mkdir(baseline);
  try {
    execFileSync("git", ["archive", baselineCommit, "-o", archive], {
      stdio: "ignore",
    });
    execFileSync("tar", ["-xf", archive, "-C", baseline], {
      stdio: "ignore",
    });
    const sparseFileHelperSha256 = await stageBaselineSparseHelper(baseline);
    const results = { baseline: [], downbound: [], mdm: [] };
    const orders = [
      ["baseline", "mdm", "downbound"],
      ["downbound", "mdm", "baseline"],
      ["mdm", "baseline", "downbound"],
      ["baseline", "downbound", "mdm"],
      ["mdm", "downbound", "baseline"],
      ["downbound", "baseline", "mdm"],
    ];
    for (let index = 0; index < repetitions; index++) {
      for (const label of orders[index % orders.length]) {
        const result =
          label === "mdm"
            ? await measureMdm()
            : await measureDownbound(
                label === "baseline" ? baseline : process.cwd(),
              );
        results[label].push(result);
        console.log(
          `${label} run ${index + 1}: ${result.elapsedMs.toFixed(0)} ms end to end, ${result.transferMs.toFixed(0)} ms from first payload byte, ${result.throughputMiBps.toFixed(1)} MiB/s transfer, ${result.serverPayloadRequestToFirstByteMs.toFixed(2)} ms payload first-byte delay`,
        );
      }
    }
    const summary = Object.fromEntries(
      Object.entries(results).map(([label, runs]) => [
        label,
        {
          medianRequestWindowMs: median(runs.map((run) => run.requestWindowMs)),
          medianServerRequestToFirstByteMs: median(
            runs.map((run) => run.serverRequestToFirstByteMs),
          ),
          medianServerPayloadRequestToFirstByteMs: median(
            runs.map((run) => run.serverPayloadRequestToFirstByteMs),
          ),
          medianEndToEndMs: median(runs.map((run) => run.elapsedMs)),
          medianTransferMs: median(runs.map((run) => run.transferMs)),
          medianFileReadyFromFirstByteMs: median(
            runs.map((run) => run.fileReadyFromFirstByteMs),
          ),
          medianPostTransferMs:
            runs.some((run) => Number.isFinite(run.postTransferMs))
              ? median(runs.map((run) => run.postTransferMs))
              : null,
          medianThroughputMiBps: median(
            runs.map((run) => bytes / 1024 ** 2 / (run.transferMs / 1000)),
          ),
          medianRequests: median(runs.map((run) => run.requests)),
          medianPeakConnections: median(runs.map((run) => run.peakConnections)),
          medianUniqueSockets: median(runs.map((run) => run.uniqueSockets)),
          medianBenchmarkProcessCpuMs: median(
            runs.map((run) => run.benchmarkProcessCpuMs),
          ),
          medianBenchmarkProcessPeakRssMiB: median(
            runs.map((run) => run.benchmarkProcessPeakRssMiB),
          ),
          medianMdmProcessTreeCpuMs:
            runs.some((run) => Number.isFinite(run.mdmProcessTreeCpuMs))
              ? median(
                  runs
                    .map((run) => run.mdmProcessTreeCpuMs)
                    .filter(Number.isFinite),
                )
              : null,
          medianMdmProcessTreePeakWorkingSetMiB:
            runs.some((run) => Number.isFinite(run.mdmProcessTreePeakWorkingSetMiB))
              ? median(
                  runs
                    .map((run) => run.mdmProcessTreePeakWorkingSetMiB)
                    .filter(Number.isFinite),
                )
              : null,
          medianMdmProcessTreePeakPrivateMiB:
            runs.some((run) => Number.isFinite(run.mdmProcessTreePeakPrivateMiB))
              ? median(
                  runs
                    .map((run) => run.mdmProcessTreePeakPrivateMiB)
                    .filter(Number.isFinite),
                )
              : null,
          medianMdmProcessTreePeakCount:
            runs.some((run) => Number.isFinite(run.mdmProcessTreePeakCount))
              ? median(
                  runs
                    .map((run) => run.mdmProcessTreePeakCount)
                    .filter(Number.isFinite),
                )
              : null,
          sha256: runs[0].sha256,
          hashesMatch: runs.every((run) => run.sha256 === runs[0].sha256),
        },
      ]),
    );
    const report = {
      scope:
        "Single-machine generated-payload backend comparison; no public network, installer or UI timing.",
      resourceScope:
        sampleResources
        ? "Downbound CPU/RSS includes the local payload server and Node harness. MDM resource metrics sample its full CLI process tree (summed peak working set/private memory and CPU); harness metrics are reported separately. The CLI run does not represent the installed desktop app's idle overhead. Resource sampling is enabled for this run."
        : "Resource sampling is disabled for throughput runs to avoid distorting transfer timings. Use --sample-resources=true to sample the Downbound harness and the full MDM CLI process tree.",
      resourceSampling: sampleResources,
      timingScope:
        "Data-transfer time ends when all payload bytes have been written to the download engine's partial file (Downbound) or when the MDM CLI exits. Downbound's checksum verification and publication time is reported separately; SHA-256 verification runs outside the timer for both outputs.",
      date: new Date().toISOString(),
      platform: process.platform,
      node: process.versions.node,
      uvThreadpoolSize: Number(process.env.UV_THREADPOOL_SIZE || 4),
      bytes,
      connections,
      mdmConnections,
      globalConnections,
      initialConnectionsPerOrigin,
      maximumConnectionsPerOrigin,
      repetitions,
      storageMode,
      sparseFileHelperSha256,
      networkProfile: {
        name: profileName,
        firstByteDelayMs: profile.firstByteDelayMs,
        perConnectionMiBps: profile.perConnectionMiBps,
      },
      baselineCommit,
      currentCommit: execFileSync("git", ["rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim(),
      currentWorktreeDirty: Boolean(
        execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
          encoding: "utf8",
        }).trim(),
      ),
      currentWorktreeDiffSha256: (() => {
        const diff = execFileSync("git", ["diff", "--binary", "HEAD"]);
        return diff.length ? createHash("sha256").update(diff).digest("hex") : null;
      })(),
      mdmCli: path.basename(mdmCli),
      summary,
      raw: results,
    };
    const output = path.resolve(
      args.output || `.downbound-work/mdm-${profileName}-benchmark.json`,
    );
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
