const { Transform, Writable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const fs = require("node:fs/promises");
const path = require("node:path");
const { setSparse } = require("./windows-sparse");
const { isTransferInterruption } = require("./utils");

const CHECKPOINT_BYTES = 4 * 1024 * 1024;
const CHECKPOINT_MS = 1000;
const POSITIONED_CHECKPOINT_BYTES = 16 * 1024 * 1024;
const POSITIONED_CHECKPOINT_MS = 2000;
const SHARED_CHECKPOINT_MIN_BYTES = 16 * 1024 * 1024;
const LARGE_POSITIONED_ALLOCATION_BYTES = 128 * 1024 * 1024;
const MAX_REGULAR_POSITIONED_ALLOCATION_BYTES = 128 * 1024 * 1024;
const MIN_EXISTING_SPARSE_ALLOCATION_BYTES = 5 * 1024 * 1024;
const POSITIONED_WRITE_BUFFER_BYTES = 4 * 1024 * 1024;
const POSITIONED_WRITE_BATCH_MIN_BYTES = 256 * 1024;
const POSITIONED_WRITE_BATCH_MAX_BYTES = 4 * 1024 * 1024;
const STATE_VERSION = 2;

const MAX_POSITIONED_WRITEV_BUFFERS = 64;

class PositionedRangeInterruption extends Error {
  /** @param {Error & {code:string}} cause @param {number} offset */
  constructor(cause, offset) {
    super(cause.message, { cause });
    this.code = cause.code;
    this.offset = offset;
  }
}

async function writeBuffersAt(handle, buffers, position) {
  const chunks = buffers.filter((buffer) => buffer && buffer.length > 0);
  let bufferIndex = 0;
  let bufferOffset = 0;
  let written = 0;

  while (bufferIndex < chunks.length) {
    const remainingBuffers = bufferOffset
      ? [
          chunks[bufferIndex].subarray(bufferOffset),
          ...chunks.slice(bufferIndex + 1),
        ]
      : chunks.slice(bufferIndex);
    const batch = remainingBuffers.slice(0, MAX_POSITIONED_WRITEV_BUFFERS);
    const offeredBytes = batch.reduce((total, buffer) => total + buffer.length, 0);
    const result =
      typeof handle.writev === "function"
        ? await handle.writev(batch, position + written)
        : await handle.write(
            batch[0],
            0,
            batch[0].length,
            position + written,
          );

    if (
      !Number.isSafeInteger(result.bytesWritten) ||
      result.bytesWritten <= 0 ||
      result.bytesWritten > offeredBytes
    )
      throw new Error("The file did not accept the range bytes.");

    let remaining = result.bytesWritten;
    written += remaining;
    while (remaining > 0) {
      const available = chunks[bufferIndex].length - bufferOffset;
      if (remaining >= available) {
        remaining -= available;
        bufferIndex++;
        bufferOffset = 0;
      } else {
        bufferOffset += remaining;
        remaining = 0;
      }
    }
  }

  return written;
}

function batchPositionedWrites(batchBytesForChunk) {
  let chunks = [];
  let length = 0;
  const flush = (stream) => {
    if (!length) return;
    // Preserve the original network buffers for vectored file I/O.
    stream.push(chunks);
    chunks = [];
    length = 0;
  };
  return new Transform({
    writableHighWaterMark: POSITIONED_WRITE_BUFFER_BYTES,
    readableObjectMode: true,
    readableHighWaterMark: 1,
    transform(chunk, _encoding, callback) {
      chunks.push(chunk);
      length += chunk.length;
      const requestedTarget = batchBytesForChunk
        ? batchBytesForChunk()
        : POSITIONED_WRITE_BATCH_MIN_BYTES;
      const target = Math.max(
        POSITIONED_WRITE_BATCH_MIN_BYTES,
        Math.min(POSITIONED_WRITE_BATCH_MAX_BYTES, requestedTarget),
      );
      if (length >= target) flush(this);
      callback();
    },
    flush(callback) {
      flush(this);
      callback();
    },
  });
}

async function syncDirectory(directory) {
  // Node cannot open a directory for flushing on Windows. Windows filesystem
  // metadata recovery can still lose a recent name, in which case restore
  // treats the absent checkpoint as uncommitted and starts over.
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeDurable(file, content) {
  const temporary = `${file}.tmp`;
  const handle = await fs.open(temporary, "w");
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  // Windows scanners and indexers can briefly hold a checkpoint file.
  // Retry the same atomic rename without deleting the last valid checkpoint.
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(temporary, file);
      break;
    } catch (error) {
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error.code))
        throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
  await syncDirectory(path.dirname(file));
}

function writeState(file, state) {
  return writeDurable(file, JSON.stringify(state));
}

class DurablePartials {
  static async read(file) {
    try {
      return JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  constructor(file, identity, segments, saved, ranges, storage = "parts") {
    this.file = file;
    this.storage = storage;
    this.state = {
      version: STATE_VERSION,
      storage,
      ...identity,
      segments,
      ranges: ranges.map(({ start, end }) => ({ start, end })),
      offsets: Array.from({ length: segments }, (_, index) => {
        const offset = saved?.offsets?.[index];
        return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
      }),
    };
    this.pending = Promise.resolve();
    this.positionedOffsets = this.state.offsets.slice();
    this.positionedPending = null;
    this.positionedSparse = false;
    this.positionedSyncAt = performance.now();
    this.positionedGlobal = null;
    this.positionedGlobalError = null;
    this.positionedReservations = 0;
  }

  initialize() {
    return writeState(this.file, this.state).then(()=>{this.initialStatePersisted=true;});
  }

  async preparePositioned(file, totalSize) {
    if (this.storage !== "positioned") return;
    const stat = await fs.stat(file).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const handle = await fs.open(file, stat ? "r+" : "w+");
    try {
      // Bounded fresh files can use regular allocation. Existing partials
      // keep the sparse lifecycle so an older job can still clear its flag.
      if (stat ? totalSize >= MIN_EXISTING_SPARSE_ALLOCATION_BYTES :
        totalSize > MAX_REGULAR_POSITIONED_ALLOCATION_BYTES)
        this.positionedSparse = await setSparse(file, true);
      if (!stat || stat.size !== totalSize) {
        const changed = this.state.offsets.some(offset => offset !== 0);
        this.state.offsets.fill(0);
        this.positionedOffsets.fill(0);
        await this.pending;
        // initialize() has already durably persisted an all-zero state.
        if (changed || !this.initialStatePersisted) await writeState(this.file, this.state);
        await handle.truncate(totalSize);
        // All persisted offsets are zero; the first data checkpoint flushes both allocation and payload.
      }
    } finally {
      await handle.close();
    }
  }

  async flushCompletedPositioned(file, completed) {
    if (this.storage !== "positioned") return;
    await this.settlePositionedGlobal();
    if (!completed.length && !this.positionedRetryPending) return;
    // All segment writers have settled. Validate the current layout before
    // advancing any durable offset; then one sync protects every range.
    await this.pending;
    const state = { ...this.state, offsets: this.state.offsets.slice() };
    if (this.positionedRetryPending) {
      for (const [index, offset] of this.positionedOffsets.entries()) {
        const range = state.ranges[index];
        if (!range || !Number.isSafeInteger(offset) || offset < 0 ||
            offset > range.end - range.start + 1)
          throw new Error("Written range no longer matches the durable layout.");
        state.offsets[index] = Math.max(state.offsets[index], offset);
      }
    }
    for (const { index, start, end } of completed) {
      const range = state.ranges[index];
      if (!range || range.start !== start || range.end !== end)
        throw new Error("Completed range no longer matches the durable layout.");
      state.offsets[index] = end - start + 1;
    }
    if (state.offsets.every((offset, i) => offset === this.state.offsets[i])) return;
    const handle = await fs.open(file, "r+");
    try {
      await handle.sync();
      await writeState(this.file, state);
      this.state = state;
      this.positionedOffsets = state.offsets.slice();
    } finally {
      await handle.close();
    }
  }

  async finishPositioned(file) {
    if (this.storage !== "positioned" || !this.positionedSparse) return false;
    // Every range checkpoints its durable offset only after flushing the
    // shared file. All writers have settled before finalization, so another
    // whole-file sync here would repeat that flush without protecting new data.
    return setSparse(file, false);
  }

  checkpoint(part, offset) {
    const next = this.pending.then(async () => {
      const offsets=this.state.offsets.slice();offsets[part]=offset;
      const nextState={...this.state,offsets};
      await writeState(this.file,nextState);
      this.state=nextState;this.positionedOffsets[part]=offset;
    });
    this.pending = next.catch(() => {});
    return next;
  }

  split(part, leftEnd) {
    const next = this.pending.then(async () => {
      const range = this.state.ranges[part];
      if (!range || leftEnd < range.start || leftEnd >= range.end)
        throw new Error("The segment cannot be split at that byte offset.");
      const newIndex = this.state.segments;
      const ranges = this.state.ranges.slice();
      const oldEnd = range.end;
      ranges[part] = { start: range.start, end: leftEnd };
      ranges.push({ start: leftEnd + 1, end: oldEnd });
      const state = {
        ...this.state,
        segments: newIndex + 1,
        ranges,
        offsets: [...this.state.offsets, 0],
      };
      // Persist the new non-overlapping layout before any worker can request
      // bytes from the child range. After a crash, the old prefix remains a
      // valid partial and the new child safely starts at offset zero.
      await writeState(this.file, state);
      this.state = state;
      this.positionedOffsets = [...this.positionedOffsets, 0];
      return newIndex;
    });
    this.pending = next.catch(() => {});
    return next;
  }

  async restore(file, part, length) {
    const stat = await fs.stat(file).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const durable = this.state.offsets[part];
    const usable = durable <= length ? Math.min(durable, stat?.size ?? 0) : 0;
    if (usable !== durable) await this.checkpoint(part, usable);
    if (stat && stat.size !== usable) await fs.truncate(file, usable);
    return usable;
  }

  async restorePositioned(file, part, rangeStart, length) {
    await this.settlePositionedGlobal();
    await this.pending;
    const stat = await fs.stat(file).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const durable = this.state.offsets[part];
    const usable =
      stat && durable <= length && rangeStart + durable <= stat.size
        ? durable
        : 0;
    if (usable !== durable) await this.checkpoint(part, usable);
    this.positionedOffsets[part] = usable;
    return usable;
  }

  async checkpointPositioned(handle, part, offset) {
    this.positionedOffsets[part] = offset;
    while (this.state.offsets[part] < offset) {
      if (!this.positionedPending) {
        const pending = this.pending
          .then(() => new Promise((resolve) => setTimeout(resolve, 5)))
          .then(async () => {
            const snapshot = this.positionedOffsets.slice();
            await handle.sync();
            const nextState = {...this.state, offsets: this.state.offsets.map((offset,index)=>Math.max(offset || 0,snapshot[index] || 0))};
            await writeState(this.file, nextState);
            this.state = nextState;
            this.positionedSyncAt = performance.now();
          })
          .finally(() => {
            if (this.positionedPending === pending)
              this.positionedPending = null;
          });
        this.pending = pending.catch(() => {});
        this.positionedPending = pending;
      }
      await this.positionedPending;
    }
  }

  positionedDirtyBytes() {
    return this.positionedOffsets.reduce((sum, offset, i) => sum + Math.max(0, offset - (this.state.offsets[i] || 0)), 0);
  }
  positionedDirtyLimit() {
    // Let medium transfers flush while readers are still busy. A size-
    // independent large-file watermark may otherwise never fire for them.
    if (this.positionedUseGlobal && this.state.totalSize < LARGE_POSITIONED_ALLOCATION_BYTES)
      return POSITIONED_CHECKPOINT_BYTES;
    // Never exceed the former per-lane 16 MiB aggregate checkpoint budget.
    return this.positionedGlobalLimit ??= Math.min(128 * 1024 * 1024, POSITIONED_CHECKPOINT_BYTES * this.state.segments);
  }
  async settlePositionedGlobal() {
    while (this.positionedGlobal) await this.positionedGlobal;
    if (this.positionedGlobalError) throw this.positionedGlobalError;
  }
  schedulePositionedGlobal(file) {
    if (this.positionedGlobal || this.positionedGlobalError || !this.positionedDirtyBytes()) return;
    // One shared, independently owned handle. It cannot close when a lane ends.
    const job = (async () => {
      const handle = await fs.open(file, "r+");
      try {
        const i = this.positionedOffsets.findIndex((offset,index)=>offset > (this.state.offsets[index] || 0));
        if (i >= 0) await this.checkpointPositioned(handle, i, this.positionedOffsets[i]);
      } finally { await handle.close(); }
    })().catch(error => { this.positionedGlobalError = error; })
      .finally(()=>{if(this.positionedGlobal === job)this.positionedGlobal=null;});
    this.positionedGlobal = job;
  }
  async reservePositionedBatch(file, bytes, signal) {
    const limit = this.positionedDirtyLimit();
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > limit) throw new Error("Invalid positioned write reservation.");
    for (;;) {
      signal.throwIfAborted();
      if (this.positionedGlobalError) throw this.positionedGlobalError;
      if(this.positionedDirtyBytes() + this.positionedReservations + bytes <= limit){
        this.positionedReservations += bytes;
        return;
      }
      this.schedulePositionedGlobal(file);
      if (this.positionedGlobal) await this.settlePositionedGlobal();
      else await new Promise(resolve=>setImmediate(resolve));
    }
  }
  afterPositionedBatch(file, bytes) {
    this.positionedReservations -= bytes;
    if (this.positionedGlobalError) throw this.positionedGlobalError;
    if (this.positionedDirtyBytes() >= this.positionedDirtyLimit() / 2 ||
        performance.now() - this.positionedSyncAt >= POSITIONED_CHECKPOINT_MS)
      this.schedulePositionedGlobal(file);
  }

  async write(file, part, offset, signal, source, meter,
    { checkpointDuringTransfer = true } = {},
  ) {
    const handle = await fs.open(file, offset ? "a" : "w").catch((error) => {
      source.destroy();
      throw error;
    });
    let written = offset;
    let committed = offset;
    let lastSync = performance.now();
    let pendingWrite = Promise.resolve();
    const commit = async () => {
      await handle.sync();
      await this.checkpoint(part, written);
      committed = written;
      lastSync = performance.now();
    };
    const output = new Writable({
      write(chunk, _encoding, callback) {
        pendingWrite = (async () => {
          await handle.writeFile(chunk);
          written += chunk.length;
          if (
            checkpointDuringTransfer && (written - committed >= CHECKPOINT_BYTES ||
            performance.now() - lastSync >= CHECKPOINT_MS)
          )
            await commit();
        })();
        pendingWrite.then(() => callback(), callback);
      },
    });

    try {
      await pipeline(source, meter, output, { signal }).finally(async () => {
        // An abort can settle the pipeline before an outstanding filesystem
        // write. Persist only the bytes whose writes completed successfully.
        await pendingWrite;
        if (written !== committed || offset === 0) await commit();
      });
    } finally {
      await handle.close();
    }
  }

  async writePositioned(
    file,
    part,
    rangeStart,
    offset,
    signal,
    source,
    meter,
    batchBytesForChunk,
    deferCompleteCheckpoint = false,
  ) {
    const handle = await fs.open(file, "r+").catch((error) => {
      source.destroy();
      throw error;
    });
    let written = offset;
    let committed = offset;
    let lastSync = performance.now();
    const partials = this;
    if (this.positionedUseGlobal === undefined)
      this.positionedUseGlobal = deferCompleteCheckpoint &&
        this.state.totalSize >= SHARED_CHECKPOINT_MIN_BYTES &&
        this.state.segments > 1;
    const sharedCheckpoint = this.positionedUseGlobal;
    let pendingWrite = Promise.resolve();
    const commit = async () => {
      await this.checkpointPositioned(handle, part, written);
      committed = written;
      lastSync = performance.now();
    };
    const output = new Writable({
      objectMode: true,
      highWaterMark: 1,
      write(buffers, _encoding, callback) {
        pendingWrite = (async () => {
          const batchLength = buffers.reduce(
            (total, buffer) => total + buffer.length,
            0,
          );
          if (sharedCheckpoint) await partials.reservePositionedBatch(file,batchLength,signal);
          try {
            const batchWritten = await writeBuffersAt(handle,buffers,rangeStart+written);
            if (batchWritten !== batchLength) throw new Error("The file did not accept the range bytes.");
            written += batchWritten;
            partials.positionedOffsets[part] = written;
          } finally {
            if (sharedCheckpoint) partials.afterPositionedBatch(file,batchLength);
          }
          if (!sharedCheckpoint && (
            written - committed >= POSITIONED_CHECKPOINT_BYTES ||
            performance.now() - lastSync >= POSITIONED_CHECKPOINT_MS
          )) await commit();
        })();
        pendingWrite.then(() => callback(), callback);
      },
    });

    let successful = false;
    let liveRetry = false;
    /** @type {unknown} */
    let interruption;
    // Let an interrupted response end the input so the pipeline can finish
    // writing its bounded buffers before we report the original error.
    /** @param {{signal: AbortSignal}} context */
    async function* drainResponse({ signal: pipelineSignal }) {
      const abort = () => source.destroy();
      pipelineSignal.addEventListener("abort", abort, { once: true });
      if (pipelineSignal.aborted) abort();
      try {
        yield* source;
      } catch (error) {
        if (pipelineSignal.aborted || signal.aborted || !isTransferInterruption(error))
          throw error;
        interruption = error;
      } finally {
        pipelineSignal.removeEventListener("abort", abort);
      }
    }
    try {
      await pipeline(
        drainResponse,
        meter,
        batchPositionedWrites(batchBytesForChunk),
        output,
        { signal },
      );
      if (interruption !== undefined) {
        if (sharedCheckpoint && !signal.aborted && !this.positionedGlobalError) {
          // Subsequent attempts in this process can read from the written
          // offset. Restart recovery still uses the last synced checkpoint.
          this.positionedRetryPending = true;
          liveRetry = true;
          throw new PositionedRangeInterruption(/** @type {Error & {code:string}} */ (interruption), written);
        }
        throw interruption;
      }
      successful = true;
    } finally {
      try {
        await pendingWrite;
        const range = this.state.ranges[part];
        const complete = successful && range && written === range.end - range.start + 1;
        if (!liveRetry && !(deferCompleteCheckpoint && complete)) {
          if (sharedCheckpoint) await this.settlePositionedGlobal();
          if (written !== committed || offset === 0) await commit();
        }
      } finally {
        await handle.close();
      }
    }
  }
}

module.exports = {
  DurablePartials,
  PositionedRangeInterruption,
  POSITIONED_WRITE_BATCH_MIN_BYTES,
  POSITIONED_WRITE_BATCH_MAX_BYTES,
  writeBuffersAt,
  STATE_VERSION,
  syncDirectory,
  writeDurable,
};
