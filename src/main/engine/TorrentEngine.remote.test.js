"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { TorrentEngine } = require("./TorrentEngine");

function torrentFixture() {
  const name = "file.bin";
  const info =
    "d6:lengthi4e4:name" +
    Buffer.byteLength(name) +
    ":" +
    name +
    "12:piece lengthi16384e6:pieces20:" +
    "\0".repeat(20) +
    "e";
  return Buffer.from("d4:info" + info + "e", "binary");
}

test(
  "TorrentEngine downloads a remote torrent URL and passes metadata to its client",
  async (t) => {
    const metadata = torrentFixture();
    let requestPath = null;
    const server = http.createServer((request, response) => {
      requestPath = request.url;
      response.writeHead(200, {
        "content-type": "application/x-bittorrent",
        "content-length": metadata.length,
      });
      response.end(metadata);
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "downbound-remote-torrent-engine-"),
    );
    t.after(async () => {
      await fs.rm(root, { recursive: true, force: true });
      await new Promise((resolve) => server.close(resolve));
    });

    let received = null;
    const fakeClient = {
      destroyed: false,
      utp: false,
      add(input) {
        received = Buffer.isBuffer(input) ? Buffer.from(input) : input;
        const torrent = new EventEmitter();
        torrent.destroyed = false;
        torrent.destroy = (_options, callback) => {
          torrent.destroyed = true;
          callback();
        };
        setImmediate(() =>
          torrent.emit("error", new Error("controlled fake client stop")),
        );
        return torrent;
      },
    };
    const engine = new TorrentEngine({
      id: "remote-url",
      url: "http://127.0.0.1:" + server.address().port + "/sample.torrent",
      savePath: path.join(root, "downloads"),
      tempPath: path.join(root, "work"),
      sharedTorrentClient: fakeClient,
    });
    let failure;
    engine.on("error", (_id, error) => {
      failure = error;
    });

    await engine.start();

    assert.equal(requestPath, "/sample.torrent");
    assert.deepEqual(received, metadata);
    assert.equal(engine.status, "failed");
    assert.match(failure?.message || "", /controlled fake client stop/);
  },
);
test("TorrentEngine shutdown aborts a pending remote metadata request", async (t) => {
  let requestArrivedResolve;
  let responseClosedResolve;
  const requestArrived = new Promise((resolve) => (requestArrivedResolve = resolve));
  const responseClosed = new Promise((resolve) => (responseClosedResolve = resolve));
  const server = http.createServer((_request, response) => {
    requestArrivedResolve();
    response.once("close", responseClosedResolve);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-remote-torrent-shutdown-"),
  );
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  });

  let clientAddCalled = false;
  const engine = new TorrentEngine({
    id: "remote-shutdown",
    url: "http://127.0.0.1:" + server.address().port + "/sample.torrent",
    savePath: path.join(root, "downloads"),
    tempPath: path.join(root, "work"),
    sharedTorrentClient: {
      destroyed: false,
      add() {
        clientAddCalled = true;
        throw new Error("The client must not receive incomplete metadata.");
      },
    },
  });

  const running = engine.start();
  await requestArrived;
  await engine.shutdown();
  await running;
  await responseClosed;
  assert.equal(engine.status, "paused");
  assert.equal(clientAddCalled, false);
});

test("TorrentEngine cancel aborts a pending remote metadata request", async (t) => {
  let requestArrivedResolve;
  let responseClosedResolve;
  const requestArrived = new Promise((resolve) => (requestArrivedResolve = resolve));
  const responseClosed = new Promise((resolve) => (responseClosedResolve = resolve));
  const server = http.createServer((_request, response) => {
    requestArrivedResolve();
    response.once("close", responseClosedResolve);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-remote-torrent-cancel-"),
  );
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  });

  let clientAddCalled = false;
  const engine = new TorrentEngine({
    id: "remote-cancel",
    url: "http://127.0.0.1:" + server.address().port + "/sample.torrent",
    savePath: path.join(root, "downloads"),
    tempPath: path.join(root, "work"),
    sharedTorrentClient: {
      destroyed: false,
      add() {
        clientAddCalled = true;
        throw new Error("The client must not receive incomplete metadata.");
      },
    },
  });

  const running = engine.start();
  await requestArrived;
  await engine.cancel();
  await running;
  await responseClosed;
  assert.equal(engine.status, "cancelled");
  assert.equal(clientAddCalled, false);
});

test("TorrentEngine pause aborts a pending remote metadata request", async (t) => {
  let requestArrivedResolve;
  let responseClosedResolve;
  const requestArrived = new Promise((resolve) => (requestArrivedResolve = resolve));
  const responseClosed = new Promise((resolve) => (responseClosedResolve = resolve));
  const server = http.createServer((_request, response) => {
    requestArrivedResolve();
    response.once("close", responseClosedResolve);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-remote-torrent-pause-"),
  );
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  });

  let clientAddCalled = false;
  const engine = new TorrentEngine({
    id: "remote-pause",
    url: "http://127.0.0.1:" + server.address().port + "/sample.torrent",
    savePath: path.join(root, "downloads"),
    tempPath: path.join(root, "work"),
    sharedTorrentClient: {
      destroyed: false,
      add() {
        clientAddCalled = true;
        throw new Error("The client must not receive incomplete metadata.");
      },
    },
  });

  const running = engine.start();
  await requestArrived;
  await engine.pause();
  await running;
  await responseClosed;
  assert.equal(engine.status, "paused");
  assert.equal(clientAddCalled, false);
});
