const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { withNativeNsis, loadNsisResolver } = require("../scripts/windows/build-nsis");
test("pinned electron-builder exposes the NSIS tool resolver", async () => {
  assert.equal(typeof await loadNsisResolver(), "function");
});
test("pinned NSIS native compiler is staged without modifying its cache and cleaned after failure", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-nsis-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, "bundle"), source = path.join(bundle, "windows", "Bin");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "makensis.exe"), "MZtest");
  await fs.writeFile(path.join(bundle, "elevate.exe"), "MZtest");
  let staged;
  await assert.rejects(withNativeNsis({
    tempRoot: dir,
    resolveTool: async () => ({ path: path.join(bundle, "makensis.cmd") }),
    run: async p => { staged=p; assert.equal(await fs.readFile(path.join(p, "Bin", "makensis.exe"), "utf8"), "MZtest"); throw new Error("intentional failure"); },
  }), /intentional failure/);
  await assert.rejects(fs.stat(staged), {code:"ENOENT"});
  assert.equal(await fs.readFile(path.join(source, "makensis.exe"), "utf8"), "MZtest");
});
test("unexpected toolset entrypoint fails closed", async () => {
  await assert.rejects(withNativeNsis({resolveTool:async()=>({path:"unknown.exe"}),run:()=>assert.fail("must not run")}), /Unexpected NSIS/);
});
