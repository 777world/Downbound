const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {
  TorrentEngine,
  applySharedTorrentConnectionLimit,
  connectionTarget,
  sharedTorrentConnectionTarget,
  supplementalTrackers,
} = require("./TorrentEngine");
const { inspectTorrent } = require("./TorrentMetadata");
const {
  loadVerifiedTorrent,
  publishTorrentOutput,
  recordVerifiedTorrent,
} = require("./torrent-output");
const { temporary } = require("../../../tests/helpers");

test(
  "real peer transfer saves only selected episodes to a custom destination",
  { timeout: 30000 },
  async (t) => {
    const { default: WebTorrent } = await import("webtorrent");
    const root = await temporary(t, "downbound-selected-peer-");
    const source = path.join(root, "Episodes");
    await fs.mkdir(source);
    for (let i = 1; i <= 4; i++)
      await fs.writeFile(
        path.join(source, `Episode ${i}.mkv`),
        Buffer.alloc(65536, i),
      );
    const seedClient = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      utp: false,
    });
    const client = new WebTorrent({
      dht: false,
      tracker: false,
      lsd: false,
      utp: false,
    });
    t.after(async () => {
      await Promise.all(
        [seedClient, client].map(
          (c) => new Promise((resolve) => c.destroy(resolve)),
        ),
      );
    });
    const seed = await new Promise((resolve, reject) => {
      seedClient.once("error", reject);
      seedClient.seed(source, { pieceLength: 16384, announce: [] }, resolve);
    });
    const metadata = path.join(root, "source.torrent");
    await fs.writeFile(metadata, seed.torrentFile);
    const originalAdd = client.add.bind(client);
    client.add = (...args) => {
      const torrent = originalAdd(...args);
      torrent.once("ready", () =>
        torrent.addPeer(`127.0.0.1:${seedClient.torrentPort}`),
      );
      return torrent;
    };
    const destination = path.join(root, "custom-destination");
    const engine = new TorrentEngine({
      id: "selection",
      url: metadata,
      torrentMetadataPath: metadata,
      savePath: destination,
      selectedFiles: [2, 4],
      seedMinutes: 5,
      sharedTorrentClient: client,
    });
    let result;
    engine.on("error", () => {});
    engine.on("complete", (_, data) => {
      result = data;
    });
    const sharing = new Promise((resolve) => {
      engine.on("status", (_id, _status, data) => {
        if (data.stage === "seeding") resolve(data);
      });
    });
    const task = engine.start();
    const saved = await sharing;
    assert.equal((await fs.stat(saved.filePath)).isDirectory(), true);
    engine.finishSeeding();
    await task;
    assert.equal(engine.status, "completed");
    assert.equal(result.totalSize, 131072);
    assert.ok(result.filePath.startsWith(destination + path.sep));
    const output = path.join(result.filePath, "Episodes");
    assert.deepEqual(await fs.readdir(output), [
      "Episode 2.mkv",
      "Episode 4.mkv",
    ]);
    for (const i of [2, 4])
      assert.deepEqual(
        await fs.readFile(path.join(output, `Episode ${i}.mkv`)),
        Buffer.alloc(65536, i),
      );
  },
);

function multiFileTorrent(count = 3) {
  const bstr = (value) => `${Buffer.byteLength(value)}:${value}`;
  const files = Array.from({ length: count }, (_, i) => i + 1)
    .map(
      (index) =>
        `d6:lengthi5e4:pathl${bstr("Season 1")}${bstr(`Episode ${index}.mkv`)}ee`,
    )
    .join("");
  const pieces = "\0".repeat(Math.ceil((count * 5) / 16384) * 20);
  const info = `d5:filesl${files}e4:name${bstr("Test Season")}12:piece lengthi16384e6:pieces${bstr(pieces)}e`;
  return Buffer.from(`d4:info${info}e`, "binary");
}

test(
  "three simultaneous torrents share one client and publish exact bytes",
  { timeout: 30000 },
  async (t) => {
    const { default: WebTorrent } = await import("webtorrent");
    const root = await temporary(t, "downbound-concurrent-torrents-");
    const options = { dht: false, tracker: false, lsd: false, utp: false };
    const seeder = new WebTorrent(options);
    const client = new WebTorrent(options);
    t.after(async () => {
      await Promise.all(
        [client, seeder].map(
          (c) => new Promise((resolve) => c.destroy(resolve)),
        ),
      );
    });
    const add = client.add.bind(client);
    client.add = (...args) => {
      const torrent = add(...args);
      torrent.once("ready", () =>
        torrent.addPeer(`127.0.0.1:${seeder.torrentPort}`),
      );
      return torrent;
    };
    const engines = await Promise.all(
      [1, 2, 3].map(async (i) => {
        const bytes = Buffer.alloc(256 * 1024, i);
        const source = path.join(root, `job-${i}.bin`);
        await fs.writeFile(source, bytes);
        const seed = await new Promise((resolve) =>
          seeder.seed(source, { announce: [] }, resolve),
        );
        const metadata = path.join(root, `job-${i}.torrent`);
        await fs.writeFile(metadata, seed.torrentFile);
        const engine = new TorrentEngine({
          id: i,
          url: metadata,
          torrentMetadataPath: metadata,
          savePath: path.join(root, "downloads"),
          sharedTorrentClient: client,
        });
        engine.on("error", () => {});
        engine.on("complete", (_, data) => {
          engine.output = data.filePath;
        });
        return { engine, bytes };
      }),
    );
    await Promise.all(engines.map(({ engine }) => engine.start()));
    for (const { engine, bytes } of engines) {
      assert.equal(engine.status, "completed");
      assert.deepEqual(await fs.readFile(engine.output), bytes);
    }
  },
);

test("torrent peer targets respect configured concurrency and stay bounded", () => {
  assert.equal(connectionTarget(), 160);
  assert.equal(connectionTarget(8, 12), 50);
  assert.equal(connectionTarget(16, 1), 200);
});

test("shared torrent peer budget follows active jobs and stays within its ceiling", () => {
  assert.equal(sharedTorrentConnectionTarget([]), 200);
  assert.equal(
    sharedTorrentConnectionTarget([{ connections: 8 }]),
    connectionTarget(8, 1),
  );
  assert.equal(
    sharedTorrentConnectionTarget(
      Array.from({ length: 12 }, () => ({ connections: 8 })),
    ),
    50,
  );
  assert.ok(
    sharedTorrentConnectionTarget(
      Array.from({ length: 3 }, () => ({ connections: 64 })),
    ) <= 200,
  );

  const client = { destroyed: false, maxConns: 200 };
  assert.equal(
    applySharedTorrentConnectionLimit(client, [{ connections: 8 }]),
    true,
  );
  assert.equal(client.maxConns, 160);
  assert.equal(
    applySharedTorrentConnectionLimit(
      client,
      Array.from({ length: 12 }, () => ({ connections: 8 })),
    ),
    true,
  );
  assert.equal(client.maxConns, 50);
  client.destroyed = true;
  assert.equal(applySharedTorrentConnectionLimit(client, []), false);
  assert.equal(client.maxConns, 50);
});

test("inspection preserves all paths and indices for 2000 episode files", async (t) => {
  const root = await temporary(t, "downbound-large-metadata-");
  const source = path.join(root, "large.torrent");
  await fs.writeFile(source, multiFileTorrent(2000));
  const info = await inspectTorrent(source);
  assert.equal(info.files.length, 2000);
  assert.equal(info.length, 10000);
  assert.equal(info.files[1999].index, 2000);
  assert.match(info.files[1999].path, /Episode 2000\.mkv$/);
});

test("public trackers are only suggested for magnets without an announce list", () => {
  const trackers = ["udp://tracker.example:80/announce"];
  assert.deepEqual(
    supplementalTrackers("magnet:?xt=urn:btih:abc", trackers),
    trackers,
  );
  assert.deepEqual(
    supplementalTrackers("magnet:?xt=urn:btih:abc&tr=udp%3A%2F%2Fa", trackers),
    [],
  );
  assert.deepEqual(
    supplementalTrackers("C:\\files\\test.torrent", trackers),
    [],
  );
});

test("multi-file output keeps a torrent content folder without control files", async (t) => {
  const root = await temporary(t, "downbound-torrent-publish-");
  const workPath = path.join(root, "work");
  const season = path.join(workPath, "Season 2");
  await fs.mkdir(season, { recursive: true });
  const episode = path.join(season, "episode-01.mkv");
  await fs.writeFile(episode, "video");
  const ready = await recordVerifiedTorrent(
    workPath,
    [{ path: path.relative(workPath, episode), length: 5 }],
    "Season 2",
  );
  await fs.writeFile(path.join(root, "episode-01.mkv"), "existing");
  const output = await publishTorrentOutput({
    workPath,
    savePath: root,
    id: "one",
    ready,
  });
  assert.equal(output, path.join(root, "episode-01 (1).mkv"));
  assert.equal(
    await fs.readFile(path.join(root, "episode-01.mkv"), "utf8"),
    "existing",
  );
  assert.equal(await fs.readFile(output, "utf8"), "video");
  assert.equal(await fs.readFile(episode, "utf8"), "video");
});

test("flat multi-file selection is collected into one clean output folder", async (t) => {
  const root = await temporary(t, "downbound-torrent-flat-");
  const workPath = path.join(root, "work");
  await fs.mkdir(workPath, { recursive: true });
  const first = path.join(workPath, "episode-01.mkv");
  const second = path.join(workPath, "episode-02.mkv");
  await fs.writeFile(first, "one");
  await fs.writeFile(second, "two");
  const ready = await recordVerifiedTorrent(
    workPath,
    [
      { path: path.relative(workPath, first), length: 3 },
      { path: path.relative(workPath, second), length: 3 },
    ],
    "Season 1.0",
  );
  await fs.mkdir(path.join(root, "Season 1.0"));
  const output = await publishTorrentOutput({
    workPath,
    savePath: root,
    id: "multi",
    ready,
  });
  assert.equal(path.basename(output), "Season 1.0 (1)");
  assert.deepEqual(await fs.readdir(path.join(root, "Season 1.0")), []);
  assert.deepEqual(await fs.readdir(output), [
    "episode-01.mkv",
    "episode-02.mkv",
  ]);
  assert.equal(await fs.readFile(first, "utf8"), "one");
});

test("failed torrent save keeps verified files for a save-only retry", async (t) => {
  const root = await temporary(t, "downbound-torrent-resave-");
  const workPath = path.join(root, "work");
  await fs.mkdir(workPath);
  await fs.writeFile(path.join(workPath, "file.bin"), "verified");
  const ready = await recordVerifiedTorrent(
    workPath,
    [{ path: "file.bin", length: 8 }],
    "file.bin",
  );
  const options = {
    id: "save",
    url: "unavailable.torrent",
    tempPath: workPath,
  };
  const blocked = path.join(root, "existing-file");
  await fs.writeFile(blocked, "unrelated");
  const first = new TorrentEngine({ ...options, savePath: blocked });
  let failure;
  first.on("error", (_id, error) => {
    failure = error;
  });
  await first.start();
  assert.equal(first.status, "failed");
  assert.equal(failure.code, "TORRENT_SAVE_FAILED");
  assert.deepEqual(await loadVerifiedTorrent(workPath), ready);
  const second = new TorrentEngine({ ...options, savePath: root });
  await second.start();
  assert.equal(second.status, "completed");
  assert.equal(
    await fs.readFile(path.join(root, "file.bin"), "utf8"),
    "verified",
  );
  assert.equal(await fs.readFile(blocked, "utf8"), "unrelated");
});

test("torrent inspection returns the complete multi-file list before queueing", async (t) => {
  const root = await temporary(t, "downbound-torrent-metadata-");
  const torrentPath = path.join(root, "season.torrent");
  await fs.writeFile(torrentPath, multiFileTorrent());
  const info = await inspectTorrent(torrentPath);
  assert.equal(info.name, "Test Season");
  assert.equal(info.files.length, 3);
  assert.equal(info.length, 15);
  assert.equal(
    info.files[1].path,
    path.join("Test Season", "Season 1", "Episode 2.mkv"),
  );
  assert.ok(info.infoHash);
});

test("torrent progress skips verified files, retains live partials, and reacts to invalidation", () => {
  const { selectedTorrentDownloaded, countSeeders } = require("./TorrentEngine");
  let reads = 0;
  const complete = { length: 65536, done: true, get downloaded() { reads++; return 32768; } };
  const partial = { length: 100, done: false, get downloaded() { reads++; return 40; } };
  const empty = { length: 0, done: true, get downloaded() { throw Error("empty file scan"); } };
  assert.equal(selectedTorrentDownloaded([complete, partial, empty]), 65576);
  assert.equal(reads, 1);
  complete.done = false;
  assert.equal(selectedTorrentDownloaded([complete, partial, empty]), 32808);
  assert.equal(reads, 3);
  assert.equal(selectedTorrentDownloaded([{length:10,done:false,downloaded:-2},{length:10,done:false,downloaded:20}]),10);
  assert.equal(countSeeders([{isSeeder:true},{isSeeder:false},{isSeeder:true}]),2);
  assert.equal(countSeeders(),0);
});

test("progress uses actual WebTorrent file getters for unfinished files", async () => {
  const { selectedTorrentDownloaded } = require("./TorrentEngine");
  const { default: File } = await import("webtorrent/lib/file.js");
  const torrent = {pieceLength:16384,lastPieceLength:16383,pieces:[null,null,{missing:8192,length:16383}],bitfield:{get:i=>i<2},client:{}};
  const first = new File(torrent,{name:"first.bin",path:"first.bin",offset:0,length:32768});
  const last = new File(torrent,{name:"last.bin",path:"last.bin",offset:32768,length:16383});
  first.done=true;
  assert.equal(selectedTorrentDownloaded([first,last]),32768+8191);
  first.done=false;
  torrent.bitfield.get=i=>i===0;
  torrent.pieces[1]={missing:8192,length:16384};
  assert.equal(selectedTorrentDownloaded([first,last]),Math.max(0,Math.min(first.length,first.downloaded))+Math.max(0,Math.min(last.length,last.downloaded)));
});
