const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { compareVersions, configureAutoUpdater } = require("./auto-updater");

test("update version comparison rejects equal, older and malformed versions", () => {
  assert.equal(compareVersions("2.3.0", "2.3.0"), false);
  assert.equal(compareVersions("2.2.9", "2.3.0"), false);
  assert.equal(compareVersions("2.3.1", "2.3.0"), true);
  assert.equal(compareVersions("2.4.0-beta.1", "2.4.0-beta.2"), false);
  assert.equal(compareVersions("2.4.0", "2.4.0-beta.2"), true);
  assert.equal(compareVersions("not-a-version", "2.3.0"), false);
});

function fixture(t, { result, response = { ok: true }, failure } = {}) {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => {
    if (failure) throw failure;
    if (result?.isUpdateAvailable)
      updater.emit("update-available", result.updateInfo);
    else updater.emit("update-not-available", result?.updateInfo);
    return result;
  };
  updater.downloadUpdate = async () => true;
  updater.quitAndInstall = () => true;
  const published = [];
  const client = configureAutoUpdater({
    updater,
    currentVersion: "2.3.0",
    mainWindow: () => ({
      webContents: { send: (_channel, state) => published.push(state) },
    }),
    fetchAsset: async (url, options) => {
      assert.equal(options.method, "HEAD");
      assert.match(
        String(url),
        /\/releases\/download\/v2\.3\.1\/Downbound-Setup\.exe$/,
      );
      return response;
    },
    logger: { warn() {}, error() {} },
  });
  assert.equal(updater.disableDifferentialDownload, true);
  t.after(() => updater.removeAllListeners());
  return { client, published };
}

test("only a newer release with an available installer asset is announced", async (t) => {
  const { client, published } = fixture(t, {
    result: {
      isUpdateAvailable: true,
      updateInfo: {
        version: "2.3.1",
        files: [{ url: "Downbound-Setup.exe" }],
      },
    },
  });
  assert.deepEqual(await client.check(), {
    status: "available",
    version: "2.3.1",
  });
  assert.equal(published.at(-1).status, "available");
});

test("missing installer assets and failed checks never report an available update", async (t) => {
  const missing = fixture(t, {
    result: {
      isUpdateAvailable: true,
      updateInfo: {
        version: "2.3.1",
        files: [{ url: "Downbound-Setup.exe" }],
      },
    },
    response: { ok: false },
  });
  assert.deepEqual(await missing.client.check(), { status: "unavailable" });

  const failed = fixture(t, { failure: new Error("GitHub returned 404") });
  assert.deepEqual(await failed.client.check(), { status: "unavailable" });
});

test("an equal version is reported as current without probing an installer", async (t) => {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => {
    updater.emit("update-not-available", { version: "2.3.0" });
    return { isUpdateAvailable: false, updateInfo: { version: "2.3.0" } };
  };
  updater.downloadUpdate = async () => true;
  updater.quitAndInstall = () => true;
  const client = configureAutoUpdater({
    updater,
    currentVersion: "2.3.0",
    fetchAsset: async () =>
      assert.fail("same-version update must not probe an asset"),
    logger: { warn() {} },
  });
  assert.equal(updater.disableDifferentialDownload, true);
  t.after(() => updater.removeAllListeners());
  assert.deepEqual(await client.check(), { status: "current" });
});

test("a stable published Setup EXE remains discoverable without the updater feed", async (t) => {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => { throw new Error("Missing latest.yml"); };
  updater.downloadUpdate = () => assert.fail("Manual update must open GitHub");
  const opened = [];
  const client = configureAutoUpdater({
    updater,
    currentVersion: "2.6.0",
    fetchAsset: async (url) => {
      assert.equal(url, "https://api.github.com/repos/777world/Downbound/releases/latest");
      return {
        ok: true,
        json: async () => ({
          tag_name: "v2.6.1",
          assets: [{ name: "Downbound.Setup.exe", state: "uploaded" }],
        }),
      };
    },
    openRelease: (url) => opened.push(url),
    logger: { warn() {} },
  });
  assert.equal(updater.disableDifferentialDownload, true);
  t.after(() => updater.removeAllListeners());
  assert.deepEqual(await client.check(), { status: "available", version: "2.6.1", manual: true });
  await client.download();
  assert.deepEqual(opened, ["https://github.com/777world/Downbound/releases/tag/v2.6.1"]);
});

test("the inaugural release supports an unnumbered tag with a validated build version", async (t) => {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => { throw new Error("No versioned release feed"); };
  const opened = [];
  const release = {
    tag_name: "downbound", body: "Build version: 2.7.3",
    assets: [{ name: "Downbound.Setup.exe", state: "uploaded" }],
  };
  const client = configureAutoUpdater({
    updater, currentVersion: "2.7.2",
    fetchAsset: async () => ({ ok: true, json: async () => release }),
    openRelease: (url) => opened.push(url), logger: { warn() {} },
  });
  assert.equal(updater.disableDifferentialDownload, true);
  t.after(() => updater.removeAllListeners());
  assert.deepEqual(await client.check(), { status: "available", version: "2.7.3", manual: true });
  await client.download();
  assert.deepEqual(opened, ["https://github.com/777world/Downbound/releases/tag/downbound"]);
});
