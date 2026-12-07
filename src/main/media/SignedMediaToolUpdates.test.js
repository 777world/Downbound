"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fsp = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto"),
  { Readable } = require("node:stream");
const {
  SignedMediaToolUpdates,
  parseCatalog,
  compare,
} = require("./SignedMediaToolUpdates");
const NOW = Date.UTC(2026, 11, 2),
  BASE = "2026.10.26",
  BASE_HASH = "b".repeat(64);
const key = crypto.generateKeyPairSync("ed25519"),
  publicKey = key.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
const binary = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(2048, 7)]),
  hash = crypto.createHash("sha256").update(binary).digest("hex");
function sign(overrides = {}, privateKey = key.privateKey) {
  const payload = Buffer.from(
    JSON.stringify({
      schema: 1,
      platform: "win32-x64",
      version: "2026.11.23",
      sha256: hash,
      size: binary.length,
      issuedAt: NOW - 1000,
      expiresAt: NOW + 86400000,
      ...overrides,
    }),
  );
  return Buffer.from(
    JSON.stringify({
      payload: payload.toString("base64"),
      signature: crypto.sign(null, payload, privateKey).toString("base64"),
    }),
  );
}
async function fixture(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "dbd-signed-tool-"));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  let catalog = sign(),
    download = binary,
    requested;
  const options = {
    userDataPath: root,
    baseline: BASE,
    baselineHash: BASE_HASH,
    publicKey,
    now: () => NOW,
    catalogFactory: async () => catalog,
    responseFactory: async (url) => {
      requested = url;
      return Readable.from([download]);
    },
    smokeTest: async () => {},
  };
  return {
    root,
    options,
    setCatalog: (v) => (catalog = v),
    setDownload: (v) => (download = v),
    requested: () => requested,
    manager: new SignedMediaToolUpdates(options),
  };
}
test("signature, strict schema, expiration, date and supported platform", () => {
  const options = { publicKey, now: NOW };
  assert.equal(parseCatalog(sign(), options).version, "2026.11.23");
  for (const m of [
    { schema: 2 },
    { platform: "linux-x64" },
    { sha256: "bad" },
    { size: 81 * 1024 * 1024 },
    { version: "2026.02.30" },
    { version: "../../evil" },
    { expiresAt: NOW - 1 },
    { issuedAt: NOW + 3600000 },
    { expiresAt: NOW + 91 * 86400000 },
    { url: "https://evil.invalid" },
  ])
    assert.throws(() => parseCatalog(sign(m), options));
  const other = crypto.generateKeyPairSync("ed25519");
  assert.throws(
    () => parseCatalog(sign({}, other.privateKey), options),
    /signature/,
  );
  assert.equal(compare("2026.11.23.1", "2026.11.23"), 1);
  assert.equal(compare(BASE, "2026.11.23"), -1);
});
test("approved independent update installs immutably, revalidates at restart and works offline", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  assert.equal(await m.initialize(), null);
  assert.equal((await m.check()).version, "2026.11.23");
  const a = await m.install();
  assert.equal(
    f.requested(),
    "https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp.exe",
  );
  assert.deepEqual(await fsp.readFile(a.executable), binary);
  const restart = new SignedMediaToolUpdates({
    ...f.options,
    now: () => NOW + 2 * 86400000,
    catalogFactory: async () => {
      throw Error("offline");
    },
  });
  assert.equal((await restart.initialize()).executable, a.executable);
  await assert.rejects(restart.check(), /offline/);
  assert.equal(restart.active.executable, a.executable);
});
test("corrupt or oversized downloads and expired staged offers cannot replace the active tool", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  await m.check();
  f.setDownload(Buffer.alloc(binary.length, 4));
  await assert.rejects(m.install(), /checksum/);
  assert.equal(m.active, null);
  f.setDownload(Buffer.alloc(binary.length + 1));
  await assert.rejects(m.install(), /size/);
  assert.equal(m.active, null);
  f.setDownload(binary);
  await m.install();
  const old = m.active.executable;
  f.setCatalog(sign({ version: "2026.12.01", expiresAt: NOW + 100 }));
  await m.check();
  m.now = () => NOW + 101;
  await assert.rejects(m.install(), /expired/);
  assert.equal(m.active.executable, old);
});
test("rollback, digest equivocation, malformed catalog and tampered cache fail closed", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  f.setCatalog(sign({ version: BASE, sha256: BASE_HASH }));
  assert.equal(await m.check(), null);
  f.setCatalog(sign({ version: BASE }));
  await assert.rejects(m.check(), /digest/);
  f.setCatalog(sign({ version: "2026.10.25" }));
  await assert.rejects(m.check(), /rollback/);
  f.setCatalog(sign());
  await m.check();
  await m.install();
  const exe = m.active.executable;
  f.setCatalog(sign({ version: BASE, sha256: BASE_HASH }));
  await assert.rejects(m.check(), /rollback/);
  await fsp.writeFile(exe, "tampered");
  const restarted = new SignedMediaToolUpdates(f.options);
  assert.equal(await restarted.initialize(), null);
});
test("smoke test failure leaves the old tool in place and does not publish candidate", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  await m.check();
  await m.install();
  const old = m.active.executable;
  f.setCatalog(sign({ version: "2026.12.01" }));
  await m.check();
  m.smokeTest = async () => {
    throw Error("wrong version");
  };
  await assert.rejects(m.install(), /wrong version/);
  assert.equal(m.active.executable, old);
  assert.equal((await fsp.readdir(m.root)).length, 1);
});
test("cancelled update never activates", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  await m.check();
  const c = new AbortController();
  c.abort();
  await assert.rejects(m.install({ signal: c.signal }));
  assert.equal(m.active, null);
  assert.equal((await fsp.readdir(m.root)).length, 0);
});

test("a damaged version can be repaired without deleting its evidence", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  await m.check();
  await m.install();
  const file = m.active.executable;
  await fsp.writeFile(file, "damaged");
  const next = new SignedMediaToolUpdates(f.options);
  assert.equal(await next.initialize(), null);
  await next.check();
  await next.install();
  assert.deepEqual(await fsp.readFile(next.active.executable), binary);
  assert.equal(
    (await fsp.readdir(next.root)).filter((n) => n.startsWith(".rejected-"))
      .length,
    1,
  );
});
test("the 32-version storage limit is enforced before download", async (t) => {
  const f = await fixture(t),
    m = f.manager;
  await fsp.mkdir(m.root, { recursive: true });
  for (let i = 0; i < 32; i++)
    await fsp.mkdir(
      path.join(m.root, "2026.11.01." + String(i + 1) + "-" + BASE_HASH),
    );
  await m.check();
  await assert.rejects(m.install(), /storage limit/);
  assert.equal(f.requested(), undefined);
});

test("canonical trusted profile aliases work but a redirected child tool directory is rejected", async (t) => {
  const f = await fixture(t),
    alias = path.join(f.root, "profile-alias"),
    real = path.join(f.root, "real-profile");
  await fsp.mkdir(real);
  let useAlias = true;
  try {
    await fsp.symlink(
      real,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch (error) {
    if (
      process.platform !== "win32" ||
      !["EPERM", "EACCES"].includes(error.code)
    )
      throw error;
    useAlias = false;
    t.diagnostic(
      "The sandbox blocks junction creation; using the canonical profile path for the trusted-root case.",
    );
  }
  const trustedPath = useAlias ? alias : real;
  const m = new SignedMediaToolUpdates({
    ...f.options,
    userDataPath: trustedPath,
  });
  await m.check();
  await m.install();
  assert.equal(
    (
      await new SignedMediaToolUpdates({
        ...f.options,
        userDataPath: trustedPath,
      }).initialize()
    ).manifest.version,
    "2026.11.23",
  );
  const other = path.join(f.root, "redirected-profile"),
    outside = path.join(f.root, "outside"),
    redirectedTools = path.join(other, "tools");
  await fsp.mkdir(other);
  await fsp.mkdir(outside);
  try {
    await fsp.symlink(
      outside,
      redirectedTools,
      process.platform === "win32" ? "junction" : "dir",
    );
  } catch (error) {
    if (
      process.platform !== "win32" ||
      !["EPERM", "EACCES"].includes(error.code)
    )
      throw error;
    await fsp.mkdir(redirectedTools);
    const lstat = fsp.lstat;
    t.mock.method(fsp, "lstat", async (target, ...args) => {
      const actual = await lstat(target, ...args);
      if (path.resolve(String(target)) === path.resolve(redirectedTools))
        return { isDirectory: () => true, isSymbolicLink: () => true };
      return actual;
    });
    t.diagnostic(
      "The sandbox blocks junction creation; injected a redirected-directory entry to exercise the same fail-closed path.",
    );
  }
  const bad = new SignedMediaToolUpdates({ ...f.options, userDataPath: other });
  await bad.check();
  await assert.rejects(bad.install(), /redirected/);
  assert.deepEqual(await fsp.readdir(outside), []);
});
