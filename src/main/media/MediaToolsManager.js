const https = require("node:https");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const manifest = require("../../shared/tools-manifest.json");
const { SignedMediaToolUpdates } = require("./SignedMediaToolUpdates");
const { installedWindowsLauncher } = require("../browser-integration/NativeMessagingHost");

function managedInstalledTool({userDataPath,binPath,appPath,isPackaged,platform,
    appData=process.env.APPDATA,localAppData=process.env.LOCALAPPDATA}={}) {
  if (!localAppData || !installedWindowsLauncher({userDataPath,binPath,appPath,isPackaged,platform,appData}))
    return null;
  // Only the normal per-user installation is known to be writable. Do not
  // put mutable dependencies in Program Files, Store or portable packages.
  const expected=path.join(localAppData,"Programs","Downbound","Downbound.exe");
  return path.resolve(appPath).toLowerCase()===path.resolve(expected).toLowerCase()
    ? path.join(binPath,"yt-dlp.exe") : null;
}

const assetFor = (platform = process.platform, arch = process.arch) => {
  const asset = manifest.ytDlp.assets[`${platform}-${arch}`];
  if (!asset)
    throw new Error("Media downloading is not available for this platform.");
  return asset;
};

function openResponse(url, signal, redirects = 8) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Installation cancelled."));
    const request = https.get(
      url,
      {
        headers: { "User-Agent": "Downbound media tools installer" },
        signal,
      },
      (response) => {
        if (
          [301, 302, 303, 307, 308].includes(response.statusCode) &&
          response.headers.location
        ) {
          response.resume();
          if (redirects <= 0)
            return reject(
              new Error("Too many redirects while downloading yt-dlp."),
            );
          return resolve(
            openResponse(
              new URL(response.headers.location, url).href,
              signal,
              redirects - 1,
            ),
          );
        }
        if (response.statusCode !== 200) {
          response.resume();
          return reject(
            new Error(
              `yt-dlp download failed with HTTP ${response.statusCode}.`,
            ),
          );
        }
        resolve(response);
      },
    );
    request.setTimeout(60_000, () =>
      request.destroy(new Error("yt-dlp download timed out.")),
    );
    request.once("error", reject);
  });
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

class MediaToolsManager {
  constructor({
    userDataPath,
    binPath,
    platform = process.platform,
    arch = process.arch,
    toolManifest = manifest,
    responseFactory = openResponse,
    appPath = process.execPath,
    isPackaged = false,
    appData = process.env.APPDATA,
    localAppData = process.env.LOCALAPPDATA,
    signedUpdates = false,
  } = {}) {
    this.platform = platform;
    this.arch = arch;
    this.manifest = toolManifest;
    this.responseFactory = responseFactory;
    this.binPath = binPath || "";
    this.asset = this.manifest.ytDlp.assets[`${platform}-${arch}`] || null;
    this.legacyPath = userDataPath && this.asset
      ? path.join(userDataPath,"tools",this.asset.name) : "";
    this.installedPath = this.asset?.name === "yt-dlp.exe"
      ? managedInstalledTool({userDataPath,binPath,appPath,isPackaged,platform,appData,localAppData}) : null;
    this.managedPath = this.installedPath || this.legacyPath;
    this.activePath = null;
    this.updateAvailable = false;
    this.installController = null;
    this.version = this.manifest.ytDlp.version;
    this.signedUpdates = signedUpdates && userDataPath && platform === 'win32' && arch === 'x64' && toolManifest === manifest
      ? new SignedMediaToolUpdates({userDataPath, baseline: this.version, baselineHash: this.asset.sha256, responseFactory}) : null;
  }

  async initialize() {
    if (!this.asset) return this.status();
    if (this.signedUpdates) {
      const active = await this.signedUpdates.initialize();
      if (active) { this.activePath = active.executable; this.version = active.manifest.version; return this.status(); }
    }
    const asset = this.asset;
    if (
      this.managedPath &&
      (await this.verified(this.managedPath, asset.sha256))
    ) {
      this.activePath = this.managedPath;
      await this.cleanMigratedTools();
      return this.status();
    }
    // A verified tool from an older release or the installer upgrade staging
    // area is migrated atomically; never execute a recovery file directly.
    if (this.installedPath && this.legacyPath) {
      for (const source of [this.legacyPath,`${this.legacyPath}.upgrade-${asset.sha256}`]) {
        if (!(await this.regularFile(source)) || !(await this.verified(source,asset.sha256))) continue;
        const stage=`${this.managedPath}.migration-${randomUUID()}`;
        try {
          await fsp.copyFile(source,stage,fs.constants.COPYFILE_EXCL);
          if (!(await this.verified(stage,asset.sha256))) throw Error("Tool migration checksum mismatch");
          await fsp.rename(stage,this.managedPath);
          this.activePath=this.managedPath;
          await this.cleanMigratedTools();
          return this.status();
        } catch {
          await fsp.rm(stage,{force:true}).catch(()=>{});
          // Preserve a valid legacy executable if permissions or a live
          // process prevent moving it. The installed layout can retry later.
          if (source===this.legacyPath) {
            this.managedPath=this.legacyPath;
            this.activePath=source;
            return this.status();
          }
        }
      }
    }
    const bundled = path.join(
      this.binPath,
      this.platform === "win32"
        ? "yt-dlp.exe"
        : this.platform === "darwin"
          ? "yt-dlp_macos"
          : "yt-dlp",
    );
    if (await this.verified(bundled, asset.sha256)) this.activePath = bundled;
    const managedFileExists = this.managedPath
      ? await fsp.stat(this.managedPath).then((stat) => stat.isFile(), () => false)
      : false;
    // Keep a prior managed install visible as installed and offer a verified
    // repair/update when its checksum no longer matches the app-approved build.
    const legacyExists = this.installedPath && this.legacyPath &&
      await this.regularFile(this.legacyPath);
    const recoveryExists = this.installedPath && this.legacyPath &&
      (await fsp.readdir(path.dirname(this.legacyPath)).catch(()=>[]))
        .some(name=>/^yt-dlp\.exe\.upgrade-[a-f0-9]{64}$/i.test(name));
    this.updateAvailable = Boolean((managedFileExists || legacyExists || recoveryExists) && !this.activePath);
    return this.status();
  }

  async regularFile(file) {
    return fsp.lstat(file).then(stat=>stat.isFile()&&!stat.isSymbolicLink(),()=>false);
  }
  async cleanMigratedTools() {
    if (!this.installedPath || this.activePath !== this.installedPath || !this.legacyPath) return;
    const folder=path.dirname(this.legacyPath);
    const stat=await fsp.lstat(folder).catch(()=>null);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
    // The verified installed tool supersedes only Downbound's own previous
    // tool and upgrade recovery copies. Leave unrelated user files alone.
    for(const name of await fsp.readdir(folder).catch(()=>[])) {
      if(name!=="yt-dlp.exe"&&!/^yt-dlp\.exe\.(?:upgrade-[a-f0-9]{64}|previous-\d+-[a-f0-9-]{36})$/i.test(name)) continue;
      const candidate=path.join(folder,name);
      if(await this.regularFile(candidate)) await fsp.rm(candidate,{force:true}).catch(()=>{});
    }
    await fsp.rmdir(folder).catch(()=>{});
  }
  async verified(file, expected) {
    try {
      return (await sha256(file)) === expected;
    } catch {
      return false;
    }
  }

  status() {
    return {
      installed: Boolean(this.activePath) || this.updateAvailable,
      available: Boolean(this.activePath),
      version: this.activePath ? this.version : null,
      availableVersion: this.signedUpdates?.candidate?.manifest.version || (this.asset ? this.version : null),
      updateAvailable: this.updateAvailable || Boolean(this.signedUpdates?.candidate),
      independentUpdates: Boolean(this.signedUpdates),
      installing: Boolean(this.installController),
    };
  }

  executable() {
    return this.activePath;
  }

  async checkForUpdate() {
    if (!this.signedUpdates) throw Error('Independent media updates are unavailable on this platform.');
    if (this.installController) throw Error('Media tool installation is already running.');
    await this.signedUpdates.check();
    return this.status();
  }

  async install({ onProgress = () => {} } = {}) {
    if (this.installController || this.signedUpdates?.checkTask)
      throw new Error("yt-dlp installation or update check is already running.");
    if (!this.asset)
      throw new Error("Media downloading is not available for this platform.");
    const controller = new AbortController();
    this.installController = controller;
    if (this.signedUpdates?.candidate) {
      try {
        const active = await this.signedUpdates.install({signal: controller.signal, onProgress});
        this.activePath = active.executable;
        this.version = active.manifest.version;
        this.updateAvailable = false;
        return this.status();
      } finally { this.installController = null; }
    }
    if (this.signedUpdates?.active) { this.installController = null; throw Error('The verified media tool is already installed.'); }
    const asset = this.asset;
    const url = `https://github.com/${this.manifest.ytDlp.repository}/releases/download/${this.manifest.ytDlp.version}/${asset.name}`;
    const finalPath = this.managedPath;
    const tempPath = `${finalPath}.download-${process.pid}`;
    const backupPath = `${finalPath}.previous-${process.pid}-${randomUUID()}`;
    let oldMoved = false;
    try {
      if (!finalPath)
        throw new Error("The managed media tools folder is unavailable.");
      await fsp.mkdir(path.dirname(finalPath), { recursive: true });
      const response = await this.responseFactory(url, controller.signal);
      const total = Number(response.headers["content-length"]) || 0;
      let received = 0;
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          onProgress({
            received,
            total,
            fraction: total ? received / total : null,
          });
          callback(null, chunk);
        },
      });
      await pipeline(
        response,
        meter,
        fs.createWriteStream(tempPath, { flags: "wx" }),
        { signal: controller.signal },
      );
      const downloadedHash = await sha256(tempPath).catch(() => null);
      if (downloadedHash !== asset.sha256)
        throw new Error(
          `yt-dlp checksum verification failed (${downloadedHash || "unavailable"}). The downloaded file was discarded.`,
        );
      if (this.platform !== "win32") await fsp.chmod(tempPath, 0o755);
      try {
        await fsp.rename(finalPath, backupPath);
        oldMoved = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await fsp.rename(tempPath, finalPath);
      this.activePath = finalPath;
      this.updateAvailable = false;
      // A prior yt-dlp process may still hold the backup executable open on
      // Windows. Installation is already complete; defer that harmless cleanup.
      if (oldMoved) await fsp.rm(backupPath, { force: true }).catch(() => {});
      await this.cleanMigratedTools();
      return this.status();
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      if (oldMoved) await fsp.rename(backupPath, finalPath).catch(() => {});
      throw controller.signal.aborted
        ? new Error("yt-dlp installation cancelled.")
        : error;
    } finally {
      this.installController = null;
    }
  }

  cancel() {
    if (!this.installController) return false;
    this.installController.abort();
    return true;
  }
}

module.exports = { MediaToolsManager, assetFor, sha256, managedInstalledTool };
