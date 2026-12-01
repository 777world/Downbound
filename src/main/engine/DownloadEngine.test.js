const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DownloadEngine } = require("./DownloadEngine");
const { ChunkDownloader } = require("./ChunkDownloader");
const {
  AUTH_REQUIRED_MESSAGE,
  getFilenameFromHeaders,
  getFilenameFromURL,
  withMimeExtension,
  isDynamicArchive,
} = require("./utils");

async function temporary(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-engine-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  return folder;
}

async function serve(t, handler) {
  const state = { requests: [] };
  const server = http.createServer((request, response) => {
    state.requests.push({
      url: request.url,
      range: request.headers.range,
      cookie: request.headers.cookie,
    });
    handler(request, response, new URL(request.url, "http://localhost"), state);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
  };
}

async function run(engine) {
  let error;
  engine.on("error", (_id, value) => {
    error = value;
  });
  await engine.start();
  return error;
}

test("RFC 6266 filename*, MIME fallback and generic Drive names resolve safely", () => {
  assert.equal(
    getFilenameFromHeaders(
      "attachment; filename=\"fallback.bin\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20final.zip",
    ),
    "résumé final.zip",
  );
  assert.equal(
    getFilenameFromHeaders("attachment; filename*=iso-8859-1''caf%E9.zip"),
    "café.zip",
  );
  assert.equal(
    getFilenameFromURL("https://drive.google.com/uc?export=download&id=abc"),
    null,
  );
  assert.equal(
    getFilenameFromURL("https://drive.google.com/identifier?id=abc"),
    null,
  );
  assert.equal(
    withMimeExtension("download", "application/zip"),
    "download.zip",
  );
  assert.equal(
    isDynamicArchive("https://drive.google.com/drive/folders/abc", {
      "content-type": "application/zip",
      "content-length": "1024",
      "content-disposition": 'attachment; filename="folder.zip"',
    }),
    true,
  );
});

test("Google Drive HTML sign-in pages fail with the actionable authentication message", async (t) => {
  const page = Buffer.from(
    '<!doctype html><html><head><title>Sign in</title></head><body><form action="https://accounts.google.com/ServiceLogin">Log in</form></body></html>',
  );
  const server = await serve(t, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": page.length,
    });
    response.end(page);
  });
  const dir = await temporary(t);
  const engine = new DownloadEngine({
    url: server.url + "/uc?export=download&id=abc",
    savePath: dir,
  });
  const error = await run(engine);
  assert.equal(error.message, AUTH_REQUIRED_MESSAGE);
  assert.equal(error.code, "AUTH_REQUIRED");
  assert.equal(engine.status, "failed");
  assert.deepEqual(await fs.readdir(dir), []);
});

test("RFC 6266 filenames are used instead of generic URL endpoints", async (t) => {
  const body = Buffer.from("PK\x03\x04fixture-archive");
  const server = await serve(t, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Length": body.length,
      "Content-Disposition":
        "attachment; filename=\"fallback.zip\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20final.zip",
      "Accept-Ranges": "bytes",
    });
    response.end(body);
  });
  const dir = await temporary(t);
  const engine = new DownloadEngine({
    url: server.url + "/identifier?id=abc",
    savePath: dir,
  });
  assert.equal(await run(engine), undefined);
  assert.equal(engine.filename, "résumé final.zip");
  assert.deepEqual(await fs.readdir(dir), ["résumé final.zip"]);
  assert.equal(
    createHash("sha256")
      .update(await fs.readFile(path.join(dir, "résumé final.zip")))
      .digest("hex"),
    createHash("sha256").update(body).digest("hex"),
  );
});

test("MIME type supplies an extension when the URL and headers have no usable name", async (t) => {
  const body = Buffer.from("PK\x03\x04mime-fallback");
  const server = await serve(t, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Length": body.length,
    });
    response.end(body);
  });
  const dir = await temporary(t);
  const engine = new DownloadEngine({
    url: server.url + "/download?token=abc",
    savePath: dir,
  });
  assert.equal(await run(engine), undefined);
  assert.equal(engine.filename, "download.zip");
  assert.deepEqual(await fs.readdir(dir), ["download.zip"]);
});

test("missing Accept-Ranges forces a complete single-connection download", async (t) => {
  const data = Buffer.alloc(4 * 1024 * 1024);
  for (let index = 0; index < data.length; index++) data[index] = index % 251;
  const server = await serve(t, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": data.length,
      "Content-Disposition": 'attachment; filename="data.bin"',
    });
    response.end(data);
  });
  const dir = await temporary(t);
  const engine = new ChunkDownloader({
    url: server.url + "/file.bin",
    savePath: dir,
    connections: 8,
  });
  assert.equal(await run(engine), undefined);
  assert.equal(engine.status, "completed");
  assert.equal(engine.resumable, false);
  assert.equal(engine.segmentCount, 1);
  assert.equal(
    server.state.requests.filter(
      (request) => request.range && request.range !== "bytes=0-0",
    ).length,
    0,
  );
  assert.equal(
    createHash("sha256")
      .update(await fs.readFile(path.join(dir, "data.bin")))
      .digest("hex"),
    createHash("sha256").update(data).digest("hex"),
  );
});

test("fresh browser response evidence skips the redundant probe but validates the actual representation", async (t) => {
  const data = Buffer.from("captured social playback fixture");
  const server = await serve(t, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": data.length,
      ETag: '"capture-v1"',
    });
    response.end(data);
  });
  const url = `${server.url}/captured.mp4?sig=fixture`;
  const metadata = {
    resourceHash: createHash("sha256").update(url).digest("hex"),
    capturedAt: Date.now(),
    statusCode: 200,
    totalSize: data.length,
    acceptRanges: false,
    rangeObserved: false,
    etag: '"capture-v1"',
  };
  const dir = await temporary(t);
  const engine = new ChunkDownloader({
    url,
    savePath: dir,
    filename: "captured.mp4",
    mimeType: "video/mp4",
    playbackMetadata: metadata,
  });

  assert.equal(await run(engine), undefined);
  assert.equal(engine.status, "completed");
  assert.deepEqual(
    server.state.requests.map(({ range }) => range),
    [undefined],
    "one validated playback GET replaces the range probe plus playback GET",
  );
  assert.deepEqual(await fs.readFile(path.join(dir, "captured.mp4")), data);
});

test("browser response evidence cannot publish bytes from a changed representation", async (t) => {
  const data = Buffer.from("different playback representation");
  const server = await serve(t, (_request, response) => {
    response.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": data.length,
      ETag: '"capture-v2"',
    });
    response.end(data);
  });
  const url = `${server.url}/captured.mp4?sig=fixture`;
  const metadata = {
    resourceHash: createHash("sha256").update(url).digest("hex"),
    capturedAt: Date.now(),
    statusCode: 200,
    totalSize: data.length,
    etag: '"capture-v1"',
  };
  const dir = await temporary(t);
  const engine = new ChunkDownloader({
    url,
    savePath: dir,
    filename: "captured.mp4",
    mimeType: "video/mp4",
    playbackMetadata: metadata,
  });

  const error = await run(engine);
  assert.equal(error.code, "SOURCE_CHANGED");
  assert.deepEqual(await fs.readdir(dir), []);
});

test("local latency benchmark confirms one fewer request with identical verified bytes", async (t) => {
  const data = Buffer.alloc(384 * 1024);
  for (let index = 0; index < data.length; index++) data[index] = index % 251;
  const sha256 = createHash("sha256").update(data).digest("hex");
  const server = await serve(t, (request, response) => {
    setTimeout(() => {
      const range = request.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
      response.setHeader("Content-Type", "video/mp4");
      response.setHeader("Accept-Ranges", "bytes");
      response.setHeader("ETag", '"benchmark-v1"');
      response.setHeader("x-checksum-sha256", sha256);
      if (range) {
        const start = Number(range[1]);
        const end = Math.min(Number(range[2]), data.length - 1);
        response.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${data.length}`,
          "Content-Length": end - start + 1,
        });
        response.end(data.subarray(start, end + 1));
      } else {
        response.writeHead(200, { "Content-Length": data.length });
        response.end(data);
      }
    }, 18);
  });
  const dir = await temporary(t);
  const timings = { probe: [], capture: [] };
  const counts = { probe: 0, capture: 0 };
  const median = (values) => {
    const ordered = [...values].sort((a, b) => a - b);
    return ordered[Math.floor(ordered.length / 2)];
  };

  for (let sample = 0; sample < 7; sample++) {
    for (const mode of ["probe", "capture"]) {
      const url = `${server.url}/benchmark-${mode}-${sample}.mp4?token=${sample}`;
      const requestCount = server.state.requests.length;
      const options = {
        url,
        savePath: dir,
        filename: `${mode}-${sample}.mp4`,
        mimeType: "video/mp4",
        connections: 1,
      };
      if (mode === "capture") {
        options.playbackMetadata = {
          resourceHash: createHash("sha256").update(url).digest("hex"),
          capturedAt: Date.now(),
          statusCode: 206,
          totalSize: data.length,
          acceptRanges: true,
          rangeObserved: true,
          etag: '"benchmark-v1"',
          sha256,
        };
      }
      const engine = new ChunkDownloader(options);
      const started = performance.now();
      assert.equal(await run(engine), undefined);
      timings[mode].push(performance.now() - started);
      counts[mode] += server.state.requests.length - requestCount;
      assert.deepEqual(
        await fs.readFile(path.join(dir, `${mode}-${sample}.mp4`)),
        data,
      );
    }
  }

  assert.equal(counts.probe, 14, "each baseline sample performs probe plus transfer");
  assert.equal(counts.capture, 7, "each captured sample performs only the transfer");
  console.info(
    `Loopback transfer benchmark (7 samples, 384 KiB, 18 ms response delay): ` +
      `probe median ${median(timings.probe).toFixed(1)} ms / ${counts.probe} requests; ` +
      `capture median ${median(timings.capture).toFixed(1)} ms / ${counts.capture} requests.`,
  );
});


test("server-provided filenames are safe on disk and retain ordinary Unicode", async (t) => {
  const body = Buffer.from("Inert filename regression fixture.");
  const cases = [
    ["report\u202e.txt", "report_.txt"],
    ["COM¹.txt", "_COM¹.txt"],
    ["CON .txt", "_CON .txt"],
    ["تقرير.txt", "تقرير.txt"],
    ["فارسی\u200cنام.txt", "فارسی\u200cنام.txt"],
  ];
  for (const [name, expected] of cases) {
    const server = await serve(t, (_request, response, url) => {
      if (url.pathname !== "/download") {
        response.writeHead(404, {"Content-Length": 0}); response.end(); return;
      }
      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": body.length,
        "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name),
        ETag: '"fixture-safe-name"',
        "Accept-Ranges": "none",
      });
      response.end(body);
    });
    const dir = await temporary(t);
    const engine = new DownloadEngine({url: server.url + "/download", savePath: dir});
    assert.equal(await run(engine), undefined);
    assert.equal(engine.status, "completed");
    assert.equal(engine.filename, expected);
    assert.deepEqual(await fs.readdir(dir), [expected]);
    assert.deepEqual(await fs.readFile(path.join(dir, expected)), body);
  }
});
