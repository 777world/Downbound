const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { createHash } = require("node:crypto");
const { MediaToolsManager, assetFor, sha256 } = require("./MediaToolsManager");

test("media tools stay optional when the managed and packaged binaries are absent", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-tools-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const manager = new MediaToolsManager({
    userDataPath: root,
    binPath: path.join(root, "bin"),
  });
  const status = await manager.initialize();
  assert.equal(status.installed, false);
  assert.equal(manager.executable(), null);
  assert.equal(manager.status().availableVersion, "2026.10.26");
});

test("unsupported media platforms do not block startup", async () => {
  const manager = new MediaToolsManager({
    userDataPath: "",
    platform: "freebsd",
    arch: "x64",
  });
  assert.equal((await manager.initialize()).installed, false);
  assert.equal(manager.executable(), null);
  await assert.rejects(manager.install(), /not available for this platform/);
});

test("a stale managed installation is reported as installed and offered for repair", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-tools-repair-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const toolManifest = {
    ytDlp: {
      version: "approved-version",
      repository: "test/repository",
      assets: { "win32-x64": { name: "yt-dlp.exe", sha256: "a".repeat(64) } },
    },
  };
  const managedPath = path.join(root, "tools", "yt-dlp.exe");
  await fs.mkdir(path.dirname(managedPath), { recursive: true });
  await fs.writeFile(managedPath, "stale executable");
  const manager = new MediaToolsManager({ userDataPath: root, platform: "win32", arch: "x64", toolManifest });
  const status = await manager.initialize();
  assert.equal(status.installed, true);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.available, false);
  assert.equal(status.availableVersion, "approved-version");
  assert.equal(manager.executable(), null);
});

test("the shared manifest selects only pinned supported assets", () => {
  assert.equal(assetFor("win32", "x64").name, "yt-dlp.exe");
  assert.equal(
    assetFor("darwin", "arm64").sha256,
    assetFor("darwin", "x64").sha256,
  );
  assert.throws(() => assetFor("win32", "arm64"), /not available/);
});

test("SHA-256 verification hashes files without changing their contents", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-hash-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "fixture.bin");
  await fs.writeFile(file, "Downbound media tool fixture");
  assert.equal(
    await sha256(file),
    "3e08741c070967b0202fc44b781d7170eb8a8206043e010f12cdec7237986f43",
  );
  assert.equal(await fs.readFile(file, "utf8"), "Downbound media tool fixture");
});

test("installation publishes only the pinned digest and reports progress", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-install-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from("verified yt-dlp test binary");
  const toolManifest = {
    ytDlp: {
      version: "test-version",
      repository: "test/repository",
      assets: {
        "win32-x64": {
          name: "yt-dlp.exe",
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      },
    },
  };
  const progress = [];
  const manager = new MediaToolsManager({
    userDataPath: root,
    platform: "win32",
    arch: "x64",
    toolManifest,
    responseFactory: async () =>
      Object.assign(Readable.from([bytes]), {
        headers: { "content-length": String(bytes.length) },
      }),
  });
  await manager.initialize();
  assert.equal(
    (await manager.install({ onProgress: (value) => progress.push(value) }))
      .installed,
    true,
  );
  assert.equal(manager.executable(), path.join(root, "tools", "yt-dlp.exe"));
  assert.deepEqual(await fs.readFile(manager.executable()), bytes);
  assert.equal(progress.at(-1).received, bytes.length);
});

test("a checksum mismatch preserves the previous managed binary", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-install-fail-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const original = Buffer.from("old verified tool");
  const wrong = Buffer.from("unverified tool");
  const toolManifest = {
    ytDlp: {
      version: "test-version",
      repository: "test/repository",
      assets: {
        "win32-x64": {
          name: "yt-dlp.exe",
          sha256: createHash("sha256").update(original).digest("hex"),
        },
      },
    },
  };
  const finalPath = path.join(root, "tools", "yt-dlp.exe");
  await fs.mkdir(path.dirname(finalPath), { recursive: true });
  await fs.writeFile(finalPath, original);
  const manager = new MediaToolsManager({
    userDataPath: root,
    platform: "win32",
    arch: "x64",
    toolManifest,
    responseFactory: async () =>
      Object.assign(Readable.from([wrong]), {
        headers: { "content-length": String(wrong.length) },
      }),
  });
  await manager.initialize();
  await assert.rejects(manager.install(), /checksum verification failed/);
  assert.deepEqual(await fs.readFile(finalPath), original);
  assert.equal(
    (await fs.readdir(path.dirname(finalPath))).some((name) =>
      name.includes(".download-"),
    ),
    false,
  );
});
