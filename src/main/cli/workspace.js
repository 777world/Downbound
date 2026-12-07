"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { sanitizeFilename } = require("../engine/utils");
const { STATE_VERSION } = require("../engine/durable-partials");
const { MAX_FILE_SEGMENTS } = require("../engine/transfer-integrity");
const { CliError } = require("./arguments");

const WORK_PREFIX = ".downbound-cli-";
const MAX_CHECKPOINT_SIZE = 128 * 1024;
/** @typedef {{id:string,folder:string,filename:string,destination:string,work:string,lock:string,state:string}} Workspace */

/** @param {unknown} error @param {string[]} values */
function hasCode(error, ...values) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    values.includes(error.code)
  );
}

/** @param {string} location */
async function statIfPresent(location) {
  try {
    return await fs.lstat(location);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    return null;
  }
}

/** @param {string} output @returns {Promise<Workspace>} */
async function resolveDestination(output) {
  const filename = path.basename(output);
  if (
    !filename ||
    /[/\\]$/u.test(output) ||
    sanitizeFilename(filename) !== filename ||
    /^(?:conin\$|conout\$|clock\$)(?:\.|$)/iu.test(filename)
  )
    throw new CliError(
      "INVALID_DESTINATION",
      "Choose a normal filename in an existing directory.",
      2,
    );
  let folder;
  try {
    folder = await fs.realpath(path.dirname(path.resolve(output)));
    if (!(await fs.stat(folder)).isDirectory()) throw new Error();
  } catch {
    throw new CliError(
      "INVALID_DESTINATION",
      "The destination directory must exist and be accessible.",
      2,
    );
  }
  const key = process.platform === "win32" ? filename.toLowerCase() : filename;
  const id = createHash("sha256").update(key).digest("hex").slice(0, 32);
  const work = path.join(folder, WORK_PREFIX + id);
  return {
    id,
    folder,
    filename,
    destination: path.join(folder, filename),
    work,
    lock: path.join(work, "writer.lock"),
    state: path.join(work, `.downbound-${id}.json`),
  };
}

/** @param {Workspace} workspace */
async function checkDirectory(workspace) {
  const existing = await statIfPresent(workspace.work);
  if (!existing) return false;
  if (!existing.isDirectory() || existing.isSymbolicLink())
    throw new CliError(
      "UNSAFE_WORKSPACE",
      "The download workspace must be a real directory.",
    );
  return true;
}

/** @param {Workspace} workspace */
async function readCheckpoint(workspace) {
  if (!(await checkDirectory(workspace))) return null;
  const state = await statIfPresent(workspace.state);
  if (!state) return null;
  const invalid = () =>
    new CliError(
      "INVALID_CHECKPOINT",
      "Downbound could not read a valid download checkpoint.",
    );
  if (!state.isFile() || state.size > MAX_CHECKPOINT_SIZE) throw invalid();
  /** @type {unknown} */
  let saved;
  try {
    saved = JSON.parse(await fs.readFile(workspace.state, "utf8"));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw invalid();
  }
  if (
    typeof saved !== "object" ||
    saved === null ||
    !("version" in saved) ||
    saved.version !== STATE_VERSION ||
    !("totalSize" in saved) ||
    typeof saved.totalSize !== "number" ||
    !Number.isSafeInteger(saved.totalSize) ||
    saved.totalSize < 0 ||
    !("offsets" in saved) ||
    !Array.isArray(saved.offsets) ||
    saved.offsets.length < 1 ||
    saved.offsets.length > MAX_FILE_SEGMENTS
  )
    throw invalid();
  let downloaded = 0;
  for (const offset of /** @type {unknown[]} */ (saved.offsets)) {
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw invalid();
    downloaded += offset;
  }
  if (
    !Number.isSafeInteger(downloaded) ||
    (downloaded > saved.totalSize && saved.totalSize !== 0)
  )
    throw invalid();
  return { downloadedBytes: downloaded, totalBytes: saved.totalSize };
}

/** @param {Workspace} workspace */
async function lockDestination(workspace) {
  /** @returns {Promise<import("node:fs/promises").FileHandle>} */
  const acquire = async () => {
    try {
      await fs.mkdir(workspace.work, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    await checkDirectory(workspace);
    try {
      return await fs.open(workspace.lock, "wx", 0o600);
    } catch (error) {
      if (hasCode(error, "EEXIST"))
        throw new CliError(
          "DESTINATION_BUSY",
          "Another CLI session owns this destination, or an interrupted process left its lock.",
        );
      throw error;
    }
  };
  const lock = await acquire().catch((error) => {
    // A just-completed writer may remove its empty workspace between mkdir and open.
    if (hasCode(error, "ENOENT")) return acquire();
    throw error;
  });
  try {
    await lock.writeFile(String(process.pid));
  } catch (error) {
    await lock.close();
    await fs.unlink(workspace.lock);
    throw error;
  }
  return async () => {
    await lock.close();
    await fs.unlink(workspace.lock);
    try {
      await fs.rmdir(workspace.work);
    } catch (error) {
      if (!hasCode(error, "ENOTEMPTY", "EEXIST", "ENOENT")) throw error;
    }
  };
}

module.exports = {
  resolveDestination,
  statIfPresent,
  readCheckpoint,
  lockDestination,
};
