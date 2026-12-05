const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { syncDirectory } = require("./durable-partials");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]+$/;

// MEGA decryption keys for unfinished downloads, sealed with the OS key store
// (Electron safeStorage: DPAPI on Windows), one file per download ID. Follows
// BrowserSessionVault. When encryption is unavailable nothing is written and
// the caller keeps the key in memory only; there is no plaintext fallback.
class MegaKeyVault {
  constructor({ userDataPath, safeStorage, platform = process.platform }) {
    this.folder = path.join(userDataPath, "mega-key-vault");
    this.safeStorage = safeStorage;
    this.platform = platform;
    this.removals = new Set();
  }

  entry(id) {
    if (!UUID.test(id)) throw new Error("Invalid MEGA download ID.");
    return path.join(this.folder, `${id}.sealed`);
  }

  async available() {
    if (!(await this.safeStorage?.isAsyncEncryptionAvailable?.())) return false;
    if (this.platform !== "linux") return true;
    return ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(
      this.safeStorage.getSelectedStorageBackend?.(),
    );
  }

  async store(id, publicUrl, key) {
    if (!KEY.test(key || "") || !(await this.available())) return false;
    const target = this.entry(id);
    const sealed = await this.safeStorage.encryptStringAsync(
      JSON.stringify({ id, url: publicUrl, key }),
    );
    await fs.mkdir(this.folder, { recursive: true, mode: 0o700 });
    const stage = path.join(this.folder, `${id}.${randomUUID()}.tmp`);
    try {
      const handle = await fs.open(stage, "wx", 0o600);
      try {
        await handle.writeFile(sealed);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(stage, target);
      await syncDirectory(this.folder);
    } finally {
      await fs.rm(stage, { force: true }).catch(() => {});
    }
    return true;
  }

  async restore(id, publicUrl) {
    if (!(await this.available())) return null;
    const sealed = await fs.readFile(this.entry(id)).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!sealed) return null;
    let data;
    let reEncrypt;
    try {
      const { result, shouldReEncrypt } =
        await this.safeStorage.decryptStringAsync(sealed);
      data = JSON.parse(result);
      reEncrypt = shouldReEncrypt;
    } catch {
      // Keep a key that could not be unsealed; the OS key store can be
      // temporarily unavailable, such as early in a login session.
      return null;
    }
    // A sealed key is only ever released for the download it was stored for.
    if (data?.id !== id || data.url !== publicUrl || !KEY.test(data.key || "")) return null;
    if (reEncrypt) await this.store(id, publicUrl, data.key).catch(() => {});
    return data.key;
  }

  remove(id) {
    const operation = fs.rm(this.entry(id), { force: true });
    this.removals.add(operation);
    operation.then(
      () => this.removals.delete(operation),
      () => this.removals.delete(operation),
    );
    return operation;
  }

  async flush() {
    await Promise.allSettled(this.removals);
  }
}

module.exports = { MegaKeyVault };
