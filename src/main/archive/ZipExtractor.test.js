const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { deflateRawSync } = require("node:zlib");
const { extractZipArchive, safeSegments } = require("./ZipExtractor");

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  crcTable[index] = value >>> 0;
}
function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer)
    value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data || "");
    const method = entry.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const checksum = entry.crc === undefined ? crc32(data) : entry.crc;
    const flags = entry.flags || 0;
    const madeBy = entry.madeBy ?? ((3 << 8) | 20);
    const external = (entry.external ?? (0o100644 << 16)) >>> 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    locals.push(local, compressed);
    const record = Buffer.alloc(46 + name.length);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(madeBy, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(compressed.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(0, 30);
    record.writeUInt16LE(0, 32);
    record.writeUInt16LE(0, 34);
    record.writeUInt32LE(external, 38);
    record.writeUInt32LE(offset, 42);
    name.copy(record, 46);
    central.push(record);
    offset += local.length + compressed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}
async function fixture(t, bytes) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-zip-"));
  const archive = path.join(root, "sample.zip");
  const destination = path.join(root, "output");
  await fs.mkdir(destination);
  await fs.writeFile(archive, bytes);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, archive, destination };
}

test("extracts stored and deflated files with integrity checks", async (t) => {
  const { archive, destination } = await fixture(t, zip([
    { name: "photos/one.txt", data: "first file", method: 0 },
    { name: "photos/two.txt", data: "second file", method: 8 },
    { name: "empty.txt", data: "", method: 8 },
  ]));
  const progress = [];
  const result = await extractZipArchive(archive, destination, {
    onProgress: (value) => progress.push(value),
  });
  assert.equal(result.extractedFiles, 3);
  assert.equal(result.extractedBytes, 21);
  assert.equal(await fs.readFile(path.join(result.destination, "photos/one.txt"), "utf8"), "first file");
  assert.equal(await fs.readFile(path.join(result.destination, "photos/two.txt"), "utf8"), "second file");
  assert.equal(await fs.readFile(path.join(result.destination, "empty.txt"), "utf8"), "");
  assert.equal(progress.length, 3);
});

test("does not overwrite an existing extraction folder", async (t) => {
  const { archive, destination } = await fixture(t, zip([{ name: "a.txt", data: "safe" }]));
  await fs.mkdir(path.join(destination, "sample"));
  await fs.writeFile(path.join(destination, "sample", "keep.txt"), "keep");
  const result = await extractZipArchive(archive, destination);
  assert.match(result.destination, /sample \(2\)$/);
  assert.equal(await fs.readFile(path.join(destination, "sample", "keep.txt"), "utf8"), "keep");
});

test("rejects unsafe Windows and traversal paths", () => {
  for (const name of [
    "../escape.txt",
    "/root.txt",
    "C:/escape.txt",
    "folder\\..\\escape.txt",
    "folder/CON.txt",
    "folder/file.txt:stream",
    "folder/trailing. ",
  ])
    assert.throws(() => safeSegments(name), /unsafe|unsupported/i, name);
});

test("rejects traversal before creating any output", async (t) => {
  const { archive, destination, root } = await fixture(t, zip([{ name: "../escape.txt", data: "bad" }]));
  await assert.rejects(extractZipArchive(archive, destination), /unsafe/i);
  await assert.rejects(fs.access(path.join(root, "escape.txt")), { code: "ENOENT" });
  assert.deepEqual(await fs.readdir(destination), []);
});

test("rejects symbolic links, encryption, unsupported methods and invalid CRCs", async (t) => {
  const cases = [
    [zip([{ name: "link", data: "target", external: (0o120777 << 16) >>> 0 }]), /symbolic link/i],
    [zip([{ name: "secret.txt", data: "secret", flags: 1 }]), /password-protected/i],
    [zip([{ name: "file.txt", data: "content", method: 12 }]), /compression method/i],
    [zip([{ name: "broken.txt", data: "content", crc: 0x12345678 }]), /CRC-32/i],
  ];
  for (const [bytes, pattern] of cases) {
    const { archive, destination } = await fixture(t, bytes);
    await assert.rejects(extractZipArchive(archive, destination), pattern);
    assert.deepEqual(await fs.readdir(destination), []);
  }
});

test("rejects case-insensitive duplicate paths", async (t) => {
  const { archive, destination } = await fixture(t, zip([
    { name: "Image.jpg", data: "one" },
    { name: "image.JPG", data: "two" },
  ]));
  await assert.rejects(extractZipArchive(archive, destination), /duplicate filenames/i);
  assert.deepEqual(await fs.readdir(destination), []);
});

test("cancellation removes the temporary extraction folder", async (t) => {
  const { archive, destination } = await fixture(t, zip([
    { name: "one.txt", data: "one" },
    { name: "two.txt", data: "two" },
  ]));
  const controller = new AbortController();
  await assert.rejects(
    extractZipArchive(archive, destination, {
      signal: controller.signal,
      onProgress() { controller.abort(); },
    }),
    /abort/i,
  );
  assert.deepEqual(await fs.readdir(destination), []);
});

 test("rejects additional Windows reserved device names before extraction", async (t) => {
  for (const name of ["COM\u00b9.txt","LPT\u00b2.txt","folder/COM\u00b3.txt","CONIN$","CONOUT$.txt","CON .txt"])
    assert.throws(() => safeSegments(name), /unsafe|unsupported/i, name);
  assert.deepEqual(safeSegments("COM10.txt").segments,["COM10.txt"]);
  assert.deepEqual(safeSegments("LPT\u2074.txt").segments,["LPT\u2074.txt"]);
  const {archive,destination}=await fixture(t,zip([{name:"folder/LPT\u00b3.txt",data:"fixture",flags:0x800}]));
  await assert.rejects(extractZipArchive(archive,destination),/unsafe|unsupported/i);
  assert.deepEqual(await fs.readdir(destination),[]);
});
