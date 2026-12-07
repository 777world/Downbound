const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { Transform } = require("node:stream");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { DownloadEngine } = require("./DownloadEngine");
const {
  PositionedRangeInterruption,
  POSITIONED_WRITE_BATCH_MIN_BYTES,
  POSITIONED_WRITE_BATCH_MAX_BYTES,
} = require("./durable-partials");
const { request, validateRange, httpError } = require("./http");
const { isTransferInterruption } = require("./utils");
const {
  MAX_FILE_CONNECTIONS,
  MAX_FILE_SEGMENTS,
} = require("./transfer-integrity");

const MAX_SEGMENT_RETRIES = 2;
const MAX_PROGRESS_RETRIES = 12;
const MIN_RETRY_PROGRESS_BYTES = 256 * 1024;
const MAX_INLINE_RETRY_AFTER_MS = 5_000;
const MIN_DYNAMIC_SPLIT_BYTES = 1024 * 1024;
const DEFAULT_SLOW_WORKER_POLICY = Object.freeze({
  observationMs: 10_000,
  sampleMs: 2_000,
  minimumBytes: 1024 * 1024,
  minimumRemainingBytes: 32 * 1024 * 1024,
  ratio: 0.4,
  samples: 4,
});
const POSITIONED_WRITE_RATE_SAMPLE_BYTES = 512 * 1024;
const ADAPTIVE_RECEIVE_RATE_BYTES_PER_SECOND = 1024 * 1024;
const ADAPTIVE_POSITIONED_WRITE_BATCH_BYTES = 1024 * 1024;
const FAST_RECEIVE_RATE_BYTES_PER_SECOND = 16 * 1024 * 1024;
const DEFAULT_RANGE_PLANNING_TARGET_BYTES = 4 * 1024 * 1024;
const RECOVERY_RANGE_PLANNING_TARGET_BYTES = 2.25 * 1024 * 1024;
const RECOVERY_RANGE_MIN_BYTES_PER_WORKER = 4 * 1024 * 1024;
const RECOVERY_RANGE_MAX_BYTES_PER_WORKER = 8 * 1024 * 1024;
const SLOW_RATE_EWMA_ALPHA = 0.5;

function positionedWriteBatchBytes(part) {
  if (part.positionedWriteBatchBytes) return part.positionedWriteBatchBytes;
  if (
    !part.receiveStartedAt ||
    part.requestReceived < POSITIONED_WRITE_RATE_SAMPLE_BYTES
  )
    return POSITIONED_WRITE_BATCH_MIN_BYTES;

  const elapsed = performance.now() - part.receiveStartedAt;
  const receiveRate = elapsed > 0 ? (part.requestReceived * 1000) / elapsed : 0;
  part.positionedWriteBatchBytes =
    receiveRate >= FAST_RECEIVE_RATE_BYTES_PER_SECOND
      ? POSITIONED_WRITE_BATCH_MAX_BYTES
      : receiveRate >= ADAPTIVE_RECEIVE_RATE_BYTES_PER_SECOND
        ? ADAPTIVE_POSITIONED_WRITE_BATCH_BYTES
        : POSITIONED_WRITE_BATCH_MIN_BYTES;
  return part.positionedWriteBatchBytes;
}

function retryDelay(signal, attempt, retryAfterMs) {
  signal.throwIfAborted();
  const delay = Math.max(retryAfterMs, Math.min(2000, 200 * 2 ** attempt + Math.random() * 150));
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

// HTTP ranges are I/O-bound. Running each stream in its own worker thread used
// a separate V8 heap and a message round-trip for every throttled buffer without
// adding CPU parallelism. Shared asynchronous streams retain backpressure and
// cancellation while keeping memory and IPC bounded.
class ChunkDownloader extends DownloadEngine {
  constructor(options = {}) {
    super(options);
    this.connections = Math.min(
      MAX_FILE_CONNECTIONS,
      options.networkPolicy === "commons-public" ? 1 : Math.max(1, options.connections || 8),
    );
    this.segmentStreams = new Set();
    this.healthyWorkerRate = 0;
    this.workerCount = 0;
    this.slowWorkerPolicy = {
      ...DEFAULT_SLOW_WORKER_POLICY,
      ...options.slowWorkerPolicy,
    };
    this.partialStorageMode = options.partialStorageMode || "positioned";
  }

  desiredSegments() {
    // With one connection there is no worker to steal work from. Keeping two
    // temporary parts would add a full-file assembly pass without any parallel
    // transfer benefit.
    if (this.connections < 2) return 1;
    // Range support must be advertised explicitly, and dynamic ZIP streams
    // (for example Google Drive folders) are assembled by the server without
    // stable byte offsets. Both stay on one connection.
    if (
      !this.resumable ||
      !(this.etag || this.responseChecksum) ||
      !this.acceptRanges ||
      this.dynamicArchive ||
      this.totalSize < 2 * 1024 * 1024
    )
      return 1;
    // Use shorter recovery ranges when each worker would otherwise own a
    // medium-sized span. Keep one range per worker for larger transfers and
    // use the ordinary four MiB planning target elsewhere.
    const originInitial = this.requestBudget?.initial ?? this.connections;
    const bytesPerWorker = this.totalSize / this.connections;
    const recoveryRangeWindow =
      this.connections <= 8 &&
      bytesPerWorker >= RECOVERY_RANGE_MIN_BYTES_PER_WORKER &&
      bytesPerWorker <= RECOVERY_RANGE_MAX_BYTES_PER_WORKER;
    const rangeTarget = recoveryRangeWindow
      ? RECOVERY_RANGE_PLANNING_TARGET_BYTES
      : DEFAULT_RANGE_PLANNING_TARGET_BYTES;
    const targetSegments = Math.ceil(this.totalSize / rangeTarget);
    if (this.totalSize >= 32 * 1024 * 1024 &&
        this.totalSize <= this.connections * 64 * 1024 * 1024 &&
        originInitial >= this.connections) {
      if (!recoveryRangeWindow) return this.connections;
      return Math.min(
        MAX_FILE_SEGMENTS,
        this.connections * 2,
        Math.max(this.connections, targetSegments),
      );
    }
    const defaultTargetSegments = Math.ceil(
      this.totalSize / DEFAULT_RANGE_PLANNING_TARGET_BYTES,
    );
    return Math.min(
      MAX_FILE_CONNECTIONS,
      this.connections * 2,
      Math.max(2, defaultTargetSegments),
    );
  }

  partialStorageFor(_info, segments) {
    if (this.partialStorageMode === "parts") return "parts";
    return segments > 1 ? "positioned" : "parts";
  }

  async transfer() {
    if (!this.resumable || this.segmentCount <= 1) return this.transferSingle();
    return this.transferSegments();
  }

  transferSingle() {
    return super.transfer();
  }

  async transferSegments() {
    const parts = this.segmentRanges.map(({ start, end }, index) => ({
      index,
      start,
      end,
      file:
        this.partials.storage === "positioned"
          ? this.partialPath
          : `${this.partialPath}-${index}`,
    }));
    this.downloadedSize = 0;
    for (const part of parts) {
      part.existing =
        this.partials.storage === "positioned"
          ? await this.partials.restorePositioned(
              part.file,
              part.index,
              part.start,
              part.end - part.start + 1,
            )
          : await this.partials.restore(
              part.file,
              part.index,
              part.end - part.start + 1,
            );
      this.downloadedSize += part.existing;
    }

    const segmentAbort = new AbortController();
    const segmentSignal = AbortSignal.any([
      this.controller.signal,
      segmentAbort.signal,
    ]);
    const stopAll = () => {
      for (const response of this.segmentStreams) response.destroy();
    };
    this.controller.signal.addEventListener("abort", stopAll, { once: true });
    let failure;
    const pending = parts.filter(
      (part) => part.existing < part.end - part.start + 1,
    );
    this.workerCount = Math.min(this.connections, pending.length);
    let activeTasks = 0;
    const waiters = [];
    const wakeWorkers = () => {
      while (waiters.length) waiters.shift()();
    };
    const takeWork = async () => {
      while (!failure && !this.controller.signal.aborted) {
        if (pending.length) return pending.shift();
        if (activeTasks === 0) return null;
        if (this.partials.storage === "positioned") {
          const activeParts = parts
            .filter(
              (part) =>
                part.taskController &&
                !part.taskController.signal.aborted &&
                !part.splitRequested,
            )
            .map((part) => ({
              part,
              remaining:
                part.end -
                (part.start + part.existing + (part.requestReceived || 0)) +
                1,
            }))
            .sort((left, right) => left.remaining - right.remaining);
          const candidate = activeParts.at(-1);
          const medianRemaining =
            activeParts[Math.floor(activeParts.length / 2)]?.remaining || 0;
          const endgameWorkers = Math.max(1, Math.floor(this.workerCount / 4));
          if (
            candidate &&
            candidate.remaining >= MIN_DYNAMIC_SPLIT_BYTES * 2 &&
            activeParts.length <= endgameWorkers &&
            (activeParts.length === 1 ||
              candidate.remaining >= medianRemaining * 2) &&
            parts.length < MAX_FILE_SEGMENTS
          ) {
            candidate.part.splitRequested = true;
            const error = new Error(
              "An idle connection is taking half of the largest remaining range.",
            );
            error.code = "SPLIT_SEGMENT";
            error.minimumRemainingBytes = MIN_DYNAMIC_SPLIT_BYTES;
            candidate.part.taskController.abort(error);
          }
        }
        await new Promise((resolve) => waiters.push(resolve));
      }
      return null;
    };
    const splitPart = async (
      part,
      minimum = this.slowWorkerPolicy.minimumRemainingBytes,
    ) => {
      part.splitRequested = false;
      if (parts.length >= MAX_FILE_SEGMENTS) return false;
      const originalEnd = part.end;
      await this.restoreRangeProgress(part, originalEnd - part.start + 1);
      const remainingStart = part.start + part.existing;
      const remaining = originalEnd - remainingStart + 1;
      if (remaining < minimum * 2) return false;
      const leftLength = Math.floor(remaining / 2);
      const childStart = remainingStart + leftLength;
      const childIndex = await this.partials.split(part.index, childStart - 1);
      part.end = childStart - 1;
      part.slowSamples = 0;
      const child = {
        index: childIndex,
        start: childStart,
        end: originalEnd,
        file:
          this.partials.storage === "positioned"
            ? this.partialPath
            : `${this.partialPath}-${childIndex}`,
        existing: 0,
        splitRequested: false,
      };
      parts.push(child);
      this.segmentCount = parts.length;
      this.segmentRanges = parts.map(({ start, end }) => ({ start, end }));
      pending.push(part, child);
      wakeWorkers();
      return true;
    };
    const pool = Array.from(
      { length: this.workerCount },
      async (_unused, workerId) => {
        while (!failure && !this.controller.signal.aborted) {
          const part = await takeWork();
          if (!part) return;
          const taskController = new AbortController();
          part.taskController = taskController;
          part.activeWorker = workerId;
          // Shared checkpoints amortize syncs across queued ranges. The byte
          // and time limits still bound how much uncommitted progress exists.
          part.deferCompleteCheckpoint = this.segmentCount >= this.workerCount && (this.requestBudget?.initial ?? this.connections) >= this.workerCount;
          activeTasks++;
          let split = false;
          try {
            const taskSignal = AbortSignal.any([
              segmentSignal,
              taskController.signal,
            ]);
            await this.runSegmentWithRetry(part, taskSignal);
          } catch (error) {
            if (
              error.code === "SPLIT_SEGMENT" &&
              !this.controller.signal.aborted
            ) {
              try {
                split = await splitPart(
                  part,
                  error.minimumRemainingBytes,
                );
                if (!split) await this.runSegmentWithRetry(part, segmentSignal);
              } catch (splitError) {
                if (!failure && !this.controller.signal.aborted) {
                  failure = splitError;
                  segmentAbort.abort(splitError);
                  stopAll();
                }
              }
            } else if (!failure && !this.controller.signal.aborted) {
              failure = error;
              segmentAbort.abort(error);
              stopAll();
            }
          } finally {
            part.taskController = null;
            part.activeWorker = null;
            activeTasks--;
            wakeWorkers();
          }
        }
      },
    );
    await Promise.allSettled(pool);
    if (this.partials.storage === "positioned") {
      const completed = parts.filter(part => part.completed);
      // The writers have settled. Reading the finished file and syncing it
      // can overlap, but publication must wait for both operations.
      const readyToVerify = !failure && !this.controller.signal.aborted &&
        parts.every(part => part.completed || part.existing === part.end - part.start + 1);
      const [flushed,verified] = await Promise.allSettled([
        this.partials.flushCompletedPositioned(this.partialPath,completed),
        readyToVerify ? this.verifyTransferChecksum() : undefined,
      ]);
      if (flushed.status === "rejected") {
        // Do not report completed or paused bytes whose durable flush failed.
        if (!failure) failure = flushed.reason;
        if (this.controller.signal.aborted) {
          this.wantedState = this.wantedState === "cancelled" ? "cancelled" : null;
        }
      }
      if (verified.status === "rejected" && !this.controller.signal.aborted)
        failure ??= verified.reason;
    }
    this.workerCount = 0;
    this.controller.signal.removeEventListener("abort", stopAll);
    this.segmentStreams.clear();
    if (failure && !this.wantedState) throw failure;
    this.controller.signal.throwIfAborted();
    if (failure) throw failure;
    parts.sort((left, right) => left.start - right.start);
    for (const part of parts) {
      const complete =
        this.partials.storage === "positioned"
          ? this.partials.state.offsets[part.index] ===
            part.end - part.start + 1
          : (await fsp.stat(part.file)).size === part.end - part.start + 1;
      if (!complete) throw new Error("A downloaded segment is incomplete.");
    }
    // Processing is not completion: the final file is verified and atomically
    // published by DownloadEngine after all range writes and checkpoints settle.
    this.speed = 0;
    this.tickBytes = 0;
    this.setStatus("processing", {
      ...this.progress(),
      phase:
        this.partials.storage === "positioned"
          ? "Finalizing verified ranges"
          : "Assembling verified segments",
    });
    if (this.partials.storage !== "positioned") {
      const inputs = async function* () {
        for (const part of parts) {
          for await (const buffer of fs.createReadStream(part.file))
            yield buffer;
        }
      };
      await pipeline(
        Readable.from(inputs()),
        fs.createWriteStream(this.partialPath, { flush: true }),
        { signal: this.controller.signal },
      );
    }
  }

  // Reconcile only this lane after its writer has settled. Other concurrent
  // lanes keep their own progress, and the speed meter still counts wire bytes.
  async restoreRangeProgress(part, length) {
    const restored = this.partials.storage === "positioned"
      ? await this.partials.restorePositioned(part.file, part.index, part.start, length)
      : await this.partials.restore(part.file, part.index, length);
    this.reconcileRangeProgress(part, restored);
  }

  reconcileRangeProgress(part, restored) {
    const previous = part.existing + (part.progressReceived || 0);
    this.downloadedSize += restored - previous;
    part.existing = restored;
    part.progressReceived = 0;
    part.requestReceived = 0;
  }

  async runSegmentWithRetry(part, signal) {
    const length = part.end - part.start + 1;
    let consecutiveFailures = 0;
    let retries = 0;
    while (true) {
      try {
        await this.runSegment(part, signal);
        part.completed = true;
        return;
      } catch (error) {
        if (signal.aborted && signal.reason?.code === "SPLIT_SEGMENT")
          throw signal.reason;
        if (this.controller.signal.aborted) throw error;
        if (signal.aborted) throw error;
        const interrupted = isTransferInterruption(error);
        const retryAfterMs = error.retryAfterMs || 0;
        // Long origin cooldowns belong to the queue, freeing this transfer slot.
        if (!(error.retryable || interrupted) || retryAfterMs > MAX_INLINE_RETRY_AFTER_MS) throw error;
        const previousOffset = part.existing;
        // The live writer knows which batches reached this open partial.
        // Otherwise resume only from the synced checkpoint.
        if (error instanceof PositionedRangeInterruption)
          this.reconcileRangeProgress(part, error.offset);
        else await this.restoreRangeProgress(part, length);
        signal.throwIfAborted();
        if (interrupted && part.existing === length) {
          part.completed = true;
          return;
        }
        const madeProgress = interrupted && part.existing - previousOffset >= MIN_RETRY_PROGRESS_BYTES;
        if (madeProgress)
          consecutiveFailures = 0;
        else if (consecutiveFailures++ >= MAX_SEGMENT_RETRIES) throw error;
        if (retries >= MAX_PROGRESS_RETRIES) throw error;
        // A productive disconnect can reopen immediately while the shared
        // budget still enforces origin backoff.
        if (!madeProgress || retryAfterMs > 0)
          await retryDelay(signal, Math.max(0, consecutiveFailures - 1), retryAfterMs);
        retries++;
      }
    }
  }

  async runSegment(part, signal = this.controller.signal) {
    part.progressReceived = 0;
    part.requestReceived = 0;
    const start = part.start + part.existing;
    const headers = {
      ...this.headers,
      Range: `bytes=${start}-${part.end}`,
    };
    if (this.etag) headers["If-Range"] = this.etag;
    let response;
    let slowMonitor;
    try {
      ({ response } = await request(this.url, {
        headers,
        timeout: this.timeout,
        signal,
        requestOptions: this.requestOptions,
        requestIdentity: this.requestIdentity,
        trustSystemCertificates: this.trustSystemCertificates,
        cookieJar: this.cookieJar,
        networkPolicy: this.networkPolicy,
        budget: this.requestBudget,
        connectionDemand: Math.min(this.workerCount, this.segmentCount),
      }));
      this.segmentStreams.add(response);
      response.downboundPart = part;
      if (response.statusCode >= 400) {
        response.destroy();
        throw httpError(response.statusCode, "", response.retryAfterMs);
      }
      await this.checkDownloadResponse(response);
      validateRange(response, start, part.end, this.totalSize);
      if (
        response.headers["content-encoding"] &&
        response.headers["content-encoding"] !== "identity"
      ) {
        response.destroy();
        throw new Error("Encoded range responses are not safe to assemble.");
      }
      let received = 0;
      part.requestStartedAt = performance.now();
      part.requestReceived = 0;
      part.lastSampleAt = part.requestStartedAt;
      part.lastSampleBytes = 0;
      part.smoothedRate = 0;
      part.receiveStartedAt = null;
      part.positionedWriteBatchBytes = 0;
      part.slowSamples = 0;
      slowMonitor = setInterval(
        () => this.inspectSlowWorker(part),
        this.slowWorkerPolicy.sampleMs,
      );
      const meter = new Transform({
        transform: (chunk, _encoding, callback) => {
          const acceptChunk = () => {
            try {
              signal.throwIfAborted();
              received += chunk.length;
              part.requestReceived = received;
              if (part.receiveStartedAt === null)
                part.receiveStartedAt = performance.now();
              if (received > part.end - start + 1)
                throw new Error("Segment exceeds its requested byte range.");
              if (!this.wantedState) {
                part.progressReceived += chunk.length;
                this.downloadedSize += chunk.length;
                this.tickBytes += chunk.length;
              }
              callback(null, chunk);
            } catch (error) {
              callback(error);
            }
          };
          if (this.limiter.limit)
            this.limiter
              .consume(chunk.length, signal)
              .then(acceptChunk, callback);
          else acceptChunk();
        },
      });
      if (this.partials.storage === "positioned") {
        await this.partials.writePositioned(
          part.file,
          part.index,
          part.start,
          part.existing,
          signal,
          response,
          meter,
          () => positionedWriteBatchBytes(part),
          part.deferCompleteCheckpoint === true,
        );
      } else {
        await this.partials.write(
          part.file,
          part.index,
          part.existing,
          signal,
          response,
          meter,
        );
      }
      if (received !== part.end - start + 1)
        throw new Error("Segment ended before all requested bytes arrived.");
      const elapsed = performance.now() - part.requestStartedAt;
      if (elapsed >= 100 && received >= this.slowWorkerPolicy.minimumBytes) {
        const rate = (received * 1000) / elapsed;
        this.healthyWorkerRate = Math.max(rate, this.healthyWorkerRate * 0.9);
      }
    } catch (error) {
      if (isTransferInterruption(error)) error.retryable = true;
      throw error;
    } finally {
      if (slowMonitor) clearInterval(slowMonitor);
      if (response) this.segmentStreams.delete(response);
    }
  }

  inspectSlowWorker(part) {
    const policy = this.slowWorkerPolicy;
    const now = performance.now();
    const started = part.requestStartedAt;
    if (
      this.connections < 2 ||
      this.workerCount < 2 ||
      !started ||
      !part.taskController ||
      part.taskController.signal.aborted ||
      this.controller.signal.aborted ||
      now - started < policy.observationMs ||
      part.requestReceived < policy.minimumBytes
    )
      return;

    const sampleElapsed = Math.max(1, now - (part.lastSampleAt || started));
    const sampleBytes = Math.max(
      0,
      part.requestReceived - (part.lastSampleBytes || 0),
    );
    const sampleRate = (sampleBytes * 1000) / sampleElapsed;
    part.lastSampleAt = now;
    part.lastSampleBytes = part.requestReceived;
    part.smoothedRate = part.smoothedRate
      ? part.smoothedRate * (1 - SLOW_RATE_EWMA_ALPHA) +
        sampleRate * SLOW_RATE_EWMA_ALPHA
      : sampleRate;

    const peerRates = [];
    for (const response of this.segmentStreams) {
      const peer = response.downboundPart;
      if (
        !peer ||
        peer === part ||
        !peer.requestStartedAt ||
        peer.requestReceived < policy.minimumBytes ||
        now - peer.requestStartedAt < policy.observationMs ||
        !Number.isFinite(peer.smoothedRate) ||
        peer.smoothedRate <= 0
      )
        continue;
      peerRates.push(peer.smoothedRate);
    }
    peerRates.sort((left, right) => left - right);
    const middle = Math.floor(peerRates.length / 2);
    const healthyRate = peerRates.length
      ? peerRates.length % 2
        ? peerRates[middle]
        : (peerRates[middle - 1] + peerRates[middle]) / 2
      : this.healthyWorkerRate;
    if (!healthyRate) return;

    const remaining =
      part.end - (part.start + part.existing + part.requestReceived) + 1;
    if (
      remaining < policy.minimumRemainingBytes * 2 ||
      this.segmentCount >= MAX_FILE_SEGMENTS ||
      part.smoothedRate >= healthyRate * policy.ratio
    ) {
      part.slowSamples = 0;
      return;
    }
    part.slowSamples++;
    if (part.slowSamples >= policy.samples) {
      const error = new Error("Slow range reassigned for balanced transfer.");
      error.code = "SPLIT_SEGMENT";
      part.taskController.abort(error);
    }
  }

  async partialBytes() {
    if (this.partials?.storage === "positioned")
      return this.partials.state.offsets.reduce(
        (sum, offset) => sum + offset,
        0,
      );
    if (this.segmentCount > 1 && this.partialPath) {
      const sizes = await Promise.all(
        Array.from({ length: this.segmentCount }, (_, index) =>
          super.partialBytes(`${this.partialPath}-${index}`),
        ),
      );
      return sizes.reduce((sum, size) => sum + size, 0);
    }
    return super.partialBytes();
  }
}

module.exports = { ChunkDownloader };
