const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const WebSocket = require("ws");
const {
  BrowserDetector,
} = require("../src/main/browser-integration/BrowserDetector");
const {
  ExtensionInstaller,
} = require("../src/main/browser-integration/ExtensionInstaller");
const {
  NativeMessagingHost,
} = require("../src/main/browser-integration/NativeMessagingHost");
const {
  WebSocketServer,
} = require("../src/main/browser-integration/WebSocketServer");
const {
  browsers,
  CHROMIUM_ID,
} = require("../src/main/browser-integration/catalog");
const { createServices } = require("../src/main/services");
const { temporary, waitFor, fixtureServer, checksum } = require("./helpers");
async function connect(t, bridge, origin) {
  const client = new WebSocket(
    `ws://127.0.0.1:${bridge.status().port}`,
    origin ? { origin } : {},
  );
  await new Promise((r, j) => {
    client.once("open", r);
    client.once("error", j);
  });
  t.after(() => client.terminate());
  return client;
}
function message(client, payload) {
  return new Promise((resolve, reject) => {
    const receive = (raw) => {
      const response = JSON.parse(raw);
      if (response.type === "theme") return;
      clearTimeout(timeout);
      client.off("message", receive);
      resolve(response);
    };
    const timeout = setTimeout(() => {
      client.off("message", receive);
      reject(new Error("No bridge response"));
    }, 5000);
    client.on("message", receive);
    client.send(JSON.stringify(payload));
  });
}
async function bridgeFixture(t, options = {}) {
  const bridge = new WebSocketServer({
    port: 0,
    token: "a".repeat(64),
    ...options,
  });
  await new Promise((r, j) => {
    bridge.server.once("listening", r);
    bridge.server.once("error", j);
  });
  t.after(() => bridge.close());
  return bridge;
}
test("the bridge only runs its heartbeat while clients are connected", async (t) => {
  const bridge = await bridgeFixture(t);
  assert.equal(bridge.heartbeat, undefined);
  const first = await connect(t, bridge);
  const second = await connect(t, bridge);
  const heartbeat = bridge.heartbeat;
  assert.ok(heartbeat);
  first.close();
  await waitFor(() => bridge.clients.size === 1);
  assert.equal(bridge.heartbeat, heartbeat);
  second.close();
  await waitFor(() => bridge.clients.size === 0);
  assert.equal(bridge.heartbeat, undefined);
});
test("browser detection covers all catalog targets using executables, not profile files", async () => {
  const detector = new BrowserDetector({
    platform: "win32",
    env: {
      LOCALAPPDATA: "C:/Users/Test/AppData/Local",
      PROGRAMFILES: "C:/Program Files",
      "PROGRAMFILES(X86)": "C:/Program Files (x86)",
    },
    exists: async (file) =>
      file.includes("imput") && file.endsWith("chrome.exe"),
    // Keep this filesystem simulation deterministic on machines with Chrome.
    appPathLookup: async () => {
      throw new Error("not registered in the simulation");
    },
  });
  const found = await detector.detect();
  assert.equal(found.length, browsers.length);
  assert.equal(found.find((b) => b.id === "helium").installed, true);
  assert.equal(found.find((b) => b.id === "chrome").installed, false);
  assert.ok(found.some((b) => b.id === "chromium"));
});
test("browser overview reports setup and live connections while detection is pending", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "browser-overview-"));
  const services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await services.extensionInstaller.install("chrome");
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  let finishDetection;
  const pending = new Promise((resolve) => {
    finishDetection = resolve;
  });
  t.mock.method(services.browserDetector, "detect", () => pending);
  const checkNative = t.mock.method(
    services.nativeMessagingHost,
    "check",
    async () => ({
      registered: false,
      path: null,
    }),
  );
  const fullStatus = services.browserStatus(false, { includeNative: false });
  try {
    const overview = await services.browserStatus(false, { overview: true });
    assert.equal(overview.browsers.length, browsers.length);
    const chrome = overview.browsers.find((browser) => browser.id === "chrome");
    assert.equal(chrome.detection, "checking");
    assert.equal(chrome.directProvisioned, true);
    assert.equal(chrome.connected, true);
    assert.equal(checkNative.mock.callCount(), 0);
  } finally {
    finishDetection([{ id: "chrome", installed: true }]);
  }
  assert.equal((await fullStatus).browsers[0].installed, true);
  assert.equal(checkNative.mock.callCount(), 0);
  assert.equal((await services.browserStatus()).browsers[0].registered, false);
  assert.equal(checkNative.mock.callCount(), 1);
});

test("preparing extension packages never claims browser installation or activation", async (t) => {
  const dir = await temporary(t);
  const installer = new ExtensionInstaller({
    extensionPath: path.resolve("dist-extension"),
    userDataPath: dir,
  });
  for (const browser of [
    "helium",
    "comet",
    "chrome",
    "chromium",
    "brave",
    "firefox",
    "vivaldi",
    "opera",
  ]) {
    const result = await installer.install(browser);
    assert.equal(result.prepared, true);
    assert.equal(result.installed, null);
    assert.equal(result.enabled, null);
    const manifest = JSON.parse(
      await fs.readFile(path.join(result.path, "manifest.json"), "utf8"),
    );
    assert.ok(manifest.permissions.includes("nativeMessaging"));
    assert.equal(manifest.manifest_version, browser === "firefox" ? 2 : 3);
    assert.match(
      await fs.readFile(path.join(result.path, "config.js"), "utf8"),
      new RegExp(browser),
    );
    assert.equal((await installer.check(browser)).installed, null);
  }
});
test("desktop-prepared extensions contain only their browser-specific direct credential while release packages contain no secret", async (t) => {
  const dir = await temporary(t);
  const token = "c".repeat(64);
  const installer = new ExtensionInstaller({
    extensionPath: path.resolve("dist-extension"),
    userDataPath: dir,
    clientTokens: { brave: token },
  });
  const result = await installer.install("brave");
  assert.equal(result.directProvisioned, true);
  const config = await fs.readFile(path.join(result.path, "config.js"), "utf8");
  assert.match(config, /DOWNBOUND_CONFIG/);
  assert.match(config, new RegExp(token));
  assert.equal((await installer.check("brave")).directProvisioned, true);
  const generic = await fs.readFile(
    path.resolve("dist-extension/chromium/config.js"),
    "utf8",
  );
  assert.doesNotMatch(generic, /[a-f0-9]{64}/i);
});

test("bridge requires authentication and an extension handshake before accepting a download", async (t) => {
  let calls = 0;
  const bridge = await bridgeFixture(t, {
    onDownloadRequest: async () => {
      calls++;
      return { id: "real-request", action: "queued" };
    },
  });
  const client = await connect(t, bridge, `chrome-extension://${CHROMIUM_ID}`);
  assert.equal(
    (await message(client, { type: "download", url: "https://test/file" }))
      .success,
    false,
  );
  assert.equal(calls, 0);
  assert.equal(
    (
      await message(client, {
        type: "authenticate",
        token: "a".repeat(64),
        transport: "websocket",
      })
    ).success,
    true,
  );
  assert.equal(bridge.status().clients, 0);
  assert.equal(
    (
      await message(client, {
        type: "hello",
        browserId: "brave",
        extensionId: CHROMIUM_ID,
        version: "2.0",
      })
    ).connected,
    true,
  );
  assert.equal(bridge.status().clients, 1);
  const result = await message(client, {
    type: "download",
    requestId: "123",
    url: "https://test/file",
  });
  assert.equal(result.id, "real-request");
  assert.equal(result.requestId, "123");
  assert.equal(calls, 1);
  bridge.setEnabled(false);
  assert.equal(bridge.status().enabled, false);
});
test("untrusted website origins are refused before the WebSocket handshake", async (t) => {
  const bridge = await bridgeFixture(t);
  const client = new WebSocket(`ws://127.0.0.1:${bridge.status().port}`, {
    origin: "https://attacker.example",
  });
  const error = await new Promise((resolve) => client.once("error", resolve));
  assert.match(error.message, /401/);
  client.terminate();
});
test("incorrect pairing key cannot be used as a connected status", async (t) => {
  const bridge = await bridgeFixture(t);
  const client = await connect(t, bridge);
  const result = await message(client, {
    type: "authenticate",
    token: "b".repeat(64),
  });
  assert.equal(result.success, false);
  assert.equal(bridge.status().clients, 0);
});
test(
  "REAL framed native process → authenticated WebSocket → persistent manager → file bytes",
  { timeout: 20000 },
  async (t) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "downbound-native-chain-"),
    );
    const fixture = await fixtureServer(t, { size: 256 * 1024 });
    const services = await createServices({
      userDataPath: dir,
      downloadPath: path.join(dir, "downloads"),
      binPath: path.resolve("bin"),
      extensionPath: path.resolve("dist-extension"),
      port: 0,
    });
    t.after(async () => {
      await services.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const compiledHost = process.env.DOWNBOUND_NATIVE_LAUNCHER === "1";
    const config = path.join(
      dir,
      compiledHost ? "bridge-config.json" : "native-test-config.json",
    );
    await fs.writeFile(
      config,
      JSON.stringify({
        token: services.identity.nativeToken,
        port: services.wsServer.status().port,
        executable: process.execPath,
        script: path.resolve("src/main/browser-integration/native-host.js"),
      }),
    );
    const launcher = path.join(dir, "Downbound.NativeHost.exe");
    if (compiledHost)
      await fs.copyFile(path.resolve("bin/Downbound.NativeHost.exe"), launcher);
    const child = spawn(
      compiledHost ? launcher : process.execPath,
      compiledHost
        ? []
        : [
            path.resolve("src/main/browser-integration/native-host.js"),
            "--config",
            config,
          ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );
    let childStderr = "";
    child.stderr.on("data", (chunk) => {
      childStderr += chunk.toString();
    });
    t.after(() => child.kill());
    const messages = [];
    let input = Buffer.alloc(0);
    child.stdout.on("data", (chunk) => {
      input = Buffer.concat([input, chunk]);
      while (input.length >= 4) {
        const length = input.readUInt32LE(0);
        if (input.length < length + 4) break;
        messages.push(JSON.parse(input.subarray(4, length + 4)));
        input = input.subarray(length + 4);
      }
    });
    function send(payload, fragment = false) {
      const body = Buffer.from(JSON.stringify(payload)),
        head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      const frame = Buffer.concat([head, body]);
      if (fragment) {
        child.stdin.write(frame.subarray(0, 2));
        child.stdin.write(frame.subarray(2, 8));
        child.stdin.write(frame.subarray(8));
      } else child.stdin.write(frame);
    }
    send(
      {
        type: "hello",
        requestId: "hello",
        browserId: "chromium",
        extensionId: CHROMIUM_ID,
        version: "2.0.0.1",
      },
      true,
    );
    await waitFor(() => {
      if (child.exitCode !== null)
        throw new Error(`Native host exited ${child.exitCode}: ${childStderr}`);
      return messages.some((m) => m.type === "hello-result" && m.success);
    }).catch((error) => {
      throw new Error(
        `${error.message}\nNative stderr: ${childStderr}; frames: ${JSON.stringify(messages)}`,
      );
    });
    assert.equal(services.wsServer.status().sessions[0].transport, "native");
    send({
      type: "download",
      requestId: "download",
      url: fixture.url + "/file.bin",
    });
    await waitFor(() =>
      messages.some((m) => m.requestId === "download" && m.success),
    );
    const result = messages.find((m) => m.requestId === "download");
    assert.equal(result.action, "queued");
    await waitFor(
      () => services.manager.requireItem(result.id).status === "completed",
    );
    const item = services.downloadsRepo.get(result.id);
    assert.equal(
      checksum(await fs.readFile(item.filePath)),
      checksum(fixture.state.data),
    );
    child.stdin.end();
    await new Promise((resolve) => child.once("exit", resolve));
    assert.equal(child.exitCode, 0);
  },
);
test("file handoffs start automatically while media pages wait for a format choice", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-browser-review-"),
  );
  const fixture = await fixtureServer(t, {
    size: 2 * 1024 * 1024,
    delay: 2,
  });
  const services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  const file = await message(client, {
    type: "download",
    url: `${fixture.url}/file.bin`,
    kind: "file",
  });
  assert.equal(file.action, "queued");
  assert.equal(file.success, true);
  assert.equal(services.manager.getAll().length, 1);
  // The handoff starts immediately. Depending on scheduling, the local fixture
  // may have reached any normal active/completed state by the time the
  // acknowledgement reaches the browser; failure/review states are not valid.
  assert.ok(
    ["queued", "connecting", "downloading", "processing", "completed"].includes(
      services.manager.getAll()[0].status,
    ),
    services.manager.getAll()[0].status,
  );
  assert.equal(
    (
      await message(client, {
        type: "download",
        url: "https://example.test/watch",
        kind: "media",
      })
    ).action,
    "analyze",
  );
  assert.equal(services.pendingBrowserRequests.length, 1);
  await services.settings.set("autoDownloadSocialMedia", true);
  await services.settings.set("autoStartDownloads", false);
  const tiktokUrl = "https://www.tiktok.com/@creator/video/7234567890123456789";
  let extractionCalls = 0;
  services.mediaDetector.ytdlp.getFormats = async () => {
    extractionCalls++;
    throw new Error("Social posts must not use the YouTube extractor.");
  };
  services.mediaDetector.ytdlp.availability = async () => {
    extractionCalls++;
    throw new Error("Social posts must not probe YouTube tools.");
  };
  const autoSocial = await message(client, {
    type: "download",
    url: tiktokUrl,
    page: tiktokUrl,
    kind: "media",
  });
  assert.equal(autoSocial.success, false);
  assert.match(autoSocial.error, /No active browser capture/i);
  assert.equal(extractionCalls, 0);
  assert.equal(services.pendingBrowserRequests.length, 1);
  assert.equal(
    services.manager.getAll().some((item) => item.url === tiktokUrl),
    false,
  );
  const benchmarkPlatforms = [
    {
      name: "TikTok",
      postUrl: (i) =>
        `https://www.tiktok.com/@creator/video/723456789012345678${i}`,
      streamUrl: (i) =>
        `https://v16-webapp.tiktokcdn.com/video-${i}.mp4?token=temporary`,
    },
    {
      name: "Instagram",
      postUrl: (i) => `https://www.instagram.com/reel/ABC123abc${i}/`,
      streamUrl: (i) =>
        `https://scontent.cdninstagram.com/video-${i}.mp4?token=temporary`,
    },
    {
      name: "Facebook",
      postUrl: (i) => `https://www.facebook.com/watch/?v=12345678901234${i}`,
      streamUrl: (i) =>
        `https://scontent.xx.fbcdn.net/video-${i}.mp4?token=temporary`,
    },
  ];
  const benchmarkResults = [];
  for (const platform of benchmarkPlatforms) {
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const postUrl = platform.postUrl(i);
      const playback = {
        captureBinding: "social-playback-v1",
        captureId: randomUUID(),
        postUrl,
        streamUrl: platform.streamUrl(i),
        mimeType: "video/mp4",
        width: 720,
        height: 1280,
        duration: 13,
        title: `${platform.name} clip`,
        active: true,
      };
      const startedAt = performance.now();
      const fastSocial = await message(client, {
        type: "download",
        url: playback.streamUrl,
        page: postUrl,
        kind: "media",
        playback,
      });
      const elapsedMs = performance.now() - startedAt;
      samples.push(elapsedMs);
      assert.equal(
        fastSocial.success,
        true,
        `${platform.name} sample ${i + 1}`,
      );
      assert.equal(
        fastSocial.action,
        "queued",
        `${platform.name} sample ${i + 1}`,
      );
      assert.ok(
        elapsedMs <= 2000,
        `${platform.name} accepted in ${elapsedMs.toFixed(1)} ms`,
      );
      const fastItem = services.manager.requireItem(fastSocial.id);
      assert.equal(fastItem.url, postUrl);
      assert.equal(fastItem.playbackUrl, playback.streamUrl);
      assert.equal(
        services.downloadsRepo.get(fastSocial.id).playbackUrl,
        undefined,
      );
      assert.equal(
        extractionCalls,
        0,
        "warm playback must bypass yt-dlp page extraction",
      );
    }
    samples.sort((a, b) => a - b);
    benchmarkResults.push(
      `${platform.name}: median ${samples[2].toFixed(1)} ms, max ${samples.at(-1).toFixed(1)} ms (5 warm handoffs)`,
    );
  }
  t.diagnostic(
    `Authenticated warm-playback bridge capture-to-task acceptance; 2,000 ms limit: ${benchmarkResults.join("; ")}`,
  );
  assert.equal(services.pendingBrowserRequests.length, 1);
  const youtubeReview = await message(client, {
    type: "download",
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    page: "https://www.youtube.com/watch?v=abcdefghijk",
    kind: "media",
  });
  assert.equal(youtubeReview.action, "analyze");
  assert.equal(services.pendingBrowserRequests.length, 2);
  await services.settings.set("mediaIntegration", false);
  assert.equal(
    (
      await message(client, {
        type: "download",
        url: "https://example.test/watch",
        kind: "media",
      })
    ).success,
    false,
  );
  services.browserDetector.exists = async () => false;
  services.nativeMessagingHost.register = async (browserId) => ({
    registered: true,
    path: `/test/${browserId}.json`,
    hostPath: "/test/native-host",
  });
  const stages = [];
  const provisioned = await services.setupInstalledBrowsers(async (stage) =>
    stages.push(stage),
  );
  assert.equal(provisioned.length, browsers.length);
  assert.ok(
    provisioned.every(
      (item) =>
        item.browserDetected === false &&
        item.directProvisioned === true &&
        item.registered === true,
    ),
  );
  assert.equal(stages[0], "browser-detect");
  assert.equal(stages[1], "browser-detected");
  assert.equal(stages.at(-1), "write-setup-report");
  assert.equal(
    stages.filter((stage) => stage === "browser-prepared").length,
    browsers.length,
  );
});

test("read-only MSI extension resources and older prepared copies remain updateable without changing installed source", async (t) => {
  const folder = await temporary(t),
    source = path.join(folder, "resources");
  await fs.cp(path.resolve("dist-extension"), source, { recursive: true });
  const sourceConfig = path.join(source, "chromium", "config.js");
  await fs.chmod(sourceConfig, 0o444);
  const installer = new ExtensionInstaller({
    extensionPath: source,
    userDataPath: path.join(folder, "user-data"),
  });
  const prepared = await installer.install("brave");
  const destination = path.join(prepared.path, "config.js");
  assert.match(await fs.readFile(destination, "utf8"), /brave/);
  assert.equal(
    (await fs.stat(sourceConfig)).mode & 0o222,
    0,
    "installed read-only source must remain untouched",
  );
  await fs.chmod(destination, 0o444);
  await installer.install("brave");
  await fs.writeFile(destination, "globalThis.DOWNBOUND_BROWSER = 'brave';\n");
  assert.equal((await installer.check("brave")).prepared, true);
  await fs.chmod(sourceConfig, 0o600); // portable test teardown only
});

test("per-user native launcher copies lose MSI read-only flags and can be replaced on update", async (t) => {
  const folder = await temporary(t),
    bin = path.join(folder, "bin");
  await fs.mkdir(bin);
  // Structural fixture only; actual C# execution has its own mandatory CI gate.
  const source = path.join(bin, "Downbound.NativeHost.exe");
  await fs.writeFile(source, "unit launcher version one");
  await fs.chmod(source, 0o444);
  const host = new NativeMessagingHost({
    platform: "win32",
    userDataPath: path.join(folder, "data"),
    binPath: bin,
    token: "a".repeat(64),
  });
  const launcher = await host.prepareLauncher();
  assert.notEqual((await fs.stat(launcher)).mode & 0o200, 0);
  assert.equal((await fs.stat(source)).mode & 0o222, 0);
  await fs.chmod(launcher, 0o444);
  await fs.chmod(source, 0o600);
  await fs.writeFile(source, "unit launcher version two");
  await fs.chmod(source, 0o444);
  await host.prepareLauncher();
  assert.equal(
    await fs.readFile(launcher, "utf8"),
    "unit launcher version two",
  );
  assert.notEqual((await fs.stat(launcher)).mode & 0o200, 0);
  await fs.chmod(source, 0o600);
});

test("automatic browser handoff foregrounds the application without jeopardizing ownership", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-handoff-"));
  let shown = 0;
  const services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
    onBrowserRequest: () => {
      shown++;
      throw new Error("window unavailable");
    },
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  const request = {
    type: "download",
    url: "https://example.test/file",
    intercepted: true,
    transferId: "unique-handoff",
  };
  const accepted = await message(client, request);
  assert.equal(accepted.action, "queued");
  assert.equal(accepted.success, true);
  const duplicate = await message(client, request);
  assert.equal(duplicate.id, accepted.id);
  assert.equal(services.manager.getAll().length, 1);
  assert.equal(shown, 1);
});

test("portable builds refuse persistent native host registration and retain WebSocket pairing", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-portable-"));
  const fixture = await fixtureServer(t, { size: 256 * 1024 });
  const services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    isPortable: true,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await assert.rejects(
    services.prepareBrowser("chrome"),
    /portable launcher.*temporary files/i,
  );
  const { checkBrowserPreparation } = require("../src/main/self-test");
  assert.equal(
    (await checkBrowserPreparation(services, true)).length,
    browsers.length,
  );
  const client = await connect(
    t,
    services.wsServer,
    `chrome-extension://${CHROMIUM_ID}`,
  );
  const auth = await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chromium,
    transport: "websocket",
  });
  assert.equal(auth.success, true);
  const hello = await message(client, {
    type: "hello",
    browserId: "chromium",
    extensionId: CHROMIUM_ID,
  });
  assert.equal(hello.connected, true);
  assert.equal(hello.transport, "websocket");
  const response = await message(client, {
    type: "download",
    url: fixture.url + "/portable-bridge.bin",
    filename: "portable-bridge.bin",
  });
  assert.equal(response.action, "queued");
  await waitFor(
    () => services.manager.requireItem(response.id).status === "completed",
  );
  const item = services.downloadsRepo.get(response.id);
  assert.equal(
    checksum(await fs.readFile(item.filePath)),
    checksum(fixture.state.data),
  );
});

test("duplicate intercepted handoffs never create a second download job", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-auto-handoff-"));
  const services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  const request = {
    type: "download",
    url: "https://example.test/file.zip",
    kind: "file",
    intercepted: true,
    transferId: "same-transfer",
  };
  const first = await message(client, request);
  const second = await message(client, request);
  assert.equal(first.action, "queued");
  assert.equal(second.id, first.id);
  assert.equal(services.manager.getAll().length, 1);
  // Files are never left in the review queue, so returning to the app is not
  // required to make an intercepted download start.
  assert.equal(services.pendingBrowserRequests.length, 0);
  assert.equal(
    services.manager.requireItem(first.id).browserTransferId,
    "same-transfer",
  );
});

test("private bridge handoffs never add a history record or expose their headers", async (t) => {
  let services;
  t.after(() => services?.close());
  const dir = await temporary(t);
  services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
  });
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  const response = await message(client, {
    type: "download",
    url: "https://example.test/private-file.zip",
    kind: "file",
    privateSession: true,
    intercepted: true,
    transferId: "private-fixture",
    headers: { Cookie: "private=fixture", "X-Api-Key": "private-api-key" },
  });
  assert.equal(response.action, "queued");
  assert.equal(services.downloadsRepo.get(response.id), null);
  assert.equal(services.manager.requireItem(response.id).privateSession, true);
  assert.doesNotMatch(
    JSON.stringify(services.manager.getAll()),
    /private=fixture|private-api-key/,
  );
});

test("social automatic captured handoff stays in the background", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-social-auto-"));
  let shown = 0;
  const services = await createServices({
    userDataPath: dir,
    downloadPath: path.join(dir, "downloads"),
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
    onBrowserRequest: () => shown++,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await services.settings.set("autoDownloadSocialMedia", true);
  await services.settings.set("autoStartDownloads", false);
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  const postUrl = "https://www.tiktok.com/@creator/video/7234567890123456789";
  const playback = {
    captureBinding: "social-playback-v1",
    captureId: randomUUID(),
    postUrl,
    streamUrl: "https://v16.tiktokcdn.com/clip.mp4",
    mimeType: "video/mp4",
    active: true,
  };
  const result = await message(client, {
    type: "download",
    url: playback.streamUrl,
    page: postUrl,
    kind: "media",
    playback,
  });
  assert.equal(result.success, true);
  assert.equal(result.action, "queued");
  assert.equal(shown, 0);
  assert.equal(services.pendingBrowserRequests.length, 0);

  const coldPostUrl =
    "https://www.tiktok.com/@creator/video/7234567890123456790";
  let ytDlpCalled = false;
  services.mediaDetector.ytdlp.getFormats = async () => {
    ytDlpCalled = true;
    throw new Error("Social URL entered yt-dlp");
  };
  services.mediaDetector.captureWaitMs = 10;
  const cold = await message(client, {
    type: "download",
    url: coldPostUrl,
    page: coldPostUrl,
    kind: "media",
  });
  assert.equal(cold.success, false);
  assert.match(cold.error, /No active browser capture/);
  assert.equal(ytDlpCalled, false);
  assert.equal(
    shown,
    0,
    "automatic social downloads must not foreground Downbound",
  );
  assert.equal(services.pendingBrowserRequests.length, 0);
});

test("TikTok, Facebook and Instagram overlay formats queue the chosen quality in the background", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const os = require("node:os");
  const { createServices } = require("../src/main/services");
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-overlay-formats-"),
  );
  let foregrounded = 0;
  const services = await createServices({
    userDataPath: dir,
    downloadPath: dir,
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
    onBrowserRequest: () => foregrounded++,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  let ytDlpCalls = 0;
  services.mediaDetector.ytdlp.getFormats = async () => {
    ytDlpCalls++;
    throw new Error("Social URL entered yt-dlp");
  };
  const socialPosts = [
    [
      "https://www.tiktok.com/@creator/video/1234567890123456789",
      "https://v16.tiktokcdn.com/1234567890123456789/video.mp4?signature=temporary",
    ],
    [
      "https://www.facebook.com/watch/?v=123456",
      "https://video.xx.fbcdn.net/123456/video.mp4?signature=temporary",
    ],
    [
      "https://www.instagram.com/reel/Example/",
      "https://scontent.cdninstagram.com/Example/video.mp4?signature=temporary",
    ],
  ];
  for (const [url, streamUrl] of socialPosts) {
    services.mediaDetector.capture({
      captureBinding: "social-playback-v1",
      captureId: randomUUID(),
      postUrl: url,
      streamUrl,
      mimeType: "video/mp4",
      width: 720,
      height: 1280,
      duration: 12,
      title: "Observed social video",
      active: true,
      source: "chrome",
    });
    const base = { type: "download", kind: "media", url, page: url };
    const list = await message(client, { ...base, overlayFormats: true });
    assert.equal(list.success, true, list.error);
    assert.deepEqual(
      list.formats.map((format) => format.height),
      [1280],
    );
    assert.equal(services.pendingBrowserRequests.length, 0);
    const chosen = await message(client, {
      ...base,
      overlayAnalysisId: list.analysisId,
      overlayFormatId: "browser-playback",
    });
    assert.equal(chosen.success, true, chosen.error);
    const item = services.manager.requireItem(chosen.id);
    assert.equal(item.kind, "file");
    assert.equal(item.playbackRequired, true);
    assert.equal(item.url, services.mediaDetector.captured(url).postUrl);
    assert.equal(
      Object.hasOwn(
        services.manager.getAll().find((entry) => entry.id === chosen.id),
        "playbackUrl",
      ),
      false,
    );
  }
  assert.equal(ytDlpCalls, 0);
  assert.equal(foregrounded, 0);
});

test("the overlay's direct social quality choice starts immediately without opening Downbound", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const os = require("node:os");
  const { createServices } = require("../src/main/services");
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-overlay-direct-"),
  );
  let foregrounded = 0;
  const services = await createServices({
    userDataPath: dir,
    downloadPath: dir,
    binPath: path.resolve("bin"),
    extensionPath: path.resolve("dist-extension"),
    port: 0,
    startTransfers: false,
    onBrowserRequest: () => foregrounded++,
  });
  t.after(async () => {
    await services.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const client = await connect(t, services.wsServer);
  await message(client, {
    type: "authenticate",
    token: services.identity.clientTokens.chrome,
  });
  await message(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  let extractorCalls = 0;
  services.mediaDetector.ytdlp.getFormats = async () => {
    extractorCalls++;
    throw new Error("Social quality selection entered yt-dlp");
  };
  const cases = [
    [
      "https://www.tiktok.com/@creator/video/7234567890123456789",
      "https://v16.tiktokcdn.com/7234567890123456789/video.mp4?item_id=7234567890123456789",
    ],
    [
      "https://www.instagram.com/reel/AbC123/",
      "https://scontent.cdninstagram.com/reel/AbC123/video.mp4?token=temporary",
    ],
    [
      "https://www.facebook.com/watch/?v=123456789012345",
      "https://video.xx.fbcdn.net/123456789012345/video.mp4?token=temporary",
    ],
  ];
  const measurements = [];
  for (const [postUrl, streamUrl] of cases) {
    const playback = {
      captureBinding: "social-playback-v1",
      captureId: randomUUID(),
      postUrl,
      streamUrl,
      mimeType: "video/mp4",
      width: 720,
      height: 1280,
      active: true,
    };
    const startedAt = performance.now();
    const result = await message(client, {
      type: "download",
      url: streamUrl,
      kind: "media",
      playback,
      overlaySelection: true,
      page: postUrl,
    });
    measurements.push(
      `${new URL(postUrl).hostname}: ${(performance.now() - startedAt).toFixed(1)} ms`,
    );
    assert.equal(result.success, true, result.error);
    const item = services.manager.requireItem(result.id);
    assert.equal(item.playbackRequired, true);
    assert.equal(item.status, "queued");
  }
  assert.equal(extractorCalls, 0);
  assert.equal(foregrounded, 0);
  console.log(
    `Local direct quality-choice handoff (not live platform extraction): ${measurements.join("; ")}`,
  );
});
