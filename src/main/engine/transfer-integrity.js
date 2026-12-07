const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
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
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, {
    signal,
    highWaterMark: 1024 * 1024,
  }))
    hash.update(chunk);
  if (hash.digest("hex") !== expected) {
    const error = new Error(
      "The downloaded file does not match the server's SHA-256 checksum.",
    );
    error.code = "CHECKSUM_MISMATCH";
    throw error;
  }
}

async function removeCreatedFile(target, identity) {
  let current;
  try {
    current = await fs.stat(target);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (current.dev === identity.dev && current.ino === identity.ino)
    await fs.unlink(target);
}

async function copyExclusive(source, target) {
  const sourceStat = await fs.stat(source);
  let handle;
  let created = false;
  let identity;
  let failure;
  try {
    handle = await fs.open(target, "wx", sourceStat.mode & 0o777);
    created = true;
    identity = await handle.stat();
    await pipeline(
      createReadStream(source, { highWaterMark: 1024 * 1024 }),
      handle.createWriteStream({ autoClose: true, highWaterMark: 1024 * 1024 }),
    );
    const syncHandle = await fs.open(target, "r+");
    try {
      const current = await syncHandle.stat();
      if (current.dev !== identity.dev || current.ino !== identity.ino)
        throw Object.assign(
          new Error(
            "The destination changed while the file was being published.",
          ),
          { code: "OUTPUT_CHANGED" },
        );
      await syncHandle.sync();
    } finally {
      await syncHandle.close();
    }
  } catch (error) {
    failure = error;
  }

  if (handle && handle.fd !== -1) {
    try {
      await handle.close();
    } catch (error) {
      failure ||= error;
    }
  }

  if (failure) {
    if (created) {
      try {
        if (identity) await removeCreatedFile(target, identity);
        else await fs.rm(target, { force: true });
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

async function publishFile(source, target, _jobId, { copy = false } = {}) {
  const destination = path.dirname(target);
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
      await syncDirectory(destination);
      return;
    }
  }

  // Some Windows policies and removable filesystems deny hard links. An
  // exclusive create keeps a concurrent destination from being overwritten.
  await copyExclusive(source, target);
  await syncDirectory(destination);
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
};
