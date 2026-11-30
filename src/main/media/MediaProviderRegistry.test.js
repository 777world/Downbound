const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MediaProviderRegistry,
  YouTubeProvider,
  BrowserPlaybackProvider,
  compareVersions,
  isValidVersion,
  PROVIDER_CONTRACT_VERSION,
} = require("./MediaProviderRegistry");

test("the registry selects a dedicated provider before media analysis", () => {
  const youtube = new YouTubeProvider({});
  const registry = new MediaProviderRegistry({
    youtube,
    socialProviders: MediaProviderRegistry.browserSocialProviders(),
  });
  assert.equal(registry.resolve("https://youtu.be/abcdefghijk"), youtube);
  for (const [platform, url] of [
    ["tiktok", "https://www.tiktok.com/@creator/video/7234567890123456789"],
    ["instagram", "https://www.instagram.com/reel/AbC123/"],
    ["facebook", "https://www.facebook.com/watch/?v=123456789012345"],
  ]) {
    const provider = registry.resolve(url);
    assert.ok(provider instanceof BrowserPlaybackProvider);
    assert.equal(provider.id, platform);
  }
  assert.equal(registry.resolve("https://www.facebook.com/"), null);
  assert.equal(registry.resolve("https://vimeo.com/123456"), null);
});

test("providers expose independently versioned contracts and explicit browser compatibility", () => {
  const registry = new MediaProviderRegistry({
    youtube: new YouTubeProvider({}),
    socialProviders: MediaProviderRegistry.browserSocialProviders(),
    coreVersion: "2.7.3",
  });
  const status = registry.status();
  assert.deepEqual(
    status.map(({ id }) => id),
    ["youtube", "tiktok", "instagram", "facebook"],
  );
  assert.ok(status.every((provider) => provider.version === "1.0.0"));
  assert.ok(
    status.every(
      (provider) => provider.contractVersion === PROVIDER_CONTRACT_VERSION,
    ),
  );
  assert.deepEqual(
    status.find(({ id }) => id === "instagram").extensionCompatibility,
    {
      minimumProtocol: 2,
      maximumProtocol: 2,
    },
  );
  assert.deepEqual(
    status.map(({ health }) => health.state),
    Array(4).fill("not-checked"),
  );
  assert.equal(compareVersions("2.7.3", "2.7.3"), 0);
  assert.equal(compareVersions("2.7.3", "2.8.0"), -1);
  assert.equal(compareVersions("2.7.3", "2.7.3-beta.2"), 1);
  assert.equal(compareVersions("2.7.3-beta.2", "2.7.3-beta.10"), -1);
  assert.equal(compareVersions("2.7.3+build.1", "2.7.3+build.2"), 0);
  assert.equal(
    compareVersions(
      "2.7.3-beta.999999999999999999999",
      "2.7.3-beta.1000000000000000000000",
    ),
    -1,
  );
  assert.equal(compareVersions("not-a-version", "2.7.3"), null);
  assert.equal(isValidVersion("2.7.3-alpha.1+build.4"), true);
  assert.equal(isValidVersion("2.7.3-alpha.01"), false);
  assert.equal(isValidVersion("02.7.3"), false);
  assert.equal(isValidVersion("2.7.3-alpha..1"), false);
});

test("provider initialization is coalesced and a failure stays local to that provider", async () => {
  let initializeCalls = 0;
  const tiktok = new BrowserPlaybackProvider("tiktok");
  tiktok.initialize = async () => {
    initializeCalls++;
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const registry = new MediaProviderRegistry({
    youtube: new YouTubeProvider({}),
    socialProviders: [tiktok, new BrowserPlaybackProvider("instagram")],
  });
  await Promise.all([registry.initialize(tiktok), registry.initialize(tiktok)]);
  assert.equal(initializeCalls, 1);
  registry.recordFailure(
    "tiktok",
    Object.assign(new Error("secret URL must not enter diagnostics"), {
      code: "BROWSER_CAPTURE_REQUIRED",
    }),
  );
  const [youtubeStatus, tiktokStatus, instagramStatus] = registry.status();
  assert.equal(youtubeStatus.health.state, "not-checked");
  assert.equal(tiktokStatus.health.state, "browser-session-required");
  assert.equal(tiktokStatus.health.code, "BROWSER_CAPTURE_REQUIRED");
  assert.equal(instagramStatus.health.state, "not-checked");
  assert.equal(JSON.stringify(registry.status()).includes("secret URL"), false);
  registry.recordSuccess("tiktok");
  assert.equal(registry.status()[1].health.state, "healthy");
});

test("the compatibility manager disables only a provider requiring a newer core", () => {
  const registry = new MediaProviderRegistry({
    youtube: new YouTubeProvider({}),
    socialProviders: [
      new BrowserPlaybackProvider("tiktok", { minimumCoreVersion: "2.8.0" }),
      new BrowserPlaybackProvider("facebook"),
    ],
    coreVersion: "2.7.3",
  });
  assert.equal(
    registry.resolve(
      "https://www.tiktok.com/@creator/video/7234567890123456789",
    ),
    null,
  );
  assert.equal(
    registry.resolve("https://www.facebook.com/watch/?v=123456789").id,
    "facebook",
  );
  assert.equal(registry.status()[1].health.code, "CORE_VERSION_TOO_OLD");
  assert.equal(registry.status()[2].health.state, "not-checked");
});

test("social provider refuses captures from an incompatible browser extension protocol", async () => {
  const provider = new BrowserPlaybackProvider("instagram");
  await assert.rejects(
    provider.getPlayback("https://www.instagram.com/reel/AbC123/", {
      getCapture: () => ({
        site: "instagram",
        sourceType: "progressive",
        extensionProtocol: 1,
      }),
    }),
    { code: "BROWSER_EXTENSION_UPDATE_REQUIRED" },
  );
});

test("social providers accept progressive and captured adaptive VOD manifests", async () => {
  for (const sourceType of ["progressive", "hls", "dash"]) {
    const provider = new BrowserPlaybackProvider("instagram");
    const capture = {
      site: "instagram",
      sourceType,
      extensionProtocol: 2,
    };
    assert.equal(
      await provider.getPlayback("https://www.instagram.com/reel/AbC123/", {
        getCapture: () => capture,
      }),
      capture,
    );
  }
  const provider = new BrowserPlaybackProvider("instagram");
  await assert.rejects(
    provider.getPlayback("https://www.instagram.com/reel/AbC123/", {
      getCapture: () => ({ site: "instagram", sourceType: "unknown", extensionProtocol: 2 }),
    }),
    { code: "MEDIA_MANIFEST_UNSUPPORTED" },
  );
});

test("contract mismatches and duplicate provider identifiers are rejected", () => {
  const wrongContract = new BrowserPlaybackProvider("tiktok");
  wrongContract.manifest = { ...wrongContract.manifest, contractVersion: 2 };
  assert.throws(
    () => new MediaProviderRegistry({ socialProviders: [wrongContract] }),
    { code: "PROVIDER_CONTRACT_INVALID" },
  );
  assert.throws(
    () =>
      new MediaProviderRegistry({
        socialProviders: [
          new BrowserPlaybackProvider("facebook"),
          new BrowserPlaybackProvider("facebook"),
        ],
      }),
    { code: "PROVIDER_ID_DUPLICATE" },
  );
});

test("late provider registration participates in resolution and diagnostics", () => {
  const registry = new MediaProviderRegistry({ youtube: new YouTubeProvider({}) });
  const provider = new BrowserPlaybackProvider("instagram");
  assert.equal(registry.register(provider), provider);
  assert.equal(registry.resolve("https://www.instagram.com/reel/AbC123/"), provider);
  assert.deepEqual(registry.status().map(entry => entry.id), ["youtube", "instagram"]);
  assert.throws(() => registry.register(provider), { code: "PROVIDER_ID_DUPLICATE" });
  assert.equal(registry.status().length, 2);
});

test("playback providers reject unknown, malformed and future extension protocols", async () => {
  const provider = new BrowserPlaybackProvider("instagram");
  for (const extensionProtocol of [undefined, null, NaN, "2", 1, 2.5, 3]) {
    await assert.rejects(provider.getPlayback("https://www.instagram.com/reel/AbC123/", {
      getCapture: () => ({ site: "instagram", sourceType: "progressive", extensionProtocol }),
    }), { code: "BROWSER_EXTENSION_UPDATE_REQUIRED" });
  }
});
