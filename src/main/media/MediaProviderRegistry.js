const { socialSite, postLink } = require("../../extension/social-links");

const PROVIDER_CONTRACT_VERSION = 1;
const EXTENSION_PROTOCOL = 2;
const SOCIAL_PLATFORMS = Object.freeze(["tiktok", "instagram", "facebook"]);
const DEFAULT_CORE_VERSION = require("../../../package.json").version;

function compareVersions(left, right) {
  const parse = (value) => {
    const match =
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
        String(value || ""),
      );
    if (!match) return null;
    const prerelease = match[4] ? match[4].split(".") : null;
    if (
      prerelease?.some(
        (part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith("0"),
      )
    )
      return null;
    return {
      numbers: match.slice(1, 4).map(BigInt),
      prerelease,
    };
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index++) {
    if (a.numbers[index] !== b.numbers[index])
      return a.numbers[index] > b.numbers[index] ? 1 : -1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  const leftParts = a.prerelease;
  const rightParts = b.prerelease;
  for (
    let index = 0;
    index < Math.max(leftParts.length, rightParts.length);
    index++
  ) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumber = /^\d+$/.test(leftPart) ? BigInt(leftPart) : null;
    const rightNumber = /^\d+$/.test(rightPart) ? BigInt(rightPart) : null;
    if (leftNumber !== null && rightNumber !== null)
      return leftNumber > rightNumber ? 1 : -1;
    if (leftNumber !== null) return -1;
    if (rightNumber !== null) return 1;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

function isValidVersion(value) {
  return compareVersions(value, value) === 0;
}

function providerManifest({
  id,
  version,
  platforms,
  capabilities,
  minimumCoreVersion,
  extensionCompatibility = null,
  permissions,
}) {
  return Object.freeze({
    id,
    version,
    contractVersion: PROVIDER_CONTRACT_VERSION,
    platforms: Object.freeze([...platforms]),
    capabilities: Object.freeze([...capabilities]),
    minimumCoreVersion,
    extensionCompatibility: extensionCompatibility
      ? Object.freeze({ ...extensionCompatibility })
      : null,
    permissions: Object.freeze([...permissions]),
  });
}

function providerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

class YouTubeProvider {
  constructor(wrapper, { minimumCoreVersion = DEFAULT_CORE_VERSION } = {}) {
    this.manifest = providerManifest({
      id: "youtube",
      version: "1.0.0",
      platforms: ["youtube"],
      capabilities: ["format-analysis", "playlists", "subtitles", "thumbnails"],
      minimumCoreVersion,
      permissions: ["yt-dlp.subprocess", "application.temp.write"],
    });
    this.id = this.manifest.id;
    this.wrapper = wrapper;
  }
  supports(url) {
    return socialSite(url) === "youtube";
  }
  async initialize() {}
  async getFormats(url, request = {}) {
    const [result, tools] = await Promise.all([
      this.wrapper.getFormats(url, request),
      this.wrapper.availability(),
    ]);
    return { result, tools };
  }
  getPlaylist(url, request) {
    return this.wrapper.getPlaylist(url, request);
  }
  async shutdown() {}
}

// The browser is the observation layer for social posts. This provider gets
// only the active-post capture callbacks it needs; it has no direct access to
// the database, renderer, filesystem, credentials or download queue.
class BrowserPlaybackProvider {
  constructor(platform, { minimumCoreVersion = DEFAULT_CORE_VERSION } = {}) {
    if (!SOCIAL_PLATFORMS.includes(platform))
      throw new Error(`Unsupported browser playback provider: ${platform}`);
    this.platform = platform;
    this.manifest = providerManifest({
      id: platform,
      version: "1.0.0",
      platforms: [platform],
      capabilities: [
        "active-playback-capture",
        "progressive-download-plan",
        "hls-vod-download-plan",
        "dash-vod-download-plan",
      ],
      minimumCoreVersion,
      extensionCompatibility: {
        minimumProtocol: EXTENSION_PROTOCOL,
        maximumProtocol: EXTENSION_PROTOCOL,
      },
      permissions: ["browser.active-playback.read"],
    });
    this.id = this.manifest.id;
  }
  supports(url) {
    return socialSite(url) === this.platform && Boolean(postLink(url, url));
  }
  async initialize() {}
  async getPlayback(url, { getCapture, waitForCapture, signal } = {}) {
    if (!this.supports(url))
      throw providerError(
        "PROVIDER_UNSUPPORTED_URL",
        "Open a canonical post on the selected social platform.",
      );
    let capture = getCapture?.(url);
    if (!capture) {
      try {
        capture = await waitForCapture?.(url, signal);
      } catch (error) {
        if (
          signal?.aborted ||
          error?.name === "AbortError" ||
          error?.code === "ABORT_ERR"
        )
          throw error;
        if (/No active browser capture/i.test(error?.message || ""))
          throw providerError(
            "BROWSER_CAPTURE_REQUIRED",
            "No active browser capture is available for this post. Play it in a connected browser, then retry.",
          );
        throw error;
      }
    }
    if (!capture || capture.site !== this.platform)
      throw providerError(
        "BROWSER_CAPTURE_REQUIRED",
        "No active browser playback is available for this post. Play it in a connected browser, then retry.",
      );
    if (!["progressive", "hls", "dash"].includes(capture.sourceType))
      throw providerError(
        "MEDIA_MANIFEST_UNSUPPORTED",
        "This post uses a media stream that Downbound cannot safely download yet.",
      );
    if (
      !Number.isInteger(capture.extensionProtocol) ||
      capture.extensionProtocol <
        this.manifest.extensionCompatibility.minimumProtocol ||
      capture.extensionProtocol >
        this.manifest.extensionCompatibility.maximumProtocol
    )
      throw providerError(
        "BROWSER_EXTENSION_UPDATE_REQUIRED",
        "Update the Downbound browser extension to capture this video safely.",
      );
    return capture;
  }
  async shutdown() {}
}

function diagnosticState(error) {
  if (error?.code === "BROWSER_CAPTURE_REQUIRED")
    return { state: "browser-session-required", code: error.code };
  if (error?.code === "BROWSER_EXTENSION_UPDATE_REQUIRED")
    return { state: "incompatible", code: error.code };
  if (
    error?.code === "PROVIDER_UNSUPPORTED_URL" ||
    error?.code === "MEDIA_MANIFEST_UNSUPPORTED"
  )
    return { state: "unsupported", code: error.code };
  return {
    state: "temporarily-unavailable",
    code:
      typeof error?.code === "string"
        ? error.code.slice(0, 64)
        : "PROVIDER_FAILED",
  };
}

class MediaProviderRegistry {
  constructor({
    youtube,
    socialProviders = [],
    coreVersion = DEFAULT_CORE_VERSION,
    now = () => Date.now(),
  } = {}) {
    this.coreVersion = coreVersion;
    this.now = now;
    this.providers = [];
    this.byId = new Map();
    this.initializations = new Map();
    this.health = new Map();
    for (const provider of [youtube, ...socialProviders].filter(Boolean))
      this.register(provider);
  }
  register(provider) {
    const manifest = provider?.manifest;
    if (
      !manifest ||
      !/^[a-z][a-z0-9-]{1,31}$/.test(manifest.id || "") ||
      !isValidVersion(manifest.version) ||
      !isValidVersion(manifest.minimumCoreVersion) ||
      manifest.contractVersion !== PROVIDER_CONTRACT_VERSION ||
      !Array.isArray(manifest.platforms) ||
      !manifest.platforms.length ||
      manifest.platforms.some(
        (platform) => typeof platform !== "string" || !platform,
      ) ||
      !Array.isArray(manifest.capabilities) ||
      manifest.capabilities.some(
        (capability) => typeof capability !== "string" || !capability,
      ) ||
      !Array.isArray(manifest.permissions) ||
      manifest.permissions.some(
        (permission) => typeof permission !== "string" || !permission,
      ) ||
      typeof provider.supports !== "function" ||
      typeof provider.initialize !== "function" ||
      typeof provider.shutdown !== "function"
    )
      throw providerError(
        "PROVIDER_CONTRACT_INVALID",
        "The media provider contract is invalid.",
      );
    if (this.byId.has(manifest.id))
      throw providerError(
        "PROVIDER_ID_DUPLICATE",
        "A media provider ID is registered more than once.",
      );
    this.byId.set(manifest.id, provider);
    this.providers.push(provider);
    this.health.set(manifest.id, {
      state: "not-checked",
      code: null,
      lastCheckedAt: null,
    });
    return provider;
  }
  resolve(url) {
    return this.resolveDetailed(url).provider;
  }
  // Ordered extraction candidates. The first supporting provider is always
  // primary. Later providers are added only while each preceding provider
  // explicitly allows fallback for this URL (allowsFallback); an incompatible
  // provider ends the chain. No provider is attempted merely for being last.
  candidatesDetailed(url) {
    const first = this.resolveDetailed(url);
    if (!first.provider) return { candidates: [], diagnostics: first.diagnostics };
    const candidates = [first.provider];
    let previous = first.provider;
    for (const provider of this.providers.slice(this.providers.indexOf(first.provider) + 1)) {
      if (typeof previous.allowsFallback !== "function" || previous.allowsFallback(url) !== true) break;
      if (!provider.supports(url)) continue;
      const compatibility = compareVersions(this.coreVersion, provider.manifest.minimumCoreVersion);
      if (compatibility === null || compatibility < 0) break;
      candidates.push(provider);
      previous = provider;
    }
    return {
      candidates,
      diagnostics: { ...first.diagnostics, candidateProviderIds: candidates.map((provider) => provider.id) },
    };
  }
  resolveDetailed(url) {
    const attempts = [];
    for (const provider of this.providers) {
      const supported = provider.supports(url);
      attempts.push({ id: provider.id, supported });
      if (!supported) continue;
      const compatibility = compareVersions(
        this.coreVersion,
        provider.manifest.minimumCoreVersion,
      );
      if (compatibility === null || compatibility < 0) {
        this.setHealth(provider.id, {
          state: "unsupported",
          code:
            compatibility === null
              ? "CORE_VERSION_INVALID"
              : "CORE_VERSION_TOO_OLD",
        });
        return {
          provider: null,
          diagnostics: providerResolutionDiagnostics(url, attempts, {
            incompatibleProviderId: provider.id,
          }),
        };
      }
      return {
        provider,
        diagnostics: providerResolutionDiagnostics(url, attempts, {
          selectedProviderId: provider.id,
        }),
      };
    }
    return {
      provider: null,
      diagnostics: providerResolutionDiagnostics(url, attempts),
    };
  }
  async initialize(provider, context = {}) {
    if (!provider || this.byId.get(provider.id) !== provider)
      throw providerError(
        "PROVIDER_NOT_REGISTERED",
        "The media provider is not registered.",
      );
    const existing = this.initializations.get(provider.id);
    if (existing) return existing;
    const task = Promise.resolve()
      .then(() => provider.initialize(context))
      .then(() => {
        this.setHealth(provider.id, {
          state: "healthy",
          code: null,
          lastCheckedAt: this.now(),
        });
        return provider;
      })
      .catch((error) => {
        this.recordFailure(provider.id, error);
        throw error;
      })
      .finally(() => this.initializations.delete(provider.id));
    this.initializations.set(provider.id, task);
    return task;
  }
  recordSuccess(id) {
    if (!this.byId.has(id)) return;
    this.setHealth(id, {
      state: "healthy",
      code: null,
      lastCheckedAt: this.now(),
    });
  }
  recordFailure(id, error) {
    if (!this.byId.has(id)) return;
    this.setHealth(id, {
      ...diagnosticState(error),
      lastCheckedAt: this.now(),
    });
  }
  setHealth(id, state) {
    if (!this.byId.has(id)) return false;
    this.health.set(id, Object.freeze({ ...state }));
    return true;
  }
  status() {
    return this.providers.map((provider) => ({
      ...provider.manifest,
      health: { ...this.health.get(provider.id) },
    }));
  }
  async shutdown() {
    const initialized = this.providers.filter(
      (provider) => this.health.get(provider.id)?.state === "healthy",
    );
    const results = await Promise.allSettled(
      initialized.reverse().map((provider) => provider.shutdown()),
    );
    results.forEach((result, index) => {
      if (result.status === "rejected")
        this.recordFailure(initialized[index].id, result.reason);
    });
  }
  static browserSocialProviders(options) {
    return SOCIAL_PLATFORMS.map(
      (platform) => new BrowserPlaybackProvider(platform, options),
    );
  }
}

function providerResolutionDiagnostics(rawUrl, attempts, extra = {}) {
  let url = null;
  try {
    url = new URL(rawUrl);
  } catch {}
  return Object.freeze({
    protocol: url?.protocol || "invalid",
    host: url?.hostname || "",
    hasPort: Boolean(url?.port),
    hasCredentials: Boolean(url?.username || url?.password),
    hasQuery: Boolean(url?.search),
    hasFragment: Boolean(url?.hash),
    providerAttempts: Object.freeze(attempts.map((entry) => Object.freeze({ ...entry }))),
    ...extra,
  });
}

module.exports = {
  MediaProviderRegistry,
  YouTubeProvider,
  BrowserPlaybackProvider,
  SOCIAL_PLATFORMS: new Set(SOCIAL_PLATFORMS),
  PROVIDER_CONTRACT_VERSION,
  providerManifest,
  EXTENSION_PROTOCOL,
  compareVersions,
  isValidVersion,
};
