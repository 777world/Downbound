"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { NtExecutable, NtExecutableResource, Resource } = require("resedit");
function verifyBranding(exe, ico) {
  const source = fs.readFileSync(ico);
  assert.equal(source.readUInt16LE(2), 1, "Invalid source ICO");
  const count = source.readUInt16LE(4);
  assert.ok(count > 0, "Empty source ICO");
  const resources = NtExecutableResource.from(NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true })).entries;
  const groups = Resource.IconGroupEntry.fromEntries(resources);
  assert.ok(groups.length, "Executable has no icon group");
  // Verify the primary group, not merely an unused icon buried in the PE.
  const group = groups[0];
  assert.equal(group.icons.length, count, "Wrong executable icon frame count");
  for (let j = 0; j < count; j++) {
    const o = 6 + j * 16, size = source.readUInt32LE(o + 8), offset = source.readUInt32LE(o + 12);
    const frame = source.subarray(offset, offset + size);
    const entry = group.icons.find(x => x.width === source[o] && x.height === source[o + 1] && x.dataSize === size);
    assert.ok(entry && resources.some(x => x.type === 3 && x.id === entry.iconID && x.lang === group.lang && Buffer.from(x.bin).equals(frame)), "Downbound executable icon frame mismatch: " + j);
  }
  const strings = Resource.VersionInfo.fromEntries(resources).flatMap(v => v.getAllLanguagesForStringValues().map(l => v.getStringValues(l)));
  assert.ok(strings.some(v => v.ProductName === "Downbound" && /Downbound/i.test(v.FileDescription || "") && !/electron/i.test(v.OriginalFilename || "")), "Executable still has incorrect product metadata");
  return count;
}
async function afterSign(context) {
  if (context.electronPlatformName !== "win32") return;
  verifyBranding(path.join(context.appOutDir, "Downbound.exe"), path.join(context.packager.projectDir, "assets/icon.ico"));
}
module.exports = afterSign;
module.exports.verifyBranding = verifyBranding;
if (require.main === module) {
  console.log("Verified " + verifyBranding(process.argv[2], process.argv[3] || path.resolve(__dirname, "../../assets/icon.ico")) + " icon frames");
}
