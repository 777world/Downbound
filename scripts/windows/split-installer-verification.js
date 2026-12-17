"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const MAX_INSTALLER_BYTES = 160_000_000;
const PINNED_DECODER_SHA256 = "223B873C50380FE9A39F1A22B6ABF8D46DB506E1C08D08312902F6F3CD1F7AC3";
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex").toUpperCase();

function fail(message) { throw new Error("Split installer: " + message); }
function bounds(bytes, offset, length, label) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
      offset < 0 || length < 0 || offset > bytes.length || length > bytes.length - offset)
    fail(label + " is outside the PE file");
}
function u16(bytes, offset) { bounds(bytes, offset, 2, "word"); return bytes.readUInt16LE(offset); }
function u32(bytes, offset) { bounds(bytes, offset, 4, "dword"); return bytes.readUInt32LE(offset); }

// Read numeric RT_RCDATA entries directly from the on-disk PE, without
// loading the installer as executable code or trusting the build manifest.
function readSplitResources(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 64 || bytes.toString("ascii", 0, 2) !== "MZ")
    fail("missing DOS header");
  const pe = u32(bytes, 0x3c);
  bounds(bytes, pe, 24, "PE header");
  if (bytes.toString("ascii", pe, pe + 4) !== "PE\0\0" || u16(bytes, pe + 4) !== 0x8664)
    fail("expected an x64 PE launcher");
  const count = u16(bytes, pe + 6);
  const optionalSize = u16(bytes, pe + 20);
  const optional = pe + 24;
  bounds(bytes, optional, optionalSize, "optional header");
  if (!count || count > 96 || optionalSize < 136 || u16(bytes, optional) !== 0x20b ||
      u32(bytes, optional + 108) < 3)
    fail("missing PE32+ resource directory");
  const rva = u32(bytes, optional + 128);
  const size = u32(bytes, optional + 132);
  if (!rva || size < 16) fail("missing resource table");
  const table = optional + optionalSize;
  bounds(bytes, table, count * 40, "section table");
  const sections = Array.from({length: count}, (_, i) => {
    const start = table + 40 * i;
    return { rva: u32(bytes, start + 12), size: u32(bytes, start + 16), offset: u32(bytes, start + 20) };
  });
  function map(address, length) {
    const matches = sections.filter(s => address >= s.rva &&
      address - s.rva <= s.size && length <= s.size - (address - s.rva));
    if (matches.length !== 1) fail("resource RVA has no unique complete raw section");
    const offset = matches[0].offset + address - matches[0].rva;
    bounds(bytes, offset, length, "resource");
    return offset;
  }
  const base = map(rva, size);
  function relative(offset, length) {
    if (offset < 0 || length < 0 || offset > size || length > size - offset)
      fail("resource directory entry is outside the resource table");
    return base + offset;
  }
  function entries(offset) {
    const at = relative(offset, 16);
    const names = u16(bytes, at + 12);
    const ids = u16(bytes, at + 14);
    const total = names + ids;
    const first = relative(offset + 16, total * 8);
    return Array.from({length: total}, (_, i) => {
      const name = u32(bytes, first + i * 8);
      const target = u32(bytes, first + i * 8 + 4);
      return { id: name & 0x7fffffff, numeric: !(name & 0x80000000),
        directory: Boolean(target & 0x80000000), offset: target & 0x7fffffff };
    });
  }
  function directory(offset, id) {
    const matches = entries(offset).filter(e => e.numeric && e.id === id);
    if (matches.length !== 1 || !matches[0].directory) fail("missing or ambiguous resource directory " + id);
    return matches[0].offset;
  }
  const raw = directory(0, 10);
  const result = {};
  for (const id of [101, 102, 103, 104, 105]) {
    const language = entries(directory(raw, id));
    if (language.length !== 1 || !language[0].numeric || language[0].directory)
      fail("missing or ambiguous language for resource " + id);
    const data = relative(language[0].offset, 16);
    const address = u32(bytes, data);
    const length = u32(bytes, data + 4);
    if (!length || address < rva || address - rva > size || length > size - (address - rva))
      fail("invalid payload bounds for resource " + id);
    const offset = map(address, length);
    result[id] = { offset, bytes: bytes.subarray(offset, offset + length) };
  }
  const spans = Object.values(result).sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i - 1].offset + spans[i - 1].bytes.length > spans[i].offset)
      fail("embedded payloads overlap");
  }
  return result;
}

function verifyResourceManifest(bytes, evidence, {localTestSize=false}={}) {
  const sizeLimit=localTestSize?173_015_040:MAX_INSTALLER_BYTES;
  if (evidence.format !== "split-resource-launcher" || evidence.wrapped !== true ||
      evidence.targetBytes !== sizeLimit || bytes.length >= sizeLimit ||
      evidence.fileBytes !== bytes.length || evidence.logicalEnd !== bytes.length ||
      evidence.marginBytes !== sizeLimit - bytes.length)
    fail("invalid installer size or manifest");
  if (hash(bytes) !== evidence.finalSha256) fail("launcher SHA-256 mismatch");
  const resources = readSplitResources(bytes);
  for (const [id, name, lengthKey, hashKey] of [
    [101, "shell archive", "shellArchiveBytes", "shellArchiveSha256"],
    [102, "NSIS engine", "engineBytes", "engineSha256"],
    [103, "decoder", "decoderBytes", "decoderSha256"],
  ]) {
    const payload = resources[id].bytes;
    if (payload.length !== evidence[lengthKey] || hash(payload) !== evidence[hashKey])
      fail(name + " size or SHA-256 mismatch");
  }
  if (hash(resources[103].bytes) !== PINNED_DECODER_SHA256) fail("decoder does not match the independent pin");
  if (resources[102].bytes.toString("ascii", 0, 2) !== "MZ") fail("invalid NSIS engine header");
  if (resources[101].bytes.subarray(0, 6).toString("hex") !== "377abcaf271c") fail("invalid 7z archive header");
  return resources;
}

function verifySplitInstaller({installerPath, shellPath, evidence, localTestSize=false}) {
  const sizeLimit=localTestSize?173_015_040:MAX_INSTALLER_BYTES;
  const stat = fs.statSync(installerPath);
  if (!stat.isFile() || stat.size >= sizeLimit) fail("installer exceeds size limit");
  const resources = verifyResourceManifest(fs.readFileSync(installerPath), evidence, {localTestSize});
  const shell = fs.readFileSync(shellPath);
  if (shell.length !== evidence.shellBytes || hash(shell) !== evidence.shellSha256)
    fail("standalone WPF shell SHA-256 or size mismatch");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "downbound-split-verify-"));
  try {
    const decoder = path.join(scratch, "7za.exe");
    const archive = path.join(scratch, "shell.7z");
    fs.writeFileSync(decoder, resources[103].bytes, {flag: "wx"});
    fs.writeFileSync(archive, resources[101].bytes, {flag: "wx"});
    // Only execute the independently hash-pinned 7-Zip decoder. Never execute
    // the installer or the extracted shell as part of this static check.
    if (hash(fs.readFileSync(decoder)) !== PINNED_DECODER_SHA256) fail("staged decoder changed");
    // Extract only the named member to stdout: archive paths cannot create files
    // outside staging. Bound decompression output by the verified shell size.
    const result = spawnSync(decoder, ["x", "-so", "-bd", "-bsp0", archive, "Downbound.Setup.exe"],
      {cwd: scratch, windowsHide: true, timeout: 300000, maxBuffer: shell.length + 1});
    if (result.error || result.status !== 0 || !Buffer.isBuffer(result.stdout))
      fail("shell archive extraction failed");
    const extracted = result.stdout;
    if (extracted.length !== evidence.shellBytes || hash(extracted) !== evidence.shellSha256 ||
        !extracted.equals(shell)) fail("embedded WPF shell differs from verified standalone shell");
    return { ...evidence, embeddedResourcesVerified: true, shellArchiveExtractedAndVerified: true,
      resourceOffsets: Object.fromEntries(Object.entries(resources).map(([id, value]) => [id, value.offset])) };
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

module.exports = { MAX_INSTALLER_BYTES, PINNED_DECODER_SHA256, readSplitResources, verifyResourceManifest, verifySplitInstaller };
