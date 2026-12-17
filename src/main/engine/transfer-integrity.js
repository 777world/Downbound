const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { syncDirectory } = require("./durable-partials");

const MAX_FILE_CONNECTIONS = 64;
const MAX_FILE_SEGMENTS = MAX_FILE_CONNECTIONS * 2;
const MAX_CONCURRENT_DOWNLOADS = 12;

function strongETag(value) {
  return typeof value === "string" && /^"[^"\x00-\x20\x7f]*"$/.test(value)
    ? value
    : null;
}

function representationChecksum(headers, status) {
  const custom = headers["x-checksum-sha256"];
  if (typeof custom === "string" && /^[a-f0-9]{64}$/i.test(custom.trim()))
    return custom.trim().toLowerCase();
  // Content-Digest on a 206 covers the response content, not the whole file.
  const encoded = /(?:^|,)\s*sha-256=:([a-z0-9+/]{43}=):\s*(?=,|$)/i.exec(
    headers["repr-digest"] ||
      (status === 200 ? headers["content-digest"] : "") ||
      "",
  )?.[1];
  return encoded ? Buffer.from(encoded, "base64").toString("hex") : null;
}

function validateRepresentation(
  response,
  { etag, sha256, responseChecksum = false },
) {
  const returnedETag = strongETag(response.headers.etag);
  const returnedChecksum = representationChecksum(
    response.headers,
    response.statusCode,
  );
  const etagMatches = Boolean(etag && returnedETag === etag);
  const checksumMatches = Boolean(
    responseChecksum && sha256 && returnedChecksum === sha256,
  );
  if (
    (etag && returnedETag && etag !== returnedETag) ||
    (sha256 && returnedChecksum && sha256 !== returnedChecksum) ||
    ((etag || responseChecksum) && !etagMatches && !checksumMatches)
  ) {
    response.destroy();
    const error = new Error(
      "The server changed the file or did not confirm its identity. The transfer must be checked again.",
    );
    error.code = "SOURCE_CHANGED";
    error.retryable = true;
    throw error;
  }
}

async function verifyChecksum(file, expected, signal) {
  if (!expected) return;
  const checkAbort = () => {
    if (signal?.aborted) {
      throw Object.assign(new Error("The operation was aborted", {
        cause: signal.reason,
      }), { name: "AbortError", code: "ABORT_ERR" });
    }
  };
  checkAbort();
  const hash = createHash("sha256");
  const handle = await fs.open(file, "r");
  try {
    checkAbort();
    // One reusable buffer per verification instead of allocating a fresh
    // stream chunk for every MiB. Never hash bytes outside the completed read.
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      checkAbort();
      if (!bytesRead) break;
      hash.update(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  checkAbort();
  if (hash.digest("hex") !== expected) {
    const error = new Error(
      "The downloaded file does not match the server's SHA-256 checksum.",
    );
    error.code = "CHECKSUM_MISMATCH";
    throw error;
  }
}

function sameIdentity(a, b) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino;
}

function changedFile(code) {
  return Object.assign(new Error(
    code === "SOURCE_CHANGED"
      ? "The verified source changed while the file was being published."
      : "The destination changed while the file was being published.",
  ), { code });
}

async function removeCreatedFile(target, identity) {
  let current;
  try {
    current = await fs.lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  // Never follow a replacement symlink or delete an unidentified entry.
  if (sameIdentity(current, identity)) await fs.unlink(target);
}

async function copyExclusive(source, target, expected, onProgress) {
  let input, output, identity, failure;
  try {
    input = await fs.open(source, "r");
    const before = await input.stat();
    if (!sameIdentity(before, expected) || before.size !== expected.size ||
        before.mtimeMs !== expected.mtimeMs)
      throw changedFile("SOURCE_CHANGED");
    output = await fs.open(target, "wx", before.mode & 0o777);
    identity = await output.stat();
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let copied = 0;
    while (copied < before.size) {
      const { bytesRead } = await input.read(buffer, 0,
        Math.min(buffer.length, before.size - copied), null);
      if (!bytesRead) throw changedFile("SOURCE_CHANGED");
      let written = 0;
      while (written < bytesRead) {
        const { bytesWritten } = await output.write(buffer, written, bytesRead - written, null);
        if (!bytesWritten) throw new Error("The destination stopped accepting data.");
        written += bytesWritten;
      }
      copied += bytesRead;
      onProgress?.(copied, before.size);
    }
    const after = await input.stat();
    const currentSource = await fs.lstat(source);
    if (!sameIdentity(before, after) || !sameIdentity(before, currentSource) ||
        after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs ||
        currentSource.size !== after.size || currentSource.mtimeMs !== after.mtimeMs)
      throw changedFile("SOURCE_CHANGED");
    // Flush the actual exclusively-created handle, never reopen a pathname.
    await output.sync();
    if (!sameIdentity(await fs.lstat(target), identity))
      throw changedFile("OUTPUT_CHANGED");
  } catch (error) {
    failure = error;
  } finally {
    for (const handle of [output, input]) {
      if (!handle) continue;
      try { await handle.close(); }
      catch (error) { failure ||= error; }
    }
  }

  if (failure) {
    if (identity) {
      try {
        await removeCreatedFile(target, identity);
      } catch (cleanupError) {
        throw new AggregateError(
          [failure, cleanupError],
          "The file copy failed and its incomplete output could not be removed.",
          { cause: failure },
        );
      }
    }
    throw failure;
  }
}

async function publishFile(source, target, _jobId, { copy = false, onProgress } = {}) {
  const destination = path.dirname(target);
  const expected = await fs.lstat(source);
  if (!expected.isFile())
    throw Object.assign(new Error("Only regular verified files can be published."), { code: "UNSAFE_SOURCE" });
  if (!copy) {
    let linked = false;
    try {
      await fs.link(source, target);
      linked = true;
    } catch (error) {
      if (
        !["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "EACCES"].includes(
          error.code,
        )
      )
        throw error;
    }
    if (linked) {
      const current = await fs.lstat(target);
      if (!sameIdentity(expected, current) || current.size !== expected.size ||
          current.mtimeMs !== expected.mtimeMs) {
        await removeCreatedFile(target, expected);
        throw changedFile("SOURCE_CHANGED");
      }
      onProgress?.(expected.size, expected.size);
      await syncDirectory(destination);
      return;
    }
  }

  // Some Windows policies and removable filesystems deny hard links. An
  // exclusive create keeps a concurrent destination from being overwritten.
  await copyExclusive(source, target, expected, onProgress);
  await syncDirectory(destination);
}

// Node reports the same device identifier for paths on one volume. The
// media engine uses this to avoid a redundant full-file flush when the
// publish step must copy across volumes anyway (the copy flushes its own
// output handle before the file becomes visible).
async function sameVolume(a, b) {
  try {
    const [left, right] = await Promise.all([
      fs.stat(path.dirname(a)),
      fs.stat(path.dirname(b)),
    ]);
    return left.dev === right.dev;
  } catch {
    return false;
  }
}

module.exports = {
  MAX_FILE_CONNECTIONS,
  MAX_FILE_SEGMENTS,
  MAX_CONCURRENT_DOWNLOADS,
  strongETag,
  representationChecksum,
  validateRepresentation,
  verifyChecksum,
  publishFile,
  sameVolume,
};
