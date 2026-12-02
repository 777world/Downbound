"use strict";
const fs = require("node:fs"),
  fsp = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { Transform } = require("node:stream"),
  { pipeline } = require("node:stream/promises");
const { execFile } = require("node:child_process"),
  { promisify } = require("node:util");
async function smokeTest(exe, version) {
  const { stdout } = await promisify(execFile)(
    exe,
    ["--ignore-config", "--version"],
    { windowsHide: true, timeout: 15000, maxBuffer: 4096 },
  );
  if (stdout.trim() !== version)
    throw Error("Verified media executable reports the wrong version");
}
const trust = require("../../shared/media-catalog-key.json");
const CATALOG =
  "https://777world.github.io/Downbound/media-updates/windows-x64.json";
const MAX_CATALOG = 8192,
  MAX_BINARY = 80 * 1024 * 1024,
  DAY = 86400000;
const fields = (o, keys) =>
  o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).sort().join(",") === keys.slice().sort().join(",");
function versionParts(v) {
  if (
    typeof v !== "string" ||
    !/^\d{4}\.\d{2}\.\d{2}(?:\.[1-9]\d{0,3})?$/.test(v)
  )
    throw Error("Invalid media tool version");
  const [y, m, d, r = 0] = v.split(".").map(Number),
    date = new Date(Date.UTC(y, m - 1, d));
  if (
    y < 2020 ||
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  )
    throw Error("Invalid media tool date");
  return [y, m, d, r];
}
function compare(a, b) {
  const x = versionParts(a),
    y = versionParts(b);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return Math.sign(x[i] - y[i]);
  return 0;
}
function parseCatalog(
  bytes,
  { publicKey = trust.publicKey, now = Date.now(), allowExpired = false } = {},
) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_CATALOG)
    throw Error("Invalid media catalog size");
  const envelope = JSON.parse(bytes.toString("utf8"));
  if (
    !fields(envelope, ["payload", "signature"]) ||
    typeof envelope.payload !== "string" ||
    typeof envelope.signature !== "string"
  )
    throw Error("Invalid media catalog envelope");
  const payload = Buffer.from(envelope.payload, "base64"),
    signature = Buffer.from(envelope.signature, "base64");
  if (
    payload.toString("base64") !== envelope.payload ||
    signature.length !== 64 ||
    signature.toString("base64") !== envelope.signature
  )
    throw Error("Invalid media catalog encoding");
  const key = crypto.createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    type: "spki",
    format: "der",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !crypto.verify(null, payload, key, signature)
  )
    throw Error("Media catalog signature verification failed");
  const m = JSON.parse(payload.toString("utf8"));
  if (
    !fields(m, [
      "schema",
      "platform",
      "version",
      "sha256",
      "size",
      "issuedAt",
      "expiresAt",
    ]) ||
    m.schema !== 1 ||
    m.platform !== "win32-x64" ||
    typeof m.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(m.sha256) ||
    !Number.isSafeInteger(m.size) ||
    m.size < 1024 ||
    m.size > MAX_BINARY ||
    !Number.isSafeInteger(m.issuedAt) ||
    !Number.isSafeInteger(m.expiresAt) ||
    m.issuedAt > now + 5 * 60000 ||
    m.expiresAt <= m.issuedAt ||
    m.expiresAt - m.issuedAt > 90 * DAY ||
    (!allowExpired && m.expiresAt <= now)
  )
    throw Error("Media catalog is invalid or expired");
  versionParts(m.version);
  return Object.freeze(m);
}
async function fetchCatalog() {
  const r = await fetch(CATALOG, {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: { Accept: "application/json" },
  });
  if (!r.ok || !r.body) throw Error("Media update catalog unavailable");
  const chunks = [];
  let length = 0;
  for await (const c of r.body) {
    length += c.length;
    if (length > MAX_CATALOG) throw Error("Media catalog too large");
    chunks.push(Buffer.from(c));
  }
  return Buffer.concat(chunks);
}
async function readRegular(file, max) {
  const s = await fsp.lstat(file);
  if (!s.isFile() || s.isSymbolicLink() || s.size > max)
    throw Error("Invalid media update file");
  return fsp.readFile(file);
}
async function verifyBinary(file, m) {
  const stat = await fsp.lstat(file);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size !== m.size ||
    stat.size > MAX_BINARY
  )
    throw Error("Media update size or file type mismatch");
  const h = crypto.createHash("sha256");
  let n = 0,
    header = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(file)) {
    n += chunk.length;
    if (n > m.size) throw Error("Media update exceeds signed size");
    if (header.length < 2)
      header = Buffer.concat([header, chunk.subarray(0, 2 - header.length)]);
    h.update(chunk);
  }
  if (
    n !== m.size ||
    header.toString() !== "MZ" ||
    h.digest("hex") !== m.sha256
  )
    throw Error("Media update checksum verification failed");
}
class SignedMediaToolUpdates {
  constructor({
    userDataPath,
    baseline,
    baselineHash,
    publicKey = trust.publicKey,
    now = () => Date.now(),
    catalogFactory = fetchCatalog,
    responseFactory,
    smokeTest: validateExecutable = smokeTest,
  }) {
    this.userDataPath = path.resolve(userDataPath);
    this.root = path.join(this.userDataPath, "tools", "signed-ytdlp");
    this.baseline = baseline;
    this.baselineHash = baselineHash;
    this.publicKey = publicKey;
    this.now = now;
    this.catalogFactory = catalogFactory;
    this.responseFactory = responseFactory;
    this.smokeTest = validateExecutable;
    this.active = null;
    this.candidate = null;
    this.checkTask = null;
  }
  parse(bytes, allowExpired = false) {
    return parseCatalog(bytes, {
      publicKey: this.publicKey,
      now: this.now(),
      allowExpired,
    });
  }
  name(m) {
    return m.version + "-" + m.sha256;
  }
  async safeRoot(create = false) {
    // Windows may spell the trusted profile using an 8.3 alias (e.g. RUNNER~1).
    // Canonicalize that application-owned base, not an untrusted child directory.
    let parent = await fsp.realpath(this.userDataPath);
    if (!(await fsp.stat(parent)).isDirectory())
      throw Error("Invalid media profile");
    for (const name of ["tools", "signed-ytdlp"]) {
      const expected = path.join(parent, name);
      if (create)
        await fsp.mkdir(expected).catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
      const stat = await fsp.lstat(expected);
      if (!stat.isDirectory() || stat.isSymbolicLink())
        throw Error("Invalid or redirected media update directory");
      const actual = await fsp.realpath(expected);
      const same =
        process.platform === "win32"
          ? actual.toLowerCase() === expected.toLowerCase()
          : actual === expected;
      if (!same) throw Error("Media update directory is redirected");
      parent = actual;
    }
  }
  async verifyDirectory(dir) {
    const s = await fsp.lstat(dir);
    if (!s.isDirectory() || s.isSymbolicLink())
      throw Error("Invalid media version directory");
    const catalog = await readRegular(
        path.join(dir, "catalog.json"),
        MAX_CATALOG,
      ),
      m = this.parse(catalog, true);
    if (
      path.basename(dir) !== this.name(m) ||
      compare(m.version, this.baseline) <= 0
    )
      throw Error("Unexpected media version");
    const exe = path.join(dir, "yt-dlp.exe");
    await verifyBinary(exe, m);
    return { manifest: m, executable: exe };
  }
  async initialize() {
    this.active = null;
    try {
      await this.safeRoot();
      const groups = new Map(),
        dirs = (await fsp.readdir(this.root, { withFileTypes: true })).filter(
          (x) =>
            x.isDirectory() &&
            /^\d{4}\.\d{2}\.\d{2}(?:\.\d{1,4})?-[a-f0-9]{64}$/.test(x.name),
        );
      if (dirs.length > 32) throw Error("Too many media versions");
      for (const d of dirs) {
        const version = d.name.slice(0, -65);
        try {
          if (compare(version, this.baseline) <= 0) continue;
        } catch {
          continue;
        }
        const same = groups.get(version) || [];
        same.push(d.name);
        groups.set(version, same);
      }
      for (const version of [...groups.keys()].sort((a, b) => compare(b, a))) {
        let active = null;
        for (const name of groups.get(version)) {
          let x;
          try {
            x = await this.verifyDirectory(path.join(this.root, name));
          } catch {
            continue;
          }
          if (active && x.manifest.sha256 !== active.manifest.sha256)
            throw Error("Conflicting media version");
          active = x;
        }
        if (active) {
          this.active = active;
          break;
        }
      }
    } catch {
      this.active = null;
    }
    return this.active;
  }
  async check() {
    if (this.checkTask) return this.checkTask;
    this.checkTask = (async () => {
      this.candidate = null;
      const raw = await this.catalogFactory();
      const manifest = this.parse(raw);
      const current = this.active?.manifest.version || this.baseline;
      if (compare(manifest.version, current) < 0)
        throw Error("Media catalog rollback rejected");
      if (compare(manifest.version, current) === 0) {
        if (
          manifest.sha256 !==
          (this.active?.manifest.sha256 || this.baselineHash)
        )
          throw Error("Conflicting media tool digest");
        return null;
      }
      this.candidate = { manifest, raw: Buffer.from(raw) };
      return manifest;
    })();
    try {
      return await this.checkTask;
    } finally {
      this.checkTask = null;
    }
  }
  async install({ signal, onProgress = () => {} } = {}) {
    const candidate = this.candidate;
    if (!candidate) throw Error("Check for a verified media update first");
    const m = this.parse(candidate.raw);
    if (compare(m.version, this.active?.manifest.version || this.baseline) <= 0)
      throw Error("Media update is not newer");
    await this.safeRoot(true);
    const dest = path.join(this.root, this.name(m));
    const existing = await fsp.lstat(dest).catch((e) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (existing) {
      const verified = await this.verifyDirectory(dest).catch(() => null);
      if (verified) {
        this.active = verified;
        this.candidate = null;
        return verified;
      }
      if (!existing.isDirectory() || existing.isSymbolicLink())
        throw Error("Media update destination is not a managed directory");
    }
    const dirs = (await fsp.readdir(this.root, { withFileTypes: true })).filter(
      (x) =>
        x.isDirectory() &&
        /^\d{4}\.\d{2}\.\d{2}(?:\.\d{1,4})?-[a-f0-9]{64}$/.test(x.name),
    );
    if (!existing && dirs.length >= 32)
      throw Error(
        "Media update storage limit reached; maintainer cleanup is required.",
      );
    const stage = await fsp.mkdtemp(path.join(this.root, ".stage-")),
      temp = path.join(stage, "yt-dlp.exe");
    let quarantine = null;
    try {
      const url =
        "https://github.com/yt-dlp/yt-dlp/releases/download/" +
        m.version +
        "/yt-dlp.exe";
      const response = await this.responseFactory(url, signal);
      let received = 0;
      const meter = new Transform({
        transform(chunk, _, cb) {
          received += chunk.length;
          if (received > m.size)
            return cb(Error("Media update exceeds signed size"));
          onProgress({ received, total: m.size, fraction: received / m.size });
          cb(null, chunk);
        },
      });
      await pipeline(
        response,
        meter,
        fs.createWriteStream(temp, { flags: "wx" }),
        { signal },
      );
      await verifyBinary(temp, m);
      if (signal?.aborted) throw Error("Media update cancelled");
      await this.smokeTest(temp, m.version);
      if (signal?.aborted) throw Error("Media update cancelled");
      this.parse(candidate.raw); // an offer must remain fresh until commit
      await fsp.writeFile(path.join(stage, "catalog.json"), candidate.raw, {
        flag: "wx",
      });
      // Never replace a running binary. Commit a complete immutable version directory.
      if (existing) {
        quarantine = path.join(this.root, ".rejected-" + crypto.randomUUID());
        await fsp.rename(dest, quarantine);
      }
      try {
        await fsp.rename(stage, dest);
      } catch (e) {
        if (quarantine) await fsp.rename(quarantine, dest).catch(() => {});
        throw e;
      }
      const verified = await this.verifyDirectory(dest);
      this.active = verified;
      this.candidate = null;
      return verified;
    } finally {
      await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }
}
module.exports = { SignedMediaToolUpdates, parseCatalog, compare, CATALOG };
