const http = require("node:http");
const { parentPort, workerData } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");

const bytes = workerData.bytes;
const firstByteDelayMs = Math.max(0, Number(workerData.firstByteDelayMs) || 0);
const perConnectionBytesPerSecond =
  Math.max(0, Number(workerData.perConnectionMiBps) || 0) * 1024 ** 2;
const block = Buffer.alloc(1024 * 1024);
for (let index = 0; index < block.length; index++) block[index] = index % 251;

const requests = [];
const sockets = new Set();
let active = 0;
let maxActive = 0;
let firstRequestAt = null;
let firstResponseByteAt = null;
let firstPayloadRequestAt = null;
let firstPayloadByteAt = null;
let firstRequestReported = false;

const server = http.createServer((request, response) => {
  const record = {
    startedAt: performance.now(),
    finishedAt: null,
    probe:
      request.method === "HEAD" || request.headers.range === "bytes=0-0",
  };
  if (request.socket.remotePort) sockets.add(request.socket.remotePort);
  if (firstRequestAt === null) {
    firstRequestAt = record.startedAt;
    if (!firstRequestReported) {
      firstRequestReported = true;
      parentPort.postMessage({ type: "first-request" });
    }
  }
  if (!record.probe && firstPayloadRequestAt === null)
    firstPayloadRequestAt = record.startedAt;
  requests.push(record);

  let start = 0;
  let end = bytes - 1;
  if (request.headers.range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range);
    if (!match) return response.writeHead(416).end();
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), end) : end;
    response.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${bytes}`,
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
      ETag: '"downbound-mdm-benchmark-v1"',
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="benchmark.bin"',
    });
  } else {
    response.writeHead(200, {
      "Content-Length": bytes,
      "Accept-Ranges": "bytes",
      ETag: '"downbound-mdm-benchmark-v1"',
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="benchmark.bin"',
    });
  }
  if (request.method === "HEAD") return response.end();

  active++;
  maxActive = Math.max(maxActive, active);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    active--;
    record.finishedAt = performance.now();
  };
  response.once("finish", release);
  response.once("close", release);

  let offset = start;
  let firstBodyAt = null;
  const wait = (ms) =>
    new Promise((resolve) => {
      if (ms <= 0 || response.destroyed) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        response.removeListener("close", done);
        resolve();
      }
      response.once("close", done);
    });
  const drain = () =>
    new Promise((resolve) => {
      if (response.destroyed) return resolve();
      const finish = () => {
        response.removeListener("close", finish);
        response.removeListener("drain", finish);
        resolve();
      };
      response.once("drain", finish);
      response.once("close", finish);
    });
  const write = async () => {
    await wait(firstByteDelayMs);
    firstBodyAt = performance.now();
    while (!response.destroyed && offset <= end) {
      const blockOffset = offset % block.length;
      const maxChunk = perConnectionBytesPerSecond ? 256 * 1024 : block.length;
      const length = Math.min(
        block.length - blockOffset,
        maxChunk,
        end - offset + 1,
      );
      offset += length;
      if (firstResponseByteAt === null) firstResponseByteAt = performance.now();
      if (!record.probe && firstPayloadByteAt === null) {
        firstPayloadByteAt = performance.now();
        parentPort.postMessage({ type: "first-payload-byte" });
      }
      if (!response.write(block.subarray(blockOffset, blockOffset + length)))
        await drain();
      if (perConnectionBytesPerSecond) {
        const expectedElapsedMs =
          ((offset - start) / perConnectionBytesPerSecond) * 1000;
        await wait(expectedElapsedMs - (performance.now() - firstBodyAt));
      }
    }
    if (!response.destroyed) response.end();
  };
  write().catch(() => response.destroy());
});

parentPort.on("message", (message) => {
  if (message.type === "stats") {
    const started = requests.map((record) => record.startedAt);
    const finished = requests
      .map((record) => record.finishedAt)
      .filter(Number.isFinite);
    parentPort.postMessage({
      id: message.id,
      stats: {
        requests: requests.length,
        uniqueSockets: sockets.size,
        maxActive,
        serverRequestToFirstByteMs:
          firstRequestAt === null || firstResponseByteAt === null
            ? null
            : firstResponseByteAt - firstRequestAt,
        serverPayloadRequestToFirstByteMs:
          firstPayloadRequestAt === null || firstPayloadByteAt === null
            ? null
            : firstPayloadByteAt - firstPayloadRequestAt,
        requestWindowMs:
          started.length && finished.length
            ? Math.max(...finished) - Math.min(...started)
            : null,
      },
    });
  } else if (message.type === "close") {
    server.closeAllConnections();
    server.close(() => parentPort.close());
  }
});

server.listen(0, "127.0.0.1", () => {
  parentPort.postMessage({ type: "ready", port: server.address().port });
});
