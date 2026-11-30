const fs = require("node:fs/promises");
const { createReadStream, createWriteStream } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createInflateRaw } = require("node:zlib");

const LIMITS = Object.freeze({
  entries: 10_000,
  centralDirectoryBytes: 64 * 1024 * 1024,
  fileBytes: 8 * 1024 ** 3,
  totalBytes: 20 * 1024 ** 3,
  compressionRatio: 1_000,
});
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  crcTable[index] = value >>> 0;
}

function crc32Update(crc, buffer) {
  let value = crc;
  for (const byte of buffer)
    value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

async function readExact(handle, length, position) {
  if (!Number.isSafeInteger(length) || length < 0)
    throw new Error("The ZIP archive contains an invalid record length.");
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const result = await handle.read(buffer, offset, length - offset, position + offset);
    if (!result.bytesRead) throw new Error("The ZIP archive is truncated or corrupt.");
    offset += result.bytesRead;
  }
  return buffer;
}

function findEndRecord(buffer) {
  for (let offset = buffer.length - 22; offset >= 0; offset--) {
    if (buffer.readUInt32LE(offset) !== EOCD) continue;
    if (offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length)
      return offset;
  }
  throw new Error("This file is not a supported ZIP archive.");
}

function decodeName(buffer, utf8) {
  try {
    return utf8
      ? new TextDecoder("utf-8", { fatal: true }).decode(buffer)
      : buffer.toString("latin1");
  } catch {
    throw new Error("The ZIP archive contains an invalid filename encoding.");
  }
}

// Windows also reserves superscript COM/LPT device digits and console aliases.
function isReservedDeviceName(name) {
  return /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i.test(name);
}

function safeSegments(rawName) {
  if (
    typeof rawName !== "string" ||
    !rawName ||
    rawName.length > 1024 ||
    rawName.includes("\0") ||
    rawName.includes("\\") ||
    rawName.startsWith("/") ||
    /^[a-z]:/i.test(rawName)
  )
    throw new Error("The archive contains an unsafe file path.");
  const directory = rawName.endsWith("/");
  const segments = rawName.split("/");
  if (directory) segments.pop();
  if (!segments.length) return { directory: true, segments: [] };
  for (const segment of segments) {
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.length > 240 ||
      /[<>:"|?*\x00-\x1f]/.test(segment) ||
      /[ .]$/.test(segment) ||
      isReservedDeviceName(segment)
    )
      throw new Error("The archive contains an unsafe or unsupported filename.");
  }
  return { directory, segments };
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

async function parseCentralDirectory(handle, stat) {
  if (stat.size < 22) throw new Error("The ZIP archive is too small to be valid.");
  const tailLength = Math.min(stat.size, 22 + 65_535);
  const tail = await readExact(handle, tailLength, stat.size - tailLength);
  const end = findEndRecord(tail);
  const endPosition = stat.size - tailLength + end;
  const disk = tail.readUInt16LE(end + 4);
  const centralDisk = tail.readUInt16LE(end + 6);
  const diskEntries = tail.readUInt16LE(end + 8);
  const totalEntries = tail.readUInt16LE(end + 10);
  const centralBytes = tail.readUInt32LE(end + 12);
  const centralOffset = tail.readUInt32LE(end + 16);

  if (
    disk !== 0 ||
    centralDisk !== 0 ||
    diskEntries !== totalEntries ||
    totalEntries === 0xffff ||
    centralBytes === 0xffffffff ||
    centralOffset === 0xffffffff
  )
    throw new Error("Multi-disk and ZIP64 archives are not supported yet.");
  if (totalEntries > LIMITS.entries)
    throw new Error("This archive contains more than " + LIMITS.entries.toLocaleString() + " entries.");
  if (centralBytes > LIMITS.centralDirectoryBytes || centralOffset + centralBytes > endPosition)
    throw new Error("The ZIP central directory is invalid or too large.");

  const central = await readExact(handle, centralBytes, centralOffset);
  const entries = [];
  const names = new Set();
  let cursor = 0;
  let totalBytes = 0;
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== CENTRAL)
      throw new Error("The ZIP central directory is corrupt.");
    const madeBy = central.readUInt16LE(cursor + 4);
    const flags = central.readUInt16LE(cursor + 8);
    const method = central.readUInt16LE(cursor + 10);
    const crc = central.readUInt32LE(cursor + 16);
    const compressedSize = central.readUInt32LE(cursor + 20);
    const uncompressedSize = central.readUInt32LE(cursor + 24);
    const nameLength = central.readUInt16LE(cursor + 28);
    const extraLength = central.readUInt16LE(cursor + 30);
    const commentLength = central.readUInt16LE(cursor + 32);
    const diskStart = central.readUInt16LE(cursor + 34);
    const externalAttributes = central.readUInt32LE(cursor + 38);
    const localOffset = central.readUInt32LE(cursor + 42);
    const recordLength = 46 + nameLength + extraLength + commentLength;
    if (cursor + recordLength > central.length)
      throw new Error("The ZIP central directory is truncated.");
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff ||
      diskStart !== 0
    )
      throw new Error("ZIP64 and split-volume entries are not supported yet.");
    if (flags & (1 | 0x40))
      throw new Error("Password-protected ZIP entries are not supported yet.");
    if (![0, 8].includes(method))
      throw new Error("ZIP compression method " + method + " is not supported.");
    if (uncompressedSize > LIMITS.fileBytes)
      throw new Error("An archive entry exceeds the 8 GiB extraction limit.");
    totalBytes += uncompressedSize;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > LIMITS.totalBytes)
      throw new Error("The archive exceeds the 20 GiB total extraction limit.");
    if (
      uncompressedSize > 0 &&
      (compressedSize === 0 || uncompressedSize / compressedSize > LIMITS.compressionRatio)
    )
      throw new Error("The archive contains an entry with an unsafe compression ratio.");

    const nameBytes = central.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decodeName(nameBytes, Boolean(flags & 0x800));
    const safe = safeSegments(name);
    const platform = madeBy >>> 8;
    const unixMode = externalAttributes >>> 16;
    const unixType = unixMode & 0o170000;
    if (platform === 3 && unixType === 0o120000)
      throw new Error("Symbolic links are not extracted for security reasons.");
    if (platform === 3 && unixType && ![0o040000, 0o100000].includes(unixType))
      throw new Error("The archive contains a special file that cannot be extracted safely.");
    const isDirectory = safe.directory ||
      (platform === 3 && unixType === 0o040000) ||
      Boolean(externalAttributes & 0x10);

    if (safe.segments.length) {
      const normalized = safe.segments.join("/").normalize("NFC").toLocaleLowerCase("en-US");
      if (names.has(normalized))
        throw new Error("The archive contains duplicate filenames that would collide on Windows.");
      names.add(normalized);
    }

    if (!isDirectory && safe.segments.length) {
      const local = await readExact(handle, 30, localOffset);
      if (local.readUInt32LE(0) !== LOCAL)
        throw new Error("The ZIP local file header is corrupt.");
      const localFlags = local.readUInt16LE(6);
      const localMethod = local.readUInt16LE(8);
      const localNameLength = local.readUInt16LE(26);
      const localExtraLength = local.readUInt16LE(28);
      if ((localFlags & (1 | 0x40)) || localMethod !== method)
        throw new Error("The ZIP local header does not match its central directory.");
      const localName = await readExact(handle, localNameLength, localOffset + 30);
      if (decodeName(localName, Boolean(localFlags & 0x800)) !== name)
        throw new Error("The ZIP local filename does not match its directory entry.");
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataOffset + compressedSize;
      if (dataOffset < 30 || dataEnd > centralOffset || dataEnd > stat.size)
        throw new Error("The ZIP entry data extends outside the archive's data area.");
      entries.push({
        name,
        segments: safe.segments,
        method,
        crc,
        compressedSize,
        uncompressedSize,
        dataOffset,
      });
    }
    cursor += recordLength;
  }
  if (cursor !== central.length)
    throw new Error("The ZIP central directory contains unexpected trailing data.");
  if (!entries.length) throw new Error("This ZIP archive contains no extractable files.");
  return { entries, totalBytes };
}

function createVerifier(expectedSize, expectedCrc) {
  let bytes = 0;
  let crc = 0xffffffff;
  return new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > expectedSize) {
        callback(new Error("An archive entry expanded beyond its declared size."));
        return;
      }
      crc = crc32Update(crc, chunk);
      callback(null, chunk);
    },
    flush(callback) {
      if (bytes !== expectedSize) {
        callback(new Error("An archive entry did not match its declared uncompressed size."));
        return;
      }
      if (((crc ^ 0xffffffff) >>> 0) !== expectedCrc) {
        callback(new Error("An archive entry failed its CRC-32 integrity check."));
        return;
      }
      callback();
    },
  });
}

async function assertNoSymlinkParents(root, directory) {
  if (!inside(root, directory))
    throw new Error("The extraction path escaped its temporary folder.");
  const relative = path.relative(root, directory);
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error("A non-directory or symbolic link blocks safe archive extraction.");
  }
}

function archiveFolderName(archivePath) {
  let name = path.basename(archivePath, path.extname(archivePath))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[ .]+$/g, "")
    .slice(0, 100);
  if (!name || isReservedDeviceName(name))
    name = "Extracted archive";
  return name;
}

async function chooseOutputDirectory(parent, base) {
  for (let index = 1; index <= 1000; index++) {
    const name = index === 1 ? base : base + " (" + index + ")";
    const candidate = path.join(parent, name);
    try {
      await fs.access(candidate);
    } catch (error) {
      if (error.code === "ENOENT") return candidate;
      throw error;
    }
  }
  throw new Error("Could not find an unused extraction folder name.");
}

async function extractZipArchive(archivePath, parentDirectory, { signal, onProgress = () => {} } = {}) {
  if (typeof archivePath !== "string" || typeof parentDirectory !== "string")
    throw new Error("Choose a ZIP file and an extraction folder.");
  const original = await fs.lstat(archivePath);
  if (!original.isFile() || original.isSymbolicLink())
    throw new Error("Choose a regular ZIP archive file.");
  const archive = await fs.realpath(archivePath);
  if (path.extname(archive).toLowerCase() !== ".zip")
    throw new Error("Only ZIP archives can be extracted by this version.");
  await fs.mkdir(parentDirectory, { recursive: true });
  const parent = await fs.realpath(parentDirectory);
  const handle = await fs.open(archive, "r");
  let temporary;
  try {
    const parsed = await parseCentralDirectory(handle, await handle.stat());
    const base = archiveFolderName(archive);
    const output = await chooseOutputDirectory(parent, base);
    temporary = path.join(parent, "." + base + ".extracting-" + randomUUID());
    await fs.mkdir(temporary, { recursive: false, mode: 0o700 });
    let completed = 0;
    let extractedBytes = 0;
    for (const entry of parsed.entries) {
      signal?.throwIfAborted();
      const target = path.resolve(temporary, ...entry.segments);
      if (!inside(temporary, target) || target === temporary)
        throw new Error("The archive contains a path outside the extraction folder.");
      const directory = path.dirname(target);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await assertNoSymlinkParents(temporary, directory);
      const verifier = createVerifier(entry.uncompressedSize, entry.crc);
      const source = entry.compressedSize
        ? createReadStream(archive, {
            start: entry.dataOffset,
            end: entry.dataOffset + entry.compressedSize - 1,
          })
        : Readable.from([]);
      const outputStream = createWriteStream(target, { flags: "wx", mode: 0o600 });
      try {
        if (entry.method === 8)
          await pipeline(source, createInflateRaw(), verifier, outputStream, { signal });
        else await pipeline(source, verifier, outputStream, { signal });
      } catch (error) {
        await fs.rm(target, { force: true }).catch(() => {});
        throw error;
      }
      completed++;
      extractedBytes += entry.uncompressedSize;
      onProgress({
        completed,
        total: parsed.entries.length,
        filename: entry.name,
        extractedBytes,
        totalBytes: parsed.totalBytes,
      });
    }
    await fs.rename(temporary, output);
    temporary = null;
    return {
      destination: output,
      extractedFiles: completed,
      extractedBytes,
    };
  } finally {
    await handle.close().catch(() => {});
    if (temporary)
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { extractZipArchive, parseCentralDirectory, safeSegments, LIMITS };
