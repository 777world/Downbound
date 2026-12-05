const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const {
  MegaDownloader,
  isMegaShare,
  isMegaFolderShare,
} = require("../src/main/engine/MegaDownloader");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const { temporary } = require("./helpers");

test("MEGA file and folder URLs are matched by exact HTTPS host", () => {
  assert.ok(isMegaShare("https://mega.nz/file/id#secret"));
  assert.ok(isMegaShare("https://mega.co.nz/#F!id!secret"));
  assert.ok(isMegaFolderShare("https://mega.nz/folder/id#secret"));
  assert.equal(
    isMegaFolderShare("https://mega.nz/folder/id#secret/file/item"),
    false,
  );
  assert.equal(
    isMegaShare("https://mega.nz.example.com/file/id#secret"),
    false,
  );
});

test("MEGA embed links are recognised and rewritten to the file-share form", () => {
  const { canonicalMegaUrl } = require("../src/main/engine/mega-links");
  const { File } = require("megajs");
  const key = "TestOnlyKey0-NotARealMegaKey_abcdefghijklmn";
  for (const [input, expected] of [
    [`https://mega.nz/embed/vjRhRRxR#${key}`, `https://mega.nz/file/vjRhRRxR#${key}`],
    [`https://mega.nz/embed/vjRhRRxR/#${key}`, `https://mega.nz/file/vjRhRRxR#${key}`],
    [`https://mega.nz/embed#!vjRhRRxR!${key}`, `https://mega.nz/file/vjRhRRxR#${key}`],
    [`https://mega.co.nz/embed/vjRhRRxR#${key}`, `https://mega.co.nz/file/vjRhRRxR#${key}`],
  ]) {
    assert.ok(isMegaShare(input), "embed link must route to the MEGA engine");
    assert.equal(canonicalMegaUrl(input), expected);
    // The rewritten form is accepted by megajs with the original handle and key.
    const file = File.fromURL(canonicalMegaUrl(input));
    assert.equal(file.downloadId, "vjRhRRxR");
    assert.ok(file.key);
  }
  // Existing forms and unrelated or malformed links are left untouched.
  for (const unchanged of [
    `https://mega.nz/file/id#${key}`,
    `https://mega.nz/folder/id#${key}/file/item`,
    "https://mega.co.nz/#F!id!secret",
    `https://mega.nz.example.com/embed/id#${key}`,
    `http://mega.nz/embed/id#${key}`,
    "https://mega.nz/embed/id",
    "https://mega.nz/embed/id#bad key",
    "https://example.com/embed/id#key",
  ])
    assert.equal(canonicalMegaUrl(unchanged), unchanged);
  assert.equal(isMegaShare(`https://mega.nz.example.com/embed/id#${key}`), false);
  assert.equal(isMegaShare(`http://mega.nz/embed/id#${key}`), false);
  assert.equal(isMegaShare("https://mega.nz/embed/id"), false);
});

test("an added MEGA embed link is queued as its file-share form for the MEGA engine", async (t) => {
  const folder = await temporary(t);
  const manager = new DownloadManager({ settings: { defaultDownloadPath: folder } });
  const id = await manager.addDownload({
    url: "https://mega.nz/embed/vjRhRRxR#secretKey_-1",
    savePath: folder,
    startImmediately: false,
  });
  const item = manager.requireItem(id);
  assert.equal(item.url, "https://mega.nz/file/vjRhRRxR");
  assert.equal(manager.megaSourceUrl(item), "https://mega.nz/file/vjRhRRxR#secretKey_-1");
});

// --- MEGA key protection -------------------------------------------------

const KEY = "TestOnlyKey0-NotARealMegaKey_abcdefghijklmn";

// Reversible stand-in for Electron safeStorage; "sealed" bytes never contain
// the plaintext so leak scans below are meaningful.
function fakeSafeStorage({ available = true } = {}) {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (text) => Buffer.from(Buffer.from(text).toString("base64")).reverse(),
    decryptStringAsync: async (sealed) => ({
      result: Buffer.from(Buffer.from(sealed).reverse().toString(), "base64").toString(),
      shouldReEncrypt: false,
    }),
  };
}

// In-memory stand-in for the downloads table, recording every saved row.
function memoryRepo(rows = []) {
  const table = new Map(rows.map((row) => [row.id, { ...row }]));
  return {
    table,
    save(item) { table.set(item.id, JSON.parse(JSON.stringify(item))); return {}; },
    remove(id) { table.delete(id); },
    getAll() { return [...table.values()].map((row) => ({ ...row })); },
  };
}

async function treeContains(folder, needle) {
  const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries)
    if (entry.isFile() && (await fs.readFile(path.join(entry.parentPath, entry.name), "utf8")).includes(needle))
      return true;
  return false;
}

function keyManager(folder, { repo = memoryRepo(), available = true, engineFactory } = {}) {
  const { MegaKeyVault } = require("../src/main/engine/MegaKeyVault");
  return new DownloadManager({
    settings: { defaultDownloadPath: folder, autoStartDownloads: false },
    downloadsRepo: repo,
    megaKeyVault: new MegaKeyVault({ userDataPath: folder, safeStorage: fakeSafeStorage({ available }) }),
    engineFactory,
  });
}

test("MEGA keys are split from stored links and rebuilt only in memory", () => {
  const { splitMegaKey, joinMegaKey, isKeylessMegaShare } = require("../src/main/engine/mega-links");
  for (const [input, publicUrl, keyed] of [
    [`https://mega.nz/embed/vjRhRRxR#${KEY}`, "https://mega.nz/file/vjRhRRxR", `https://mega.nz/file/vjRhRRxR#${KEY}`],
    [`https://mega.nz/embed#!vjRhRRxR!${KEY}`, "https://mega.nz/file/vjRhRRxR", `https://mega.nz/file/vjRhRRxR#${KEY}`],
    [`https://mega.nz/file/vjRhRRxR#${KEY}`, "https://mega.nz/file/vjRhRRxR", `https://mega.nz/file/vjRhRRxR#${KEY}`],
    [`https://mega.nz/#!vjRhRRxR!${KEY}`, "https://mega.nz/file/vjRhRRxR", `https://mega.nz/file/vjRhRRxR#${KEY}`],
    [`https://mega.nz/folder/F1#${KEY}`, "https://mega.nz/folder/F1", `https://mega.nz/folder/F1#${KEY}`],
    [`https://mega.nz/folder/F1#${KEY}/file/C1`, "https://mega.nz/folder/F1/file/C1", `https://mega.nz/folder/F1#${KEY}/file/C1`],
    [`https://mega.co.nz/#F!F1!${KEY}!C1`, "https://mega.co.nz/folder/F1/file/C1", `https://mega.co.nz/folder/F1#${KEY}/file/C1`],
  ]) {
    const share = splitMegaKey(input);
    assert.deepEqual(share, { publicUrl, key: KEY });
    assert.ok(isKeylessMegaShare(share.publicUrl));
    assert.ok(isMegaShare(share.publicUrl));
    assert.equal(joinMegaKey(share.publicUrl, share.key), keyed);
  }
  for (const rejected of [
    `http://mega.nz/file/id#${KEY}`,
    `https://mega.nz.example.com/file/id#${KEY}`,
    "https://mega.nz/file/id",
    "https://mega.nz/file/id#bad key",
    `https://mega.nz/file/id?x=1#${KEY}`,
  ])
    assert.equal(splitMegaKey(rejected), null);
  assert.throws(() => joinMegaKey(`https://evil.example/file/id`, KEY));
});

test("a MEGA download persists no key in history, UI or errors and the vault holds it sealed", async (t) => {
  const folder = await temporary(t);
  const repo = memoryRepo();
  const manager = keyManager(folder, { repo });
  const id = await manager.addDownload({ url: `https://mega.nz/embed/vjRhRRxR#${KEY}`, savePath: folder, startImmediately: false });
  assert.equal(repo.table.get(id).url, "https://mega.nz/file/vjRhRRxR");
  assert.doesNotMatch(JSON.stringify([...repo.table.values()]), new RegExp(KEY));
  assert.doesNotMatch(JSON.stringify(manager.getAll()), new RegExp(KEY));
  assert.ok(manager.megaVaulted.has(id));
  assert.equal(await treeContains(folder, KEY), false, "vault must not contain the plaintext key");
  assert.equal(await manager.megaKeyVault.restore(id, "https://mega.nz/file/vjRhRRxR"), KEY);
  // A sealed key is released only for its own download and link.
  assert.equal(await manager.megaKeyVault.restore(id, "https://mega.nz/file/other"), null);
  // Engine errors that echo the key are redacted before they are stored or emitted.
  manager.failItem(manager.requireItem(id), new Error(`request to https://mega.nz/file/vjRhRRxR#${KEY} failed`));
  assert.doesNotMatch(manager.requireItem(id).error, new RegExp(KEY));
  assert.doesNotMatch(JSON.stringify([...repo.table.values()]), new RegExp(KEY));
  // The key survives a failure so the download can be retried.
  assert.equal(manager.megaSourceUrl(manager.requireItem(id)), `https://mega.nz/file/vjRhRRxR#${KEY}`);
  await manager.remove(id);
  await manager.megaKeyVault.flush();
  assert.equal(await manager.megaKeyVault.restore(id, "https://mega.nz/file/vjRhRRxR"), null);
  assert.equal(manager.megaKeys.has(id), false);
});

test("an unfinished MEGA download keeps its key across restart via the sealed vault", async (t) => {
  const folder = await temporary(t);
  const repo = memoryRepo();
  const first = keyManager(folder, { repo });
  const id = await first.addDownload({ url: `https://mega.nz/file/vjRhRRxR#${KEY}`, savePath: folder, startImmediately: false });
  await first.shutdown();
  assert.equal(first.megaKeys.size, 0, "memory copies are dropped at shutdown");
  const second = keyManager(folder, { repo });
  await second.restoreDownloads();
  const item = second.requireItem(id);
  assert.equal(item.url, "https://mega.nz/file/vjRhRRxR");
  assert.equal(second.megaNeedsKey(item), false);
  assert.equal(second.megaSourceUrl(item), `https://mega.nz/file/vjRhRRxR#${KEY}`);
  await second.shutdown();
});

test("without OS encryption MEGA keys stay in memory only and a re-pasted link restores them", async (t) => {
  const folder = await temporary(t);
  const repo = memoryRepo();
  const first = keyManager(folder, { repo, available: false });
  const id = await first.addDownload({ url: `https://mega.nz/embed/vjRhRRxR#${KEY}`, savePath: folder, startImmediately: false });
  assert.equal(first.megaVaulted.has(id), false);
  assert.equal(await treeContains(folder, KEY), false);
  await first.shutdown();
  const second = keyManager(folder, { repo, available: false });
  await second.restoreDownloads();
  const item = second.requireItem(id);
  assert.equal(item.status, "paused");
  assert.equal(item.errorCode, "MEGA_KEY_REQUIRED");
  assert.match(item.error, /paste its original MEGA link again/);
  assert.throws(() => second.resume(id), /paste its original MEGA link again/);
  assert.throws(() => second.megaSourceUrl(item), /paste its original MEGA link again/);
  // Pasting the original link again attaches the key to the same download.
  assert.equal(await second.addDownload({ url: `https://mega.nz/embed/vjRhRRxR#${KEY}`, savePath: folder, startImmediately: false }), id);
  assert.equal(second.getAll().length, 1);
  assert.equal(item.error, null);
  assert.equal(second.megaSourceUrl(item), `https://mega.nz/file/vjRhRRxR#${KEY}`);
  assert.doesNotMatch(JSON.stringify([...repo.table.values()]), new RegExp(KEY));
  await second.shutdown();
});

test("legacy history rows with MEGA keys are migrated or scrubbed safely and repeatably", async (t) => {
  const folder = await temporary(t);
  const now = new Date().toISOString();
  const row = (id, status, url) => ({ id, url, status, filename: "f.bin", savePath: folder, kind: "file", createdAt: now, headers: {} });
  const ids = {
    paused: "11111111-1111-4111-8111-111111111111",
    completed: "22222222-2222-4222-8222-222222222222",
    failed: "33333333-3333-4333-8333-333333333333",
    legacyFolderChild: "44444444-4444-4444-8444-444444444444",
  };
  const repo = memoryRepo([
    row(ids.paused, "paused", `https://mega.nz/file/P1#${KEY}`),
    row(ids.completed, "completed", `https://mega.nz/file/C1#${KEY}`),
    row(ids.failed, "failed", `https://mega.nz/file/F1#${KEY}`),
    row(ids.legacyFolderChild, "paused", `https://mega.nz/#F!FD!${KEY}!CH`),
  ]);
  for (let run = 0; run < 2; run++) {
    const manager = keyManager(folder, { repo });
    await manager.restoreDownloads();
    assert.doesNotMatch(JSON.stringify([...repo.table.values()]), new RegExp(KEY), `run ${run}`);
    assert.equal(repo.table.size, 4, "no rows are added or lost");
    assert.equal(repo.table.get(ids.completed).url, "https://mega.nz/file/C1");
    assert.equal(repo.table.get(ids.failed).url, "https://mega.nz/file/F1");
    assert.equal(repo.table.get(ids.paused).url, "https://mega.nz/file/P1");
    assert.equal(repo.table.get(ids.legacyFolderChild).url, "https://mega.nz/folder/FD/file/CH");
    // Unfinished rows remain resumable with the migrated key.
    assert.equal(manager.megaSourceUrl(manager.requireItem(ids.paused)), `https://mega.nz/file/P1#${KEY}`);
    assert.equal(manager.megaSourceUrl(manager.requireItem(ids.legacyFolderChild)), `https://mega.nz/folder/FD#${KEY}/file/CH`);
    // Finished rows get no vault entry.
    assert.equal(manager.megaVaulted.has(ids.completed), false);
    assert.equal(manager.megaVaulted.has(ids.failed), false);
    await manager.shutdown();
  }
  assert.equal(await treeContains(folder, KEY), false);
});

test("an unfinished legacy MEGA row is left intact when its key cannot be sealed", async (t) => {
  const folder = await temporary(t);
  const id = "55555555-5555-4555-8555-555555555555";
  const keyed = `https://mega.nz/file/P1#${KEY}`;
  const repo = memoryRepo([{ id, url: keyed, status: "paused", filename: "f.bin", savePath: folder, kind: "file", createdAt: new Date().toISOString(), headers: {} }]);
  const manager = keyManager(folder, { repo, available: false });
  await manager.restoreDownloads();
  const item = manager.requireItem(id);
  assert.equal(repo.table.get(id).url, keyed, "the record is preserved until the key is protected");
  assert.equal(item.errorCode, "MEGA_KEY_UNPROTECTED");
  assert.doesNotMatch(item.error, new RegExp(KEY));
  assert.doesNotMatch(JSON.stringify(manager.getAll()), new RegExp(KEY), "the UI never sees the key");
  assert.equal(manager.megaSourceUrl(item), keyed, "the download can still be resumed");
  // Once the download no longer needs the key, the saved link is scrubbed.
  await manager.remove(id);
  assert.equal(repo.table.has(id), false);
  await manager.shutdown();
});

test("Media Studio sends MEGA links to Add download without echoing the key", async () => {
  const { MediaDetector } = require("../src/main/media/MediaDetector");
  const detector = new MediaDetector({ wrapper: {}, logger: null });
  for (const url of ["https://mega.nz/embed/vjRhRRxR#secretKey_-1", "https://mega.nz/file/vjRhRRxR#secretKey_-1"])
    await assert.rejects(detector.getFormats(url), (error) => {
      assert.equal(error.code, "MEGA_SHARE_NOT_MEDIA");
      assert.doesNotMatch(error.message, /secretKey|vjRhRRxR/);
      return true;
    });
});

test("MEGA publishes plaintext only after the authenticated stream finishes", async (t) => {
  const folder = await temporary(t);
  const bytes = Buffer.from("fixture plaintext");
  for (const corrupt of [false, true]) {
    const name = corrupt ? "invalid.txt" : "example.txt";
    const engine = new MegaDownloader({
      url: "https://mega.nz/file/id#secret",
      savePath: folder,
      loadMegaShare: async () => ({
        name,
        size: bytes.length,
        download(options) {
          assert.equal(options.forceHttps, true);
          assert.equal(options.start, undefined);
          return Readable.from(
            (async function* () {
              yield bytes;
              if (corrupt) throw new Error("MAC verification failed");
            })(),
          );
        },
      }),
    });
    let failure;
    engine.on("error", (_id, error) => {
      failure = error;
    });
    await engine.start();
    if (corrupt) {
      assert.match(failure?.message, /MAC verification/);
      await assert.rejects(fs.access(path.join(folder, name)), {
        code: "ENOENT",
      });
    } else {
      assert.equal(failure, undefined);
      assert.deepEqual(await fs.readFile(path.join(folder, name)), bytes);
    }
  }
});

test("MEGA folder queues nested files with stable child links and safe paths", async (t) => {
  const folder = await temporary(t);
  const manager = new DownloadManager({
    settings: { defaultDownloadPath: folder, autoStartDownloads: false },
    loadMega: async () => ({
      name: "Shared files",
      directory: true,
      key: Buffer.alloc(16),
      children: [
        {
          name: "../escape",
          directory: true,
          key: Buffer.alloc(16),
          children: [
            { nodeId: "abc", name: "file.txt", size: 1, key: Buffer.alloc(32) },
          ],
        },
      ],
    }),
  });
  const url = "https://mega.nz/folder/id#secret";
  const id = await manager.addDownload({ url });
  assert.equal(await manager.addDownload({ url }), id);
  assert.equal(manager.getAll().length, 1);
  const item = manager.requireItem(id);
  // Stored and shown without the folder key; the engine gets the keyed child link.
  assert.equal(item.url, "https://mega.nz/folder/id/file/abc");
  assert.equal(manager.megaSourceUrl(item), url + "/file/abc");
  assert.doesNotMatch(JSON.stringify(manager.getAll()), /secret/);
  assert.equal(item.savePath, path.join(folder, "Shared files", "_escape"));
  assert.equal(item.filename, "file.txt");
  await manager.shutdown();
});
