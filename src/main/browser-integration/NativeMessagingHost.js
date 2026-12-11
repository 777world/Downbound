const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const {
  getBrowser,
  browsers,
  CHROMIUM_ID,
  FIREFOX_ID,
  HOST_ID,
} = require("./catalog");
const { browserBridgeDirectory } = require("./DesktopExitMarker");
const { existsSync } = require("node:fs");
const NATIVE_EXE = "Downbound.NativeHost.exe";

// The default installed Windows application already owns a native launcher.
// Restrict consolidation to the standard profile and installed NSIS marker;
// portable, Store, MSI, development and migrated profiles retain their
// independently configured launcher.
function installedWindowsLauncher({ userDataPath, appPath, binPath,
    isPackaged, platform = process.platform, appData = process.env.APPDATA,
    exists = existsSync } = {}) {
  if (platform !== "win32" || !isPackaged || !appData || !appPath || !binPath ||
      path.resolve(userDataPath || ".").toLowerCase() !== path.resolve(appData, "downbound").toLowerCase() ||
      path.basename(appPath).toLowerCase() !== "downbound.exe") return null;
  const resources = path.join(path.dirname(appPath), "resources");
  if (path.resolve(binPath).toLowerCase() !== path.join(resources, "bin").toLowerCase() ||
      !exists(path.join(resources, "downbound-github-updates"))) return null;
  return path.join(binPath, NATIVE_EXE);
}
const exec = promisify(execFile);
const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

class NativeMessagingHost {
  constructor({
    userDataPath,
    appPath = process.execPath,
    isPackaged = false,
    binPath,
    token,
    port = 29615,
    platform = process.platform,
    home = os.homedir(),
    run = exec,
    registryViews = process.arch === "x64" ? ["64", "32"] : ["32"],
    appData = process.env.APPDATA,
  } = {}) {
    Object.assign(this, {
      userDataPath,
      appPath,
      isPackaged,
      binPath,
      token,
      port,
      platform,
      home,
      run,
      registryViews,
    });
    this.base = browserBridgeDirectory(userDataPath, platform);
    this.installedLauncher = installedWindowsLauncher({userDataPath, appPath, binPath, isPackaged, platform, appData});
    this.sourceHost = isPackaged
      ? path.join(
          process.resourcesPath ||
            path.join(path.dirname(appPath), "resources"),
          "native-host",
          "native-host.js",
        )
      : path.resolve(__dirname, "native-host.js");
  }
  manifestFile(browserId) {
    const browser = getBrowser(browserId);
    if (this.platform === "win32")
      return path.join(this.base, `${HOST_ID}.${browser.family}.json`);
    if (browser.family === "firefox")
      return path.join(
        this.home,
        ...(this.platform === "darwin"
          ? [
              "Library",
              "Application Support",
              "Mozilla",
              "NativeMessagingHosts",
            ]
          : [".mozilla", "native-messaging-hosts"]),
        `${HOST_ID}.json`,
      );
    return path.join(
      this.home,
      ...(this.platform === "darwin"
        ? [
            "Library",
            "Application Support",
            browser.id === "chrome" ? "Google/Chrome" : browser.mac,
            "NativeMessagingHosts",
          ]
        : [".config", browser.config, "NativeMessagingHosts"]),
      `${HOST_ID}.json`,
    );
  }
  async prepareLauncher() {
    if (!this.token)
      throw new Error("The browser bridge identity has not been initialized.");
    await fs.access(this.sourceHost).catch(() => {
      throw new Error(
        "The native bridge script is missing. Reinstall the complete Downbound package.",
      );
    });
    await fs.mkdir(this.base, { recursive: true });
    const config = path.join(this.base, "bridge-config.json");
    await fs.writeFile(
      config,
      JSON.stringify(
        {
          token: this.token,
          port: this.port,
          executable: this.appPath,
          script: this.sourceHost,
          appPath: this.isPackaged ? this.appPath : null,
          desktopExitMarker: path.join(this.base, "desktop-exit.json"),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    if (this.platform === "win32") {
      const launcher = path.join(this.base, "Downbound.NativeHost.exe");
      const source = path.join(this.binPath || "", "Downbound.NativeHost.exe");
      await fs.access(source).catch(() => {
        throw new Error(
          "The Windows native-host executable is missing. Run scripts/windows/build-native-host.ps1 or reinstall Downbound.",
        );
      });
      if (this.installedLauncher) return this.installedLauncher;
      // Do not replace a running host when identical; Windows locks active EXEs.
      const [newFile, oldFile] = await Promise.all([
        fs.readFile(source),
        fs.readFile(launcher).catch(() => null),
      ]);
      if (!oldFile || !newFile.equals(oldFile)) {
        // CopyFile retains MSI's read-only attribute. Our per-user launcher
        // must remain replaceable on upgrade; never chmod the installed source.
        if (oldFile) await fs.chmod(launcher, 0o700);
        await fs.copyFile(source, launcher);
        await fs.chmod(launcher, 0o700);
      }
      return launcher;
    }
    const launcher = path.join(this.base, "downbound-native-host");
    const runAsNode = this.isPackaged || !!process.versions.electron;
    const command = `#!/bin/sh\n${runAsNode ? "export ELECTRON_RUN_AS_NODE=1\n" : ""}exec ${shellQuote(this.appPath)} ${shellQuote(this.sourceHost)} --config ${shellQuote(config)}\n`;
    await fs.writeFile(launcher, command, { mode: 0o700 });
    await fs.chmod(launcher, 0o700);
    return launcher;
  }
  async register(browserId) {
    const browser = getBrowser(browserId);
    const launcher = await this.prepareLauncher();
    const manifest = {
      name: HOST_ID,
      description:
        "Downbound Browser Bridge — connects the extension to the desktop app",
      path: launcher,
      type: "stdio",
      ...(browser.family === "firefox"
        ? { allowed_extensions: [FIREFOX_ID] }
        : { allowed_origins: [`chrome-extension://${CHROMIUM_ID}/`] }),
    };
    const file = this.manifestFile(browserId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(manifest, null, 2), {
      mode: 0o600,
    });
    if (this.platform === "win32") {
      // Different vendor keys are independent. Keep registry views of the
      // same vendor serialized because Windows can alias shared HKCU views.
      const results = await Promise.all(browser.registry.map(async (vendor) => {
        const failures = [];
          const key = `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\${HOST_ID}`;
          for (const view of this.registryViews) {
            try {
              await this.run(
                "reg.exe",
                [
                  "add",
                  key,
                  "/ve",
                  "/t",
                  "REG_SZ",
                  "/d",
                  file,
                  "/f",
                  `/reg:${view}`,
                ],
                { windowsHide: true },
              );
            } catch (error) {
              failures.push(`${vendor} ${view}-bit: ${error.message}`);
            }
          }
        return failures;
      }));
      const failures = results.flat();
      // Partial registration is useful for some browsers, but it must not be
      // reported as a completely healthy fallback. Direct provisioning remains
      // usable and the caller records this as a non-fatal native warning.
      if (failures.length)
        throw new Error(
          `Native fallback registration is incomplete for ${browser.name} (${failures.join("; ")}).`,
        );
    }
    return {
      registered: true,
      browserId,
      path: file,
      hostPath: launcher,
      note: "Native host registered for the current user. This does not install or enable the browser extension. Open its popup to verify a real connection.",
    };
  }
  async check(browserId) {
    const browser = getBrowser(browserId);
    const file = this.manifestFile(browserId);
    try {
      const manifest = JSON.parse(await fs.readFile(file, "utf8"));
      await fs.access(manifest.path);
      if (this.platform === "win32") {
        const expected = this.installedLauncher || path.join(this.base, NATIVE_EXE);
        if (path.resolve(manifest.path).toLowerCase() !== path.resolve(expected).toLowerCase())
          return { registered: false, path: file };
        const registrations = [];
        for (const vendor of browser.registry) {
          const key = `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\${HOST_ID}`;
          for (const view of this.registryViews) {
            try {
              const result = await this.run(
                "reg.exe",
                ["query", key, "/ve", `/reg:${view}`],
                { windowsHide: true },
              );
              if (result.stdout.toLowerCase().includes(file.toLowerCase()))
                registrations.push({ vendor, view });
            } catch {
              /* absent */
            }
          }
        }
        const expectedRegistrations =
          browser.registry.length * this.registryViews.length;
        return {
          registered:
            manifest.name === HOST_ID &&
            registrations.length === expectedRegistrations,
          path: file,
          registrations,
          expectedRegistrations,
        };
      }
      return { registered: manifest.name === HOST_ID, path: file };
    } catch {
      return { registered: false, path: file };
    }
  }
  async removeRedundantWindowsLauncher() {
    if (!this.installedLauncher) return;
    // Both manifest families must reference the packaged executable before
    // removing the former duplicate. Never delete a foreign or linked file.
    for (const family of ["chromium", "firefox"]) {
      const manifest = JSON.parse(await fs.readFile(path.join(this.base, `${HOST_ID}.${family}.json`), "utf8"));
      if (path.resolve(manifest.path).toLowerCase() !== path.resolve(this.installedLauncher).toLowerCase())
        return;
    }
    const duplicate = path.join(this.base, NATIVE_EXE);
    const stat = await fs.lstat(duplicate).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (stat?.isFile() && !stat.isSymbolicLink()) await fs.rm(duplicate, {force:true});
  }
  async removeLegacyWindowsBridge() {
    if (this.platform !== "win32") return;
    // The current bridge directory is live. Only clean the legacy directory.
    const legacy = path.join(this.userDataPath, "native-messaging");
    const stat = await fs.lstat(legacy).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
    for (const name of [
      "Downbound.NativeHost.exe",
      "bridge-config.json",
      "desktop-exit.json",
      `${HOST_ID}.chromium.json`,
      `${HOST_ID}.firefox.json`,
    ]) {
      await fs.rm(path.join(legacy, name), { force: true });
    }
    await fs.rmdir(legacy).catch((error) => {
      if (!["ENOENT", "ENOTEMPTY"].includes(error.code)) throw error;
    });
  }
  async unregisterAll() {
    const errors = [];
    for (const browser of browsers) {
      const file = this.manifestFile(browser.id);
      if (this.platform === "win32") {
        for (const vendor of browser.registry) {
          const key = `HKCU\\Software\\${vendor}\\NativeMessagingHosts\\${HOST_ID}`;
          for (const view of this.registryViews) {
            let stdout;
            try {
              ({ stdout } = await this.run(
                "reg.exe",
                ["query", key, "/ve", `/reg:${view}`],
                { windowsHide: true },
              ));
            } catch {
              continue; // absent or already removed
            }
            const registered = stdout.match(/REG_SZ\s+(.+)$/m)?.[1]?.trim();
            const legacy = path.join(
              this.userDataPath,
              "native-messaging",
              `${HOST_ID}.${browser.family}.json`,
            );
            if (
              !registered ||
              ![file, legacy].some(
                (owned) =>
                  path.win32.normalize(registered).toLowerCase() ===
                  path.win32.normalize(owned).toLowerCase(),
              )
            )
              continue;
            try {
              await this.run("reg.exe", ["delete", key, "/f", `/reg:${view}`], {
                windowsHide: true,
              });
            } catch (error) {
              errors.push(`${vendor} ${view}-bit: ${error.message}`);
            }
          }
        }
      } else {
        try {
          const manifest = JSON.parse(await fs.readFile(file, "utf8"));
          if (manifest.path.startsWith(this.base + path.sep))
            await fs.rm(file, { force: true });
        } catch {
          /* absent */
        }
      }
    }
    await fs
      .rm(this.base, {
        force: true,
        recursive: true,
        maxRetries: 10,
        retryDelay: 150,
      })
      .catch((error) => errors.push(error.message));
    await this.removeLegacyWindowsBridge().catch((error) =>
      errors.push(error.message),
    );
    return { removed: errors.length === 0, errors };
  }
}
module.exports = { NativeMessagingHost, shellQuote, installedWindowsLauncher };
