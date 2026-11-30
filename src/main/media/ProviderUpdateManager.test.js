const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { default: repoMock, clearMock } = require("@tufjs/repo-mock");
const {
  MediaProviderRegistry,
  BrowserPlaybackProvider,
  YouTubeProvider,
} = require("./MediaProviderRegistry");
const {
  ProviderUpdateManager,
  safeTargetPath,
} = require("./ProviderUpdateManager");

const EMPTY_WASM = Buffer.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
]);
let nextPort = 38000;

function providerManifest(
  provider,
  { version = "1.0.1", artifactPath, minimumCoreVersion = "2.0.0" } = {},
) {
  return Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      providerId: provider.id,
      version,
      contractVersion: provider.manifest.contractVersion,
      minimumCoreVersion,
      platforms: provider.manifest.platforms,
      capabilities: provider.manifest.capabilities,
      permissions: provider.manifest.permissions,
      extensionCompatibility: provider.manifest.extensionCompatibility,
      artifact: {
        path:
          artifactPath || `providers/${provider.id}/${version}/provider.wasm`,
        format: "wasm",
      },
    }),
  );
}

async function setup(
  t,
  { manifest, artifact = EMPTY_WASM, mutateTargets } = {},
) {
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-provider-update-test-"),
  );
  t.after(async () => fs.rm(tempRoot, { recursive: true, force: true }));
  t.after(() => clearMock());
  const rootPath = path.join(tempRoot, "tuf-root");
  await fs.mkdir(rootPath);
  const provider = new BrowserPlaybackProvider("tiktok");
  const versionManifest = manifest || providerManifest(provider);
  const targets = [
    { name: "providers/tiktok/manifest.json", content: versionManifest },
    { name: "providers/tiktok/1.0.1/provider.wasm", content: artifact },
  ];
  const baseURL = `http://127.0.0.1:${nextPort++}`;
  const repository = repoMock(targets, { baseURL, cachePath: rootPath });
  mutateTargets?.(repository.targets);
  const registry = new MediaProviderRegistry({
    youtube: new YouTubeProvider({}),
    socialProviders: [provider],
    coreVersion: "2.7.3",
  });
  const storagePath = path.join(tempRoot, "provider-updates");
  const manager = new ProviderUpdateManager({
    registry,
    storagePath,
    trustedRootPath: path.join(rootPath, "root.json"),
    metadataBaseUrl: `${baseURL}/metadata`,
    targetBaseUrl: `${baseURL}/targets`,
    coreVersion: "2.7.3",
    extensionProtocol: 2,
    allowHttpForTests: true,
    now: () => 123456789,
  });
  return { provider, manager, repository, storagePath };
}

test("provider updates remain unavailable without an application-pinned trust root and HTTPS repository", async () => {
  const registry = new MediaProviderRegistry({
    youtube: new YouTubeProvider({}),
    socialProviders: [new BrowserPlaybackProvider("tiktok")],
    coreVersion: "2.7.3",
  });
  const manager = new ProviderUpdateManager({
    registry,
    storagePath: os.tmpdir(),
    coreVersion: "2.7.3",
  });
  assert.equal(manager.status("tiktok").state, "unconfigured");
  await assert.rejects(manager.checkForUpdate("tiktok"), {
    code: "PROVIDER_UPDATES_UNCONFIGURED",
  });
  assert.equal(manager.status("youtube").state, "not-applicable");
  await assert.rejects(manager.checkForUpdate("youtube"), {
    code: "PROVIDER_UPDATES_NOT_SUPPORTED",
  });
});

test("signed TUF metadata discovers and stages only a verified, compatible WebAssembly target", async (t) => {
  const { manager, storagePath } = await setup(t);
  const checked = await manager.checkForUpdate("tiktok");
  assert.equal(checked.state, "update-available");
  assert.equal(checked.availableVersion, "1.0.1");
  assert.equal(checked.lastCheckedAt, 123456789);

  const staged = await manager.stageUpdate("tiktok");
  assert.equal(staged.state, "staged");
  assert.equal(staged.stagedVersion, "1.0.1");
  assert.equal(staged.activation, "disabled");
  assert.equal(staged.code, "PROVIDER_ACTIVATION_UNAVAILABLE");
  const wasmFiles = [];
  async function walk(directory) {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, item.name);
      if (item.isDirectory()) await walk(absolute);
      else if (item.name === "provider.wasm") wasmFiles.push(absolute);
    }
  }
  await walk(path.join(storagePath, "staged"));
  assert.equal(wasmFiles.length, 1);
  const stagedBytes = await fs.readFile(wasmFiles[0]);
  assert.deepEqual(stagedBytes, EMPTY_WASM);
  await WebAssembly.compile(stagedBytes);
  assert.throws(() => manager.activate("tiktok"), {
    code: "PROVIDER_ACTIVATION_UNAVAILABLE",
  });

  const stageRoot = path.dirname(path.dirname(wasmFiles[0]));
  const interruptedStage = await fs.mkdtemp(path.join(stageRoot, ".staging-"));
  await fs.writeFile(
    path.join(interruptedStage, "provider.wasm.part"),
    EMPTY_WASM,
  );
  const interruptedVerification = await fs.mkdtemp(
    path.join(storagePath, "verify-"),
  );
  await fs.writeFile(
    path.join(interruptedVerification, "target.bin"),
    EMPTY_WASM,
  );
  await manager.initialize();
  await assert.rejects(fs.access(interruptedStage));
  await assert.rejects(fs.access(interruptedVerification));
  await fs.access(wasmFiles[0]);
});

test("TUF target hash failure prevents a tampered provider manifest from being accepted or staged", async (t) => {
  const { manager, repository, storagePath } = await setup(t, {
    mutateTargets: (targets) => {
      const signedTarget = targets.find((target) =>
        target.name.endsWith("manifest.json"),
      );
      signedTarget.content = Buffer.from('{"providerId":"attacker"}');
    },
  });
  await assert.rejects(manager.checkForUpdate("tiktok"));
  assert.equal(manager.status("tiktok").state, "temporarily-unavailable");
  assert.notEqual(manager.status("tiktok").code, null);
  await assert.rejects(fs.access(path.join(storagePath, "staged")));
});

test("provider manifest compatibility and artifact paths fail closed", async (t) => {
  const { manager } = await setup(t, {
    manifest: providerManifest(new BrowserPlaybackProvider("tiktok"), {
      artifactPath: "providers/tiktok/1.0.1/../../outside.wasm",
    }),
  });
  await assert.rejects(manager.checkForUpdate("tiktok"), {
    code: "PROVIDER_ARTIFACT_INVALID",
  });
});

test("a signed provider target cannot downgrade an already installed version", async (t) => {
  const provider = new BrowserPlaybackProvider("tiktok");
  const { manager } = await setup(t, {
    manifest: providerManifest(provider, { version: "0.9.9" }),
  });
  const result = await manager.checkForUpdate("tiktok");
  assert.equal(result.state, "current");
  assert.equal(result.availableVersion, null);
  assert.equal(result.manifest, null);
});

test("provider target path validation excludes traversal, alternate separators and extra files", () => {
  assert.equal(
    safeTargetPath(
      "providers/tiktok/manifest.json",
      "tiktok",
      null,
      "manifest",
    ),
    true,
  );
  assert.equal(
    safeTargetPath(
      "providers/tiktok/1.0.1/provider.wasm",
      "tiktok",
      "1.0.1",
      "artifact",
    ),
    true,
  );
  assert.equal(
    safeTargetPath(
      "providers/tiktok/../../provider.wasm",
      "tiktok",
      "1.0.1",
      "artifact",
    ),
    false,
  );
  assert.equal(
    safeTargetPath(
      "providers\\tiktok\\1.0.1\\provider.wasm",
      "tiktok",
      "1.0.1",
      "artifact",
    ),
    false,
  );
  assert.equal(
    safeTargetPath(
      "providers/tiktok/1.0.1/installer.exe",
      "tiktok",
      "1.0.1",
      "artifact",
    ),
    false,
  );
});
