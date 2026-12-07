"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const { ChunkDownloader } = require("../engine/ChunkDownloader");
const { CliError } = require("./arguments");
const {
  resolveDestination,
  statIfPresent,
  readCheckpoint,
  lockDestination,
} = require("./workspace");

/** @typedef {import("./arguments").Command} Command */
/** @typedef {{downloadedSize:number,totalSize:number,speed:number}} EngineProgress */
/** @typedef {{downloadedBytes:number,totalBytes:number,bytesPerSecond:number}} Progress */
/** @typedef {{event:"completed"|"paused",output:string,downloadedBytes:number,cleanupPending?:boolean}|{event:"inspection",output:string,state:"present"|"checkpoint"|"missing",downloadedBytes:number,totalBytes:number}} Result */

/** @param {unknown} error */
function transferError(error) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  switch (code) {
    case "RECOVERY_FILE_UNVERIFIED":
    case "SOURCE_CHANGED":
      return new CliError(
        "SOURCE_CHANGED",
        "The source no longer matches the saved download.",
      );
    case "CHECKSUM_MISMATCH":
      return new CliError(
        "CHECKSUM_MISMATCH",
        "The file failed SHA-256 verification.",
      );
    case "EEXIST":
      return new CliError(
        "DESTINATION_EXISTS",
        "The destination already exists.",
      );
    case "ENOSPC":
      return new CliError(
        "DISK_FULL",
        "The destination ran out of disk space.",
      );
    case "SITE_BLOCKED":
    case "AUTH_REQUIRED":
      return new CliError(
        "ACCESS_DENIED",
        "The source rejected this download.",
      );
    default:
      return new CliError(
        "TRANSFER_FAILED",
        "The transfer failed. Use inspect to check for a saved checkpoint.",
      );
  }
}

/** @param {Exclude<Command,{kind:"help"}>} command @param {AbortSignal} signal @param {(progress:Progress)=>void} progress @returns {Promise<Result>} */
async function runDownload(command, signal, progress) {
  const workspace = await resolveDestination(command.output);
  if (command.kind === "inspect") {
    const existing = await statIfPresent(workspace.destination);
    const checkpoint = existing ? null : await readCheckpoint(workspace);
    // Publication may finish while the checkpoint is being removed.
    const file =
      existing ??
      (checkpoint ? null : await statIfPresent(workspace.destination));
    if (file?.isFile())
      return {
        event: "inspection",
        output: workspace.destination,
        state: "present",
        downloadedBytes: file.size,
        totalBytes: file.size,
      };
    if (file)
      throw new CliError(
        "INVALID_DESTINATION",
        "The destination is not a regular file.",
      );
    return {
      event: "inspection",
      output: workspace.destination,
      state: checkpoint ? "checkpoint" : "missing",
      downloadedBytes: checkpoint?.downloadedBytes ?? 0,
      totalBytes: checkpoint?.totalBytes ?? 0,
    };
  }

  const unlock = await lockDestination(workspace);
  /** @type {Result|undefined} */
  let result;
  try {
    if (signal.aborted)
      return {
        event: "paused",
        output: workspace.destination,
        downloadedBytes: 0,
      };
    if (await statIfPresent(workspace.destination))
      throw new CliError(
        "DESTINATION_EXISTS",
        "The destination already exists.",
      );
    const checkpoint = await readCheckpoint(workspace);
    if (command.kind === "resume" && !checkpoint)
      throw new CliError(
        "NO_CHECKPOINT",
        "No saved checkpoint exists for this destination.",
      );
    if (command.kind === "get" && checkpoint)
      throw new CliError(
        "CHECKPOINT_EXISTS",
        "Use resume to continue the saved download.",
      );
    // The engine accepts only filesystem entries owned by this transfer.
    const prefix = `.downbound-${workspace.id}`;
    for (const entry of await fs.readdir(workspace.work, {
      withFileTypes: true,
    })) {
      if (entry.name === "writer.lock") continue;
      const recognized =
        entry.name.startsWith(prefix) &&
        /^\.(?:json|json\.tmp|part(?:-\d+)?)$/u.test(
          entry.name.slice(prefix.length),
        );
      if (!recognized || !entry.isFile())
        throw new CliError(
          "UNSAFE_WORKSPACE",
          "The download workspace contains an unexpected entry.",
        );
    }
    if (signal.aborted)
      return {
        event: "paused",
        output: workspace.destination,
        downloadedBytes: checkpoint?.downloadedBytes ?? 0,
      };
    const engine = new ChunkDownloader({
      id: workspace.id,
      url: command.url,
      filename: workspace.filename,
      savePath: workspace.folder,
      tempPath: workspace.work,
      connections: command.connections,
      expectedSha256: command.expectedSha256,
      preserveHttpProgress: command.kind === "resume",
      reserveTarget: async () => ({
        filename: workspace.filename,
        savePath: workspace.folder,
      }),
    });
    /** @type {unknown} */
    let failure;
    engine.on("error", (_id, error) => {
      failure = error;
    });
    engine.on("progress", (_id, /** @type {EngineProgress} */ update) => {
      if (engine.status === "downloading")
        progress({
          downloadedBytes: update.downloadedSize,
          totalBytes: update.totalSize,
          bytesPerSecond: Math.round(update.speed),
        });
    });
    /** @type {Promise<unknown>|undefined} */
    let pause;
    const stop = () => {
      pause = engine.pause().catch((error) => {
        failure = error;
      });
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      await engine.start();
      await pause;
    } finally {
      signal.removeEventListener("abort", stop);
    }
    if (engine.status === "completed")
      result = {
        event: "completed",
        output: path.join(engine.savePath, engine.filename),
        downloadedBytes: engine.downloadedSize,
      };
    else if (engine.status === "paused" && !failure)
      result = {
        event: "paused",
        output: workspace.destination,
        downloadedBytes: engine.downloadedSize,
      };
    else throw transferError(failure);
  } finally {
    try {
      await unlock();
    } catch {
      if (result && result.event !== "inspection") result.cleanupPending = true;
      else
        throw new CliError(
          "LOCK_CLEANUP_FAILED",
          "The CLI could not remove its destination lock.",
        );
    }
  }
  return result;
}

module.exports = { runDownload };
