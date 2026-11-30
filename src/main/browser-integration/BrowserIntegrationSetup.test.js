const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  setupBrowserIntegration,
  browserIntegrationNeedsRepair,
} = require("./BrowserIntegrationSetup");
const { browsers } = require("./catalog");

test("standalone setup provisions every browser without executable detection and keeps native fallback failure non-fatal", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-setup-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const installed = [];
  const registered = [];
  const report = await setupBrowserIntegration({
    userDataPath: dir,
    extensionPath: "/unused",
    binPath: "/unused",
    appPath: "/opt/Downbound/Downbound.exe",
    version: "9.9.9",
    extensionInstaller: {
      install: async (browserId) => {
        installed.push(browserId);
        const identity = JSON.parse(
          await fs.readFile(path.join(dir, "browser-bridge.json"), "utf8"),
        );
        const preparedPath = path.join(dir, "extensions", browserId);
        await fs.mkdir(preparedPath, { recursive: true });
        await fs.writeFile(path.join(preparedPath, "manifest.json"), "{}");
        await fs.writeFile(
          path.join(preparedPath, "config.js"),
          `${JSON.stringify(browserId)} ${JSON.stringify(identity.clientTokens[browserId])}`,
        );
        return {
          browserId,
          prepared: true,
          directProvisioned: true,
          path: preparedPath,
        };
      },
    },
    nativeMessagingHost: {
      register: async (browserId) => {
        registered.push(browserId);
        if (browserId === "vivaldi")
          throw new Error("simulated registry block");
        return {
          registered: true,
          path: `/manifest/${browserId}`,
          hostPath: "/native/host.exe",
        };
      },
    },
  });
  const ids = browsers.map(({ id }) => id);
  assert.deepEqual(installed, ids);
  assert.deepEqual(registered, ids);
  assert.equal(report.directReady, true);
  assert.equal(report.nativeReady, false);
  assert.equal(report.passed, true);
  assert.match(
    report.results.find(({ browserId }) => browserId === "vivaldi").nativeError,
    /registry block/,
  );
  assert.equal(
    await browserIntegrationNeedsRepair({
      userDataPath: dir,
      version: "9.9.9",
      appPath: "/opt/Downbound/Downbound.exe",
    }),
    false,
  );
  assert.equal(
    await browserIntegrationNeedsRepair({
      userDataPath: dir,
      version: "10.0.0",
      appPath: "/opt/Downbound/Downbound.exe",
    }),
    true,
  );
  assert.equal(
    await browserIntegrationNeedsRepair({
      userDataPath: dir,
      version: "9.9.9",
      appPath: "/opt/Downbound-moved/Downbound.exe",
    }),
    true,
  );
  await fs.rm(path.join(dir, "extensions", "brave", "config.js"));
  assert.equal(
    await browserIntegrationNeedsRepair({
      userDataPath: dir,
      version: "9.9.9",
      appPath: "/opt/Downbound/Downbound.exe",
    }),
    true,
  );
});

test("repairable direct provisioning failure is persisted for installer diagnostics", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-setup-failure-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const report = await setupBrowserIntegration({
    userDataPath: dir,
    appPath: "/opt/Downbound/Downbound.exe",
    version: "9.9.9",
    extensionInstaller: {
      install: async (browserId) => {
        if (browserId === "firefox")
          throw new Error("simulated locked prepared folder");
        return {
          browserId,
          prepared: true,
          directProvisioned: true,
          path: `/prepared/${browserId}`,
        };
      },
    },
    nativeMessagingHost: {
      register: async (browserId) => ({
        registered: true,
        path: `/manifest/${browserId}`,
        hostPath: "/native/host",
      }),
    },
  });
  assert.equal(report.passed, false);
  assert.equal(report.directReady, false);
  assert.match(
    report.results.find(({ browserId }) => browserId === "firefox").error,
    /locked prepared folder/,
  );
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(path.join(dir, "browser-setup-report.json"), "utf8"),
    ),
    report,
  );
  await assert.rejects(
    fs.access(path.join(dir, "browser-integration-state.json")),
    /ENOENT/,
  );
});

test(
  "Windows upgrade preserves explicit quit until the user launches Downbound",
  { skip: process.platform !== "win32" },
  async (t) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "downbound-bridge-upgrade-"),
    );
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const {
      desktopExitMarkerPath,
      markDesktopExited,
      clearDesktopExitMarker,
      isDesktopExitMarked,
    } = require("./DesktopExitMarker");
    const oldMarker = path.join(dir, "native-messaging", "desktop-exit.json");
    const newMarker = desktopExitMarkerPath(dir);
    assert.equal(markDesktopExited(oldMarker), true);
    let registered = 0;
    let removed = false;
    await setupBrowserIntegration({
      userDataPath: dir,
      extensionInstaller: {
        install: async () => ({ prepared: true, directProvisioned: true }),
      },
      nativeMessagingHost: {
        async register() {
          assert.equal(isDesktopExitMarked(newMarker), true);
          registered++;
          return { registered: true };
        },
        async removeLegacyWindowsBridge() {
          assert.equal(registered, browsers.length);
          removed = true;
          await fs.rm(oldMarker);
        },
      },
    });
    assert.equal(removed, true);
    assert.equal(isDesktopExitMarked(newMarker), true);
    markDesktopExited(oldMarker);
    assert.equal(clearDesktopExitMarker(newMarker), true);
    assert.equal(isDesktopExitMarked(newMarker), false);
    assert.equal(isDesktopExitMarked(oldMarker), false);
  },
);

test("Windows provisioning preserves the registered launcher during legacy cleanup", async (t) => {
  const { NativeMessagingHost } = require("./NativeMessagingHost");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-provision-launcher-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const legacy = path.join(dir, "native-messaging");
  await fs.mkdir(bin);
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(bin, "Downbound.NativeHost.exe"), "MZ current");
  await fs.writeFile(path.join(legacy, "Downbound.NativeHost.exe"), "MZ legacy");
  await fs.writeFile(path.join(legacy, "unrelated.txt"), "keep");
  const registry = new Map();
  const host = new NativeMessagingHost({
    userDataPath: dir, platform: "win32", binPath: bin,
    token: "a".repeat(64), registryViews: ["64", "32"],
    run: async (_command, args) => {
      const key = args[1] + args.at(-1);
      if (args[0] === "add") registry.set(key, args[args.indexOf("/d") + 1]);
      else if (args[0] === "query") {
        if (!registry.has(key)) throw new Error("absent");
        return { stdout: "    (Default)    REG_SZ    " + registry.get(key) };
      } else if (args[0] === "delete") registry.delete(key);
      return { stdout: "" };
    },
  });
  const setup = () => setupBrowserIntegration({
    userDataPath: dir, nativeMessagingHost: host,
    extensionInstaller: { install: async () => ({ prepared: true, directProvisioned: true }) },
  });
  for (let i = 0; i < 2; i++) {
    const report = await setup();
    assert.equal(report.nativeReady, true);
    for (const { id } of browsers) assert.equal((await host.check(id)).registered, true, id);
    assert.equal(await fs.readFile(path.join(host.base, "Downbound.NativeHost.exe"), "utf8"), "MZ current");
    await assert.rejects(fs.access(path.join(legacy, "Downbound.NativeHost.exe")), { code: "ENOENT" });
    assert.equal(await fs.readFile(path.join(legacy, "unrelated.txt"), "utf8"), "keep");
  }
  assert.equal((await host.unregisterAll()).removed, true);
  await assert.rejects(fs.access(host.base), { code: "ENOENT" });
  assert.equal(registry.size, 0);
  assert.equal(await fs.readFile(path.join(legacy, "unrelated.txt"), "utf8"), "keep");
});