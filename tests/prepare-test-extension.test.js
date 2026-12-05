"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { prepareTestExtension } = require("../scripts/windows/prepare-test-extension");
const { getBridgeIdentity } = require("../src/main/browser-integration/BridgeIdentity");

test("test-browser provisioning prepares the packaged extension without native-host registration", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-extension-setup-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataPath = path.join(root, "profile");
  const executable = path.join(root, "app", "Downbound.exe");
  const extension = path.join(root, "app", "resources", "extension", "chromium");
  await fs.mkdir(extension, { recursive: true });
  await fs.writeFile(path.join(extension, "manifest.json"), JSON.stringify({ manifest_version: 3 }));

  const result = await prepareTestExtension(executable, userDataPath, "chromium", null, 32123);
  const identity = await getBridgeIdentity(userDataPath);
  const config = await fs.readFile(path.join(result.path, "config.js"), "utf8");

  assert.equal(result.prepared, true);
  assert.equal(result.directProvisioned, true);
  assert.equal(result.path, path.join(userDataPath, "extensions", "chromium"));
  assert.ok(config.includes(JSON.stringify(identity.clientTokens.chromium)));
  assert.ok(config.includes('"port":32123'));
  assert.equal(
    await fs.access(path.join(userDataPath, "native-messaging", "com.downbound.native.chromium.json")).then(() => true, () => false),
    false,
  );
});

test("test-browser provisioning rejects unsafe port values", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-extension-port-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await assert.rejects(
    prepareTestExtension(path.join(root, "Downbound.exe"), path.join(root, "profile"), "chromium", null, 65536),
    /test browser port/,
  );
});

test("test-browser provisioning requires an absolute disposable profile", async () => {
  await assert.rejects(
    prepareTestExtension("relative\\Downbound.exe", "profile", "chromium"),
    /packaged Downbound executable path/,
  );
});
