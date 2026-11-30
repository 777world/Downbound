const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { Updater } = require("tuf-js");
const { compareVersions, isValidVersion } = require("./MediaProviderRegistry");

const MAX_MANIFEST_BYTES = 32 * 1024;
const MAX_PROVIDER_BYTES = 16 * 1024 * 1024;
const SAFE_PROVIDER_ID = /^[a-z][a-z0-9-]{1,31}$/;
const WASM_HEADER = Buffer.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
]);

function updateError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function allowedBaseUrl(value, allowHttpForTests) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" ||
        (allowHttpForTests &&
          url.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

function exactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

function safeTargetPath(value, expectedProviderId, expectedVersion, kind) {
  if (
    typeof value !== "string" ||
    value.includes("\\") ||
    value.startsWith("/")
  )
    return false;
  if (value.split("/").some((part) => !part || part === "." || part === ".."))
    return false;
  const expected =
    kind === "manifest"
      ? `providers/${expectedProviderId}/manifest.json`
      : `providers/${expectedProviderId}/${expectedVersion}/provider.wasm`;
  return value === expected;
}

function parseProviderManifest(
  buffer,
  provider,
  coreVersion,
  extensionProtocol,
) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_MANIFEST_BYTES)
    throw updateError(
      "PROVIDER_MANIFEST_INVALID",
      "Provider metadata is too large.",
    );
  let manifest;
  try {
    manifest = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(buffer),
    );
  } catch {
    throw updateError(
      "PROVIDER_MANIFEST_INVALID",
      "Provider metadata is not valid UTF-8 JSON.",
    );
  }

  if (
    !exactKeys(manifest, [
      "schemaVersion",
      "providerId",
      "version",
      "contractVersion",
      "minimumCoreVersion",
      "platforms",
      "capabilities",
      "permissions",
      "extensionCompatibility",
      "artifact",
    ]) ||
    manifest.schemaVersion !== 1 ||
    manifest.providerId !== provider.id ||
    !isValidVersion(manifest.version) ||
    !isValidVersion(manifest.minimumCoreVersion) ||
    manifest.contractVersion !== provider.manifest.contractVersion ||
    !Array.isArray(manifest.platforms) ||
    manifest.platforms.length !== provider.manifest.platforms.length ||
    manifest.platforms.some(
      (value, index) => value !== provider.manifest.platforms[index],
    ) ||
    !Array.isArray(manifest.capabilities) ||
    manifest.capabilities.length !== provider.manifest.capabilities.length ||
    manifest.capabilities.some(
      (value, index) => value !== provider.manifest.capabilities[index],
    ) ||
    !Array.isArray(manifest.permissions) ||
    manifest.permissions.length !== provider.manifest.permissions.length ||
    manifest.permissions.some(
      (value, index) => value !== provider.manifest.permissions[index],
    )
  )
    throw updateError(
      "PROVIDER_MANIFEST_INVALID",
      "Provider metadata does not match its installed contract.",
    );

  const coreCompatibility = compareVersions(
    coreVersion,
    manifest.minimumCoreVersion,
  );
  if (coreCompatibility === null || coreCompatibility < 0)
    throw updateError(
      "PROVIDER_CORE_INCOMPATIBLE",
      "This provider update requires a newer Downbound version.",
    );

  const installedExtension = provider.manifest.extensionCompatibility;
  if (installedExtension) {
    if (
      !exactKeys(manifest.extensionCompatibility, [
        "minimumProtocol",
        "maximumProtocol",
      ]) ||
      !Number.isSafeInteger(manifest.extensionCompatibility.minimumProtocol) ||
      !Number.isSafeInteger(manifest.extensionCompatibility.maximumProtocol) ||
      manifest.extensionCompatibility.minimumProtocol < 1 ||
      manifest.extensionCompatibility.maximumProtocol <
        manifest.extensionCompatibility.minimumProtocol ||
      extensionProtocol < manifest.extensionCompatibility.minimumProtocol ||
      extensionProtocol > manifest.extensionCompatibility.maximumProtocol
    )
      throw updateError(
        "PROVIDER_EXTENSION_INCOMPATIBLE",
        "This provider update is incompatible with the installed browser extension.",
      );
  } else if (manifest.extensionCompatibility !== null) {
    throw updateError(
      "PROVIDER_MANIFEST_INVALID",
      "Provider metadata declares an unexpected browser-extension dependency.",
    );
  }

  if (
    !exactKeys(manifest.artifact, ["path", "format"]) ||
    manifest.artifact.format !== "wasm" ||
    !safeTargetPath(
      manifest.artifact.path,
      provider.id,
      manifest.version,
      "artifact",
    )
  )
    throw updateError(
      "PROVIDER_ARTIFACT_INVALID",
      "Provider update artifact is not an approved WebAssembly module.",
    );

  return Object.freeze({
    schemaVersion: manifest.schemaVersion,
    providerId: manifest.providerId,
    version: manifest.version,
    contractVersion: manifest.contractVersion,
    minimumCoreVersion: manifest.minimumCoreVersion,
    platforms: Object.freeze([...manifest.platforms]),
    capabilities: Object.freeze([...manifest.capabilities]),
    permissions: Object.freeze([...manifest.permissions]),
    extensionCompatibility: manifest.extensionCompatibility
      ? Object.freeze({ ...manifest.extensionCompatibility })
      : null,
    artifact: Object.freeze({ ...manifest.artifact }),
  });
}

function cleanErrorCode(error) {
  const code =
    typeof error?.code === "string" ? error.code : "PROVIDER_UPDATE_FAILED";
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : "PROVIDER_UPDATE_FAILED";
}

class ProviderUpdateManager {
  constructor({
    registry,
    storagePath,
    trustedRootPath,
    metadataBaseUrl,
    targetBaseUrl,
    coreVersion,
    extensionProtocol = 2,
    allowHttpForTests = false,
    updaterFactory = (options) => new Updater(options),
    now = () => Date.now(),
  } = {}) {
    this.registry = registry;
    this.storagePath = storagePath ? path.resolve(storagePath) : null;
    this.metadataDir = this.storagePath
      ? path.join(this.storagePath, "metadata")
      : null;
    this.trustedRootPath = trustedRootPath
      ? path.resolve(trustedRootPath)
      : null;
    this.metadataBaseUrl = metadataBaseUrl;
    this.targetBaseUrl = targetBaseUrl;
    this.coreVersion = coreVersion;
    this.extensionProtocol = extensionProtocol;
    this.allowHttpForTests = allowHttpForTests;
    this.updaterFactory = updaterFactory;
    this.now = now;
    this.updater = null;
    this.initializingUpdater = null;
    this.refreshTask = null;
    this.providerOperations = new Map();
    this.stagingOperations = new Map();
    this.availableManifests = new Map();
    this.states = new Map();
  }

  configured() {
    return Boolean(
      this.registry &&
      this.storagePath &&
      this.trustedRootPath &&
      allowedBaseUrl(this.metadataBaseUrl, this.allowHttpForTests) &&
      allowedBaseUrl(this.targetBaseUrl, this.allowHttpForTests),
    );
  }

  getProvider(providerId) {
    const provider = this.registry?.byId?.get(providerId);
    if (!provider)
      throw updateError(
        "PROVIDER_UNKNOWN",
        "The requested media provider is not registered.",
      );
    if (provider.id === "youtube")
      throw updateError(
        "PROVIDER_UPDATES_NOT_SUPPORTED",
        "YouTube extraction remains managed by the separate yt-dlp update path.",
      );
    return provider;
  }

  status(providerId) {
    const provider = this.registry?.byId?.get(providerId);
    if (!provider)
      throw updateError(
        "PROVIDER_UNKNOWN",
        "The requested media provider is not registered.",
      );
    if (provider.id === "youtube")
      return {
        providerId: provider.id,
        installedVersion: provider.manifest.version,
        state: "not-applicable",
        availableVersion: null,
        stagedVersion: null,
        code: "YTDLP_MANAGED_SEPARATELY",
        lastCheckedAt: null,
      };
    return {
      providerId: provider.id,
      installedVersion: provider.manifest.version,
      state:
        this.states.get(provider.id)?.state ||
        (this.configured() ? "idle" : "unconfigured"),
      availableVersion: this.states.get(provider.id)?.availableVersion || null,
      stagedVersion: this.states.get(provider.id)?.stagedVersion || null,
      code:
        this.states.get(provider.id)?.code ||
        (this.configured() ? null : "PROVIDER_UPDATES_UNCONFIGURED"),
      lastCheckedAt: this.states.get(provider.id)?.lastCheckedAt ?? null,
    };
  }

  setState(providerId, state) {
    this.states.set(providerId, Object.freeze({ ...state }));
  }

  async initialize() {
    if (!this.storagePath) return;
    let storageStat;
    try {
      storageStat = await fs.lstat(this.storagePath);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (!storageStat.isDirectory() || storageStat.isSymbolicLink()) return;
    let entries;
    try {
      entries = await fs.readdir(this.storagePath, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (
        !entry.name.startsWith("verify-") ||
        (!entry.isDirectory() && !entry.isSymbolicLink())
      )
        continue;
      await fs.rm(path.join(this.storagePath, entry.name), {
        recursive: true,
        force: true,
      });
    }
    const stagedRoot = path.join(this.storagePath, "staged");
    let stagedRootStat;
    try {
      stagedRootStat = await fs.lstat(stagedRoot);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (!stagedRootStat.isDirectory() || stagedRootStat.isSymbolicLink())
      return;
    let providers;
    try {
      providers = await fs.readdir(stagedRoot, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const providerEntry of providers) {
      if (!providerEntry.isDirectory()) continue;
      const providerDir = path.join(stagedRoot, providerEntry.name);
      const stages = await fs.readdir(providerDir, { withFileTypes: true });
      for (const stage of stages) {
        if (
          stage.name.startsWith(".staging-") &&
          (stage.isDirectory() || stage.isSymbolicLink())
        )
          await fs.rm(path.join(providerDir, stage.name), {
            recursive: true,
            force: true,
          });
      }
    }
  }

  async getUpdater() {
    if (!this.configured())
      throw updateError(
        "PROVIDER_UPDATES_UNCONFIGURED",
        "Signed provider updates are not configured in this build.",
      );
    if (this.updater) return this.updater;
    if (this.initializingUpdater) return this.initializingUpdater;
    this.initializingUpdater = (async () => {
      await fs.mkdir(this.storagePath, { recursive: true });
      await fs.mkdir(this.metadataDir, { recursive: true });
      const storageRealPath = await fs.realpath(this.storagePath);
      const metadataRealPath = await fs.realpath(this.metadataDir);
      const metadataRelativePath = path.relative(
        storageRealPath,
        metadataRealPath,
      );
      if (
        metadataRelativePath === ".." ||
        metadataRelativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(metadataRelativePath)
      )
        throw updateError(
          "PROVIDER_METADATA_PATH_INVALID",
          "The provider metadata cache resolves outside Downbound storage.",
        );
      const rootBytes = await fs.readFile(this.trustedRootPath);
      if (rootBytes.length > 512 * 1024)
        throw updateError(
          "PROVIDER_TRUST_ROOT_INVALID",
          "The trusted update root exceeds the allowed size.",
        );
      // The application-supplied root is the trust bootstrap. Never accept a
      // user-data copy as the initial root; TUF validates any rotation from it.
      const bootstrapPath = path.join(
        this.metadataDir,
        `.root-${randomUUID()}.tmp`,
      );
      await fs.writeFile(bootstrapPath, rootBytes, { flag: "wx", mode: 0o600 });
      await fs.rename(bootstrapPath, path.join(this.metadataDir, "root.json"));
      this.updater = this.updaterFactory({
        metadataDir: this.metadataDir,
        metadataBaseUrl: this.metadataBaseUrl,
        targetDir: path.join(this.storagePath, "downloads"),
        targetBaseUrl: this.targetBaseUrl,
        config: {
          fetchTimeout: 8000,
          fetchRetry: 1,
          rootMaxLength: 512 * 1024,
        },
      });
      return this.updater;
    })();
    try {
      return await this.initializingUpdater;
    } finally {
      this.initializingUpdater = null;
    }
  }

  async refresh() {
    if (this.refreshTask) return this.refreshTask;
    this.refreshTask = (async () => (await this.getUpdater()).refresh())();
    try {
      await this.refreshTask;
    } finally {
      this.refreshTask = null;
    }
  }

  async readVerifiedTarget(updater, targetInfo, maxBytes, label) {
    if (
      !targetInfo ||
      !Number.isSafeInteger(targetInfo.length) ||
      targetInfo.length < 1 ||
      targetInfo.length > maxBytes ||
      !targetInfo.hashes?.sha256
    )
      throw updateError(
        "PROVIDER_TARGET_INVALID",
        `The signed ${label} target has invalid size or hash metadata.`,
      );
    const tempDir = await fs.mkdtemp(path.join(this.storagePath, "verify-"));
    try {
      const filePath = path.join(tempDir, "target.bin");
      await updater.downloadTarget(targetInfo, filePath);
      const bytes = await fs.readFile(filePath);
      if (bytes.length !== targetInfo.length)
        throw updateError(
          "PROVIDER_TARGET_INVALID",
          `The signed ${label} target has an unexpected size.`,
        );
      return bytes;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  async checkForUpdate(providerId) {
    const active = this.providerOperations.get(providerId);
    if (active) return active;
    const provider = this.getProvider(providerId);
    const operation = (async () => {
      this.setState(providerId, { state: "checking", lastCheckedAt: null });
      try {
        await this.refresh();
        const updater = await this.getUpdater();
        const manifestPath = `providers/${provider.id}/manifest.json`;
        const target = await updater.getTargetInfo(manifestPath);
        if (!target)
          throw updateError(
            "PROVIDER_UPDATE_NOT_FOUND",
            "No signed update is published for this provider.",
          );
        if (!safeTargetPath(target.path, provider.id, null, "manifest"))
          throw updateError(
            "PROVIDER_TARGET_INVALID",
            "The provider manifest target path is invalid.",
          );
        const bytes = await this.readVerifiedTarget(
          updater,
          target,
          MAX_MANIFEST_BYTES,
          "manifest",
        );
        const manifest = parseProviderManifest(
          bytes,
          provider,
          this.coreVersion,
          this.extensionProtocol,
        );
        const comparison = compareVersions(
          manifest.version,
          provider.manifest.version,
        );
        if (comparison === null)
          throw updateError(
            "PROVIDER_VERSION_INVALID",
            "The provider version could not be compared safely.",
          );
        const checkedAt = this.now();
        if (comparison <= 0) {
          this.availableManifests.delete(providerId);
          this.setState(providerId, {
            state: "current",
            lastCheckedAt: checkedAt,
          });
          return { ...this.status(providerId), manifest: null };
        }
        this.availableManifests.set(providerId, manifest);
        this.setState(providerId, {
          state: "update-available",
          availableVersion: manifest.version,
          lastCheckedAt: checkedAt,
        });
        return { ...this.status(providerId), manifest };
      } catch (error) {
        const code = cleanErrorCode(error);
        this.setState(providerId, {
          state:
            code === "PROVIDER_UPDATES_UNCONFIGURED"
              ? "unconfigured"
              : "temporarily-unavailable",
          code,
          lastCheckedAt: this.now(),
        });
        this.availableManifests.delete(providerId);
        throw error;
      }
    })();
    this.providerOperations.set(providerId, operation);
    try {
      return await operation;
    } finally {
      if (this.providerOperations.get(providerId) === operation)
        this.providerOperations.delete(providerId);
    }
  }

  async stageUpdate(providerId) {
    const active = this.stagingOperations.get(providerId);
    if (active) return active;
    const provider = this.getProvider(providerId);
    const operation = (async () => {
      let manifest = this.availableManifests.get(providerId);
      if (
        !manifest ||
        this.states.get(providerId)?.state !== "update-available"
      ) {
        const checked = await this.checkForUpdate(providerId);
        manifest = checked.manifest;
      }
      if (!manifest)
        throw updateError(
          "PROVIDER_UPDATE_NOT_AVAILABLE",
          "No newer compatible provider update is available.",
        );
      try {
        const updater = await this.getUpdater();
        const target = await updater.getTargetInfo(manifest.artifact.path);
        if (
          !target ||
          !safeTargetPath(
            target.path,
            provider.id,
            manifest.version,
            "artifact",
          )
        )
          throw updateError(
            "PROVIDER_TARGET_INVALID",
            "The signed provider artifact target path is invalid.",
          );
        if (
          target.length < WASM_HEADER.length ||
          target.length > MAX_PROVIDER_BYTES
        )
          throw updateError(
            "PROVIDER_ARTIFACT_INVALID",
            "The provider artifact size is outside the allowed range.",
          );
        const artifact = await this.readVerifiedTarget(
          updater,
          target,
          MAX_PROVIDER_BYTES,
          "artifact",
        );
        if (!artifact.subarray(0, WASM_HEADER.length).equals(WASM_HEADER))
          throw updateError(
            "PROVIDER_ARTIFACT_INVALID",
            "The provider artifact is not a valid WebAssembly module.",
          );
        try {
          await WebAssembly.compile(artifact);
        } catch {
          throw updateError(
            "PROVIDER_ARTIFACT_INVALID",
            "The provider artifact failed WebAssembly validation.",
          );
        }

        const stageRoot = path.join(this.storagePath, "staged", provider.id);
        await fs.mkdir(stageRoot, { recursive: true });
        const storageRealPath = await fs.realpath(this.storagePath);
        const stageRealPath = await fs.realpath(stageRoot);
        const stageRelativePath = path.relative(storageRealPath, stageRealPath);
        if (
          stageRelativePath === ".." ||
          stageRelativePath.startsWith(`..${path.sep}`) ||
          path.isAbsolute(stageRelativePath)
        )
          throw updateError(
            "PROVIDER_STAGE_PATH_INVALID",
            "The provider staging directory resolves outside Downbound storage.",
          );
        const stageDir = await fs.mkdtemp(path.join(stageRoot, ".staging-"));
        const partPath = path.join(stageDir, ".provider.wasm.part");
        const finalPath = path.join(stageDir, "provider.wasm");
        const receiptPartPath = path.join(stageDir, ".receipt.json.part");
        try {
          await fs.writeFile(partPath, artifact, { flag: "wx", mode: 0o600 });
          await fs.rename(partPath, finalPath);
          const receipt = {
            providerId: provider.id,
            version: manifest.version,
            artifactLength: artifact.length,
            artifactSha256: createHash("sha256").update(artifact).digest("hex"),
          };
          await fs.writeFile(receiptPartPath, JSON.stringify(receipt), {
            flag: "wx",
            mode: 0o600,
          });
          await fs.rename(receiptPartPath, path.join(stageDir, "receipt.json"));
          await fs.rename(
            stageDir,
            path.join(stageRoot, `${manifest.version}-${randomUUID()}`),
          );
        } catch (error) {
          await fs.rm(stageDir, { recursive: true, force: true });
          throw error;
        }
        this.setState(providerId, {
          state: "staged",
          availableVersion: manifest.version,
          stagedVersion: manifest.version,
          code: "PROVIDER_ACTIVATION_UNAVAILABLE",
          lastCheckedAt: this.now(),
        });
        return {
          ...this.status(providerId),
          activation: "disabled",
          reason:
            "A constrained provider runtime and production trust root are not configured.",
        };
      } catch (error) {
        const code = cleanErrorCode(error);
        this.setState(providerId, {
          state: "temporarily-unavailable",
          availableVersion: manifest.version,
          code,
          lastCheckedAt: this.now(),
        });
        throw error;
      }
    })();
    this.stagingOperations.set(providerId, operation);
    try {
      return await operation;
    } finally {
      if (this.stagingOperations.get(providerId) === operation)
        this.stagingOperations.delete(providerId);
    }
  }

  activate() {
    throw updateError(
      "PROVIDER_ACTIVATION_UNAVAILABLE",
      "Remote provider code cannot be activated until a constrained provider runtime has been implemented.",
    );
  }
}

module.exports = {
  ProviderUpdateManager,
  parseProviderManifest,
  safeTargetPath,
  MAX_MANIFEST_BYTES,
  MAX_PROVIDER_BYTES,
};
