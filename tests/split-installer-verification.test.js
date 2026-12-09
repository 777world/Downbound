"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {readSplitResources, verifyResourceManifest, MAX_INSTALLER_BYTES} = require("../scripts/windows/split-installer-verification");
const hash = b => crypto.createHash("sha256").update(b).digest("hex").toUpperCase();

function fixture() {
  const bytes = Buffer.alloc(0x600);
  const pe = 0x80, optional = pe + 24, base = 0x200, rva = 0x1000;
  bytes.write("MZ");
  bytes.writeUInt32LE(pe, 0x3c);
  bytes.write("PE\0\0", pe);
  bytes.writeUInt16LE(0x8664, pe + 4);
  bytes.writeUInt16LE(1, pe + 6);
  bytes.writeUInt16LE(0xf0, pe + 20);
  bytes.writeUInt16LE(0x20b, optional);
  bytes.writeUInt32LE(16, optional + 108);
  bytes.writeUInt32LE(rva, optional + 128);
  bytes.writeUInt32LE(0x400, optional + 132);
  const section = optional + 0xf0;
  bytes.write(".rsrc", section);
  bytes.writeUInt32LE(0x400, section + 8);
  bytes.writeUInt32LE(rva, section + 12);
  bytes.writeUInt32LE(0x400, section + 16);
  bytes.writeUInt32LE(base, section + 20);
  function dir(at, rows) {
    bytes.writeUInt16LE(rows.length, base + at + 14);
    rows.forEach(([id, offset, child], i) => {
      const entry = base + at + 16 + i * 8;
      bytes.writeUInt32LE(id, entry);
      bytes.writeUInt32LE(child ? 0x80000000 + offset : offset, entry + 4);
    });
  }
  dir(0, [[10, 24, true]]);
  dir(24, [101, 102, 103, 104, 105].map((id, i) => [id, 80 + 24 * i, true]));
  const payloads = [
    Buffer.from("377abcaf271c0000", "hex"), Buffer.from("MZ-engine"),
    Buffer.from("MZ-decoder"), Buffer.from("license"), Buffer.from("copying")
  ];
  payloads.forEach((payload, i) => {
    const entry = 200 + i * 16, offset = 288 + i * 32;
    dir(80 + 24 * i, [[1033, entry, false]]);
    bytes.writeUInt32LE(rva + offset, base + entry);
    bytes.writeUInt32LE(payload.length, base + entry + 4);
    payload.copy(bytes, base + offset);
  });
  const evidence = {
    format: "split-resource-launcher", wrapped: true, fileBytes: bytes.length,
    logicalEnd: bytes.length, targetBytes: MAX_INSTALLER_BYTES,
    marginBytes: MAX_INSTALLER_BYTES - bytes.length, finalSha256: hash(bytes),
    shellArchiveBytes: payloads[0].length, shellArchiveSha256: hash(payloads[0]),
    engineBytes: payloads[1].length, engineSha256: hash(payloads[1]),
    decoderBytes: payloads[2].length, decoderSha256: hash(payloads[2])
  };
  return {bytes, payloads, evidence};
}

test("split PE reader returns the actual embedded resource bytes and offsets", () => {
  const {bytes, payloads} = fixture();
  const resources = readSplitResources(bytes);
  payloads.forEach((payload, i) => {
    assert.deepEqual(resources[101 + i].bytes, payload);
    assert.equal(resources[101 + i].offset, 0x200 + 288 + i * 32);
  });
});

test("split PE reader rejects missing, ambiguous, truncated and overlapping resources", () => {
  const missing = fixture().bytes;
  missing.writeUInt32LE(106, 0x200 + 24 + 16);
  assert.throws(() => readSplitResources(missing), /missing or ambiguous resource directory 101/);
  const ambiguous = fixture().bytes;
  ambiguous.writeUInt32LE(101, 0x200 + 24 + 16 + 8);
  assert.throws(() => readSplitResources(ambiguous), /missing or ambiguous resource directory 101/);
  const outside = fixture().bytes;
  outside.writeUInt32LE(0xffffffff, 0x200 + 200 + 4);
  assert.throws(() => readSplitResources(outside), /invalid payload bounds/);
  const overlap = fixture().bytes;
  overlap.writeUInt32LE(0x1000 + 288, 0x200 + 216);
  assert.throws(() => readSplitResources(overlap), /overlap/);
  assert.throws(() => readSplitResources(fixture().bytes.subarray(0, 0x300)), /outside the PE file/);
});

test("split verifier rejects tampering even if the launcher hash is replaced in the manifest", () => {
  const {bytes, evidence} = fixture();
  bytes[0x200 + 320 + 3] ^= 1;
  assert.throws(() => verifyResourceManifest(bytes, evidence), /launcher SHA-256 mismatch/);
  assert.throws(() => verifyResourceManifest(bytes, {...evidence, finalSha256: hash(bytes)}), /NSIS engine size or SHA-256 mismatch/);
});

test("split verifier rejects a forged size limit and an independently untrusted decoder", () => {
  const {bytes, evidence} = fixture();
  assert.throws(() => verifyResourceManifest(bytes, {...evidence, targetBytes: 200_000_000}), /invalid installer size or manifest/);
  assert.throws(() => verifyResourceManifest(bytes, evidence), /independent pin/);
});
