const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { ChunkDownloader } = require("./ChunkDownloader");
const { HttpConnectionBudget } = require("./http-connection-budget");
const { MAX_FILE_SEGMENTS } = require("./transfer-integrity");
const { fixtureServer, temporary } = require("../../../tests/helpers");
const { createHash } = require("node:crypto");

test("a verified positioned file cannot publish until the final checkpoint settles", {timeout:10000}, async t => {
  const dir = await temporary(t, "downbound-checksum-barrier-");
  const origin = await fixtureServer(t,{size:4*1024*1024});
  const expectedSha256 = createHash("sha256").update(origin.state.data).digest("hex");
  const target = path.join(dir,"verified.bin");
  const engine = new ChunkDownloader({
    url:origin.url+"/file.bin",savePath:dir,filename:"verified.bin",connections:2,expectedSha256,
  });
  let signalVerified;
  let releaseFlush;
  const readFinished = new Promise(resolve=>{signalVerified=resolve;});
  const flushWait = new Promise(resolve=>{releaseFlush=resolve;});
  const prepare = engine.prepare.bind(engine);
  engine.prepare = async info => {
    await prepare(info);
    const flush = engine.partials.flushCompletedPositioned.bind(engine.partials);
    engine.partials.flushCompletedPositioned = async (...args) => {
      await flushWait;
      await flush(...args);
    };
  };
  const verify = engine.verifyTransferChecksum.bind(engine);
  engine.verifyTransferChecksum = async () => {
    await verify();
    signalVerified();
  };
  let error;
  engine.on("error",(_id,failure)=>{error=failure;});
  const transfer = engine.start();
  try {
    await Promise.race([readFinished,transfer.then(()=>{throw error || new Error("Transfer unexpectedly finished");})]);
    await assert.rejects(fs.stat(target),{code:"ENOENT"});
    releaseFlush();
    await transfer;
    assert.equal(error,undefined);
    assert.equal(engine.status,"completed");
    assert.deepEqual(await fs.readFile(target),origin.state.data);
  } finally {
    releaseFlush();
    await Promise.allSettled([transfer]);
  }
});

test("one configured connection skips unnecessary range assembly", () => {
  const downloader = new ChunkDownloader({
    url: "https://example.com/large.bin",
    savePath: "C:\\temporary",
    connections: 1,
  });
  Object.assign(downloader, {
    resumable: true,
    etag: '"stable"',
    acceptRanges: true,
    dynamicArchive: false,
    totalSize: 512 * 1024 * 1024,
  });
  assert.equal(downloader.desiredSegments(), 1);
});

test("legacy per-range files can be selected for storage-path comparisons", () => {
  const downloader = new ChunkDownloader({
    url: "https://example.com/large.bin",
    savePath: "C:\\temporary",
    connections: 4,
    partialStorageMode: "parts",
  });
  assert.equal(downloader.partialStorageFor({}, 8), "parts");
});

test("chunk downloader assembles verified ranges with exact finalization bytes before publishing completion", async (t) => {
  const data = Buffer.alloc(3 * 1024 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const server = http.createServer((req, res) => {
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("ETag", '"chunk-fixture"');
    if (req.method === "HEAD") {
      res.setHeader("Content-Length", data.length);
      res.end();
      return;
    }
    const range = req.headers.range?.match(/bytes=(\d+)-(\d+)/);
    if (range) {
      const start = +range[1],
        end = Math.min(+range[2], data.length - 1);
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${data.length}`,
        "Content-Length": end - start + 1,
      });
      res.end(data.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { "Content-Length": data.length });
    res.end(data);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-chunks-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = "chunk-test";
  const downloader = new ChunkDownloader({
    id,
    url: `http://127.0.0.1:${server.address().port}/large.bin`,
    savePath: dir,
    connections: 3,
  });
  let limiterCalls = 0;
  const consume = downloader.limiter.consume.bind(downloader.limiter);
  downloader.limiter.consume = (...args) => {
    limiterCalls++;
    return consume(...args);
  };
  const finalizing = [];
  downloader.on("status", (_id, status, data) => {
    if (status === "processing")
      finalizing.push({
        data,
        published: require("node:fs").existsSync(path.join(dir, "large.bin")),
      });
  });
  const complete = new Promise((resolve, reject) => {
    downloader.once("complete", (_id, result) => resolve(result));
    downloader.once("error", (_id, error) => reject(error));
  });
  await downloader.start();
  const result = await complete;
  assert.equal(result.filename, "large.bin");
  assert.equal(
    limiterCalls,
    0,
    "unlimited transfers should not schedule a promise for each network chunk",
  );
  assert.equal(finalizing.length, 1);
  assert.equal(
    finalizing[0].data.downloadedSize,
    data.length,
    "verified segment bytes must not remain at the last 400ms progress tick",
  );
  assert.equal(finalizing[0].data.totalSize, data.length);
  assert.equal(finalizing[0].data.speed, 0);
  assert.equal(finalizing[0].data.eta, null);
  assert.equal(
    finalizing[0].published,
    false,
    "100% network bytes is still processing, not a completed output",
  );
  assert.deepEqual(await fs.readFile(path.join(dir, "large.bin")), data);
});

test("a transient range failure resumes from durable bytes without overlapping writes", async (t) => {
  const data = Buffer.alloc(3 * 1024 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  let failed = false;
  const requests = [];
  const server = http.createServer((req, res) => {
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("ETag", '"chunk-retry-fixture"');
    const range = req.headers.range?.match(/bytes=(\d+)-(\d+)/);
    if (!range) {
      res.writeHead(200, { "Content-Length": data.length });
      res.end(data);
      return;
    }
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), data.length - 1);
    requests.push({ start, end });
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${data.length}`,
      "Content-Length": end - start + 1,
    });
    if (!failed && (start !== 0 || end !== 0)) {
      failed = true;
      res.write(data.subarray(start, start + 1024));
      setTimeout(() => res.destroy(), 10);
      return;
    }
    res.end(data.subarray(start, end + 1));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-chunk-retry-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, "retry.bin");
  const downloader = new ChunkDownloader({
    url: `http://127.0.0.1:${server.address().port}/retry.bin`,
    savePath: dir,
    connections: 2,
  });
  downloader.on("error", () => {});

  await downloader.start();

  assert.equal(downloader.status, "completed");
  assert.ok(requests.length >= 4, "probe, failed range, retry and other range");
  assert.deepEqual(await fs.readFile(output), data);
});

test("range work uses bounded units while active workers stay within the setting", async (t) => {
  const { fixtureServer, temporary } = require("../../../tests/helpers");
  const fixture = await fixtureServer(t, { size: 24 * 1024 * 1024 });
  const dir = await temporary(t, "downbound-work-units-");
  const downloader = new ChunkDownloader({
    url: fixture.url + "/file.bin",
    savePath: dir,
    connections: 3,
  });
  const observedConnections = [];
  downloader.on("status", (_id, status, data) => {
    if (status === "downloading") observedConnections.push(data.connections);
  });

  await downloader.start();

  assert.equal(downloader.status, "completed");
  assert.equal(downloader.segmentCount, 6);
  assert.equal(downloader.partials.storage, "positioned");
  assert.equal(
    downloader.partials.state.offsets.reduce((sum, offset) => sum + offset, 0),
    fixture.state.data.length,
  );
  assert.deepEqual(observedConnections, [3]);
  assert.deepEqual(
    await fs.readFile(path.join(dir, "server-file.bin")),
    fixture.state.data,
  );
});

test("an idle connection splits a straggling range without stranding queued work", async (t) => {
  const { fixtureServer, temporary, waitFor } = require("../../../tests/helpers");
  let delayFirstRange = true;
  const fixture = await fixtureServer(t, {
    size: 16 * 1024 * 1024,
    extra(req, res, _url, state) {
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
      if (req.method !== "GET" || !range) return false;
      const start = Number(range[1]);
      const end = Number(range[2]);
      res.writeHead(206, {
        "Accept-Ranges": "bytes",
        ETag: state.etag,
        "Content-Range": `bytes ${start}-${end}/${state.data.length}`,
        "Content-Length": end - start + 1,
        "Content-Disposition": 'attachment; filename="server-file.bin"',
      });
      if (start !== 0 || end - start < 1024 * 1024 || !delayFirstRange) {
        res.end(state.data.subarray(start, end + 1));
        return true;
      }
      delayFirstRange = false;
      let offset = start;
      let timer;
      let closed = false;
      res.once("close", () => {
        closed = true;
        clearTimeout(timer);
      });
      const write = () => {
        if (closed) return;
        const next = Math.min(end + 1, offset + 64 * 1024);
        res.write(state.data.subarray(offset, next));
        offset = next;
        if (offset > end) res.end();
        else timer = setTimeout(write, 20);
      };
      write();
      return true;
    },
  });
  const dir = await temporary(t, "downbound-idle-range-split-");
  const initialSegments = 4;
  const downloader = new ChunkDownloader({
    url: fixture.url + "/file.bin",
    savePath: dir,
    connections: 4,
  });
  const transfer = downloader.start();

  await waitFor(
    () => downloader.segmentCount > initialSegments,
    10000,
    "idle-worker range split",
  );
  await transfer;

  assert.equal(downloader.status, "completed");
  assert.ok(fixture.state.requests.filter((request) => request.range).length > initialSegments);
  assert.deepEqual(
    await fs.readFile(path.join(dir, "server-file.bin")),
    fixture.state.data,
  );
});

test("a consistently slow range is split safely and its layout resumes after pause", async (t) => {
  const {
    fixtureServer,
    temporary,
    waitFor,
  } = require("../../../tests/helpers");
  const fileSize = 12 * 1024 * 1024;
  let slowFirstRange = true;
  const fixture = await fixtureServer(t, {
    size: fileSize,
    extra(req, res, _url, state) {
      if (req.method !== "GET" || !req.headers.range) return false;
      const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
      if (
        !match ||
        Number(match[1]) !== 0 ||
        Number(match[2]) <= Number(match[1]) ||
        !slowFirstRange
      )
        return false;
      slowFirstRange = false;
      const start = Number(match[1]);
      const end = Number(match[2]);
      res.writeHead(206, {
        "Accept-Ranges": "bytes",
        ETag: state.etag,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": end - start + 1,
      });
      let offset = start;
      let timer;
      let closed = false;
      res.once("close", () => {
        closed = true;
        clearTimeout(timer);
      });
      const write = () => {
        if (closed) return;
        const next = Math.min(end + 1, offset + 64 * 1024);
        res.write(state.data.subarray(offset, next));
        offset = next;
        if (offset > end) res.end();
        else timer = setTimeout(write, 50);
      };
      write();
      return true;
    },
  });
  const dir = await temporary(t, "downbound-slow-range-");
  const id = "slow-range-resume";
  const options = {
    id,
    url: fixture.url + "/file.bin",
    savePath: dir,
    connections: 2,
    slowWorkerPolicy: {
      observationMs: 80,
      sampleMs: 20,
      minimumBytes: 64 * 1024,
      minimumRemainingBytes: 256 * 1024,
      ratio: 0.4,
      samples: 2,
    },
  };
  const first = new ChunkDownloader(options);
  first.on("error", () => {});
  const firstRun = first.start();
  await waitFor(() => first.segmentCount > 3, 10000, "slow range reassignment");
  await first.pause();
  await firstRun;

  const statePath = path.join(dir, `.downbound-${id}.json`);
  const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
  assert.equal(saved.segments, first.segmentCount);
  assert.equal(saved.ranges.length, saved.segments);
  const ordered = saved.ranges
    .slice()
    .sort((left, right) => left.start - right.start);
  assert.equal(ordered[0].start, 0);
  assert.equal(ordered.at(-1).end, fileSize - 1);
  for (let index = 1; index < ordered.length; index++)
    assert.equal(ordered[index - 1].end + 1, ordered[index].start);

  const resumed = new ChunkDownloader(options);
  resumed.on("error", () => {});
  await resumed.start();
  assert.equal(resumed.status, "completed");
  assert.deepEqual(
    await fs.readFile(path.join(dir, "server-file.bin")),
    fixture.state.data,
  );
});

test("a single download adapts within its configured connection ceiling", async (t) => {
  const { fixtureServer, temporary } = require("../../../tests/helpers");
  const fixture = await fixtureServer(t, {
    // Keep enough ranges queued after the host budget grows; four ranges can
    // finish without ever showing the newly available third socket in use.
    size: 32 * 1024 * 1024,
    delay: 3,
  });
  const dir = await temporary(t, "downbound-adaptive-connections-");
  const budget = new HttpConnectionBudget({
    global: 8,
    initial: 2,
    maximum: 6,
  });
  const downloader = new ChunkDownloader({
    url: fixture.url + "/file.bin",
    savePath: dir,
    connections: 4,
    requestBudget: budget,
  });

  await downloader.start();

  assert.equal(downloader.status, "completed");
  assert.ok(
    fixture.state.maxActive > 2,
    `the host budget should raise concurrency after sustained successful ranges (peak=${fixture.state.maxActive}, segments=${downloader.segmentCount}, requests=${JSON.stringify(fixture.state.requests.map(({ range, method }) => ({ range, method })))}, budget=${JSON.stringify(budget.origins.get(new URL(fixture.url).origin))})`,
  );
  assert.ok(
    fixture.state.maxActive <= 4,
    "adaptive scheduling must stay within the download's configured ceiling",
  );
  assert.ok(budget.origins.get(new URL(fixture.url).origin).limit > 2);
  assert.deepEqual(
    await fs.readFile(path.join(dir, "server-file.bin")),
    fixture.state.data,
  );
});

test("paused single and segmented snapshots match settled durable bytes, not the progress ticker", async (t) => {
  const {
    temporary,
    fixtureServer,
    waitFor,
  } = require("../../../tests/helpers");
  const fixture = await fixtureServer(t, { size: 8 * 1024 ** 2, delay: 2 });
  for (const connections of [1, 3]) {
    const dir = await temporary(t, "downbound-pause-snapshot-");
    const id = `paused-${connections}`;
    const downloader = new ChunkDownloader({
      id,
      url: fixture.url + "/file.bin",
      savePath: dir,
      connections,
      speedLimit: 2 * 1024 ** 2,
    });
    const paused = [];
    downloader.on("status", (_id, status, data) => {
      if (status === "paused") paused.push(data);
    });
    downloader.on("error", () => {});
    const task = downloader.start();
    t.after(async () => {
      await downloader.pause();
      await task;
    });
    await waitFor(
      () => downloader.downloadedSize > 0,
      10000,
      "actual partial bytes before pause",
    );
    if (connections > 1)
      await waitFor(
        () => downloader.partials?.state.offsets.some((offset) => offset > 0),
        10000,
        "durable range bytes before pause",
      );
    await downloader.pause();
    await task;
    const state = JSON.parse(
      await fs.readFile(path.join(dir, `.downbound-${id}.json`), "utf8"),
    );
    const durableBytes = state.offsets.reduce((sum, offset) => sum + offset, 0);
    assert.ok(durableBytes > 0);
    assert.equal(paused.length, 1);
    assert.equal(
      paused[0].downloadedSize,
      durableBytes,
      `${connections} connection(s): paused status must publish settled durable bytes`,
    );
    assert.equal(paused[0].speed, 0);
    assert.equal(paused[0].eta, null);
    assert.equal(
      require("node:fs").existsSync(path.join(dir, "file.bin")),
      false,
    );
  }
});

test("queued medium ranges share durable checkpoints without exceeding the connection ceiling", async t => {
  const { fixtureServer, temporary } = require("../../../tests/helpers");
  const fixture = await fixtureServer(t, { size: 64 * 1024 * 1024, delay: 1 });
  const dir = await temporary(t, "downbound-medium-wave-");
  const budget = new HttpConnectionBudget({global:8,initial:8,maximum:8});
  const engine = new ChunkDownloader({url:fixture.url+"/file.bin",savePath:dir,connections:8,requestBudget:budget});
  let error;engine.on("error",(_,e)=>error=e);
  await engine.start();
  assert.equal(engine.status,"completed",error?.message);
  assert.ok(
    engine.segmentCount >= 16 && engine.segmentCount <= MAX_FILE_SEGMENTS,
    `Adaptive splitting left ${engine.segmentCount} ranges outside the allowed range`,
  );
  assert.ok(fixture.state.maxActive<=8,"Configured ceiling exceeded");
  assert.deepEqual(await fs.readFile(path.join(dir,engine.filename)),fixture.state.data);
});

test("range planning bounds recovery chunks and respects worker and origin caps", () => {
  const engine = new ChunkDownloader({url:"https://example.com/file.bin",savePath:"C:\\temporary",connections:8,requestBudget:new HttpConnectionBudget({global:8,initial:8,maximum:8})});
  Object.assign(engine,{resumable:true,etag:'"stable"',acceptRanges:true,dynamicArchive:false,totalSize:32*1024*1024});
  assert.equal(engine.desiredSegments(),15);
  engine.totalSize=64*1024*1024;assert.equal(engine.desiredSegments(),16);
  engine.totalSize=128*1024*1024;assert.equal(engine.desiredSegments(),8);
  engine.totalSize=256*1024*1024;
  assert.equal(engine.desiredSegments(),8);
  engine.totalSize=768*1024*1024;assert.equal(engine.desiredSegments(),16);
  engine.totalSize=256*1024*1024;engine.requestBudget=new HttpConnectionBudget({initial:4});
  assert.equal(engine.desiredSegments(),16);
  engine.connections=64;engine.requestBudget=new HttpConnectionBudget({global:64,initial:64,maximum:64});
  assert.equal(engine.desiredSegments(),64);
  engine.etag=null;assert.equal(engine.desiredSegments(),1);
});


for (const storage of ["positioned", "parts"]) {
  for (const doubleFailure of [false, true]) {
    test(`range recovery counts only retained bytes (${storage}, ${doubleFailure ? "reset then HTTP 500" : "reset"})`, { timeout: 15000 }, async (t) => {
      const data = Buffer.alloc(3 * 1024 * 1024);
      for (let i = 0; i < data.length; i++) data[i] = (i * 17 + Math.floor(i / 1024)) % 251;
      const prefix = 64 * 1024;
      let failures = 0, downloader, finalizing, receivedBeforeReset = false;
      const observed = [];
      const firstRangeStarts = [];
      const server = http.createServer((req, res) => {
        if (req.url !== "/data.bin") { res.writeHead(404, {"Content-Length":0}); res.end(); return; }
        const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
        const start = match ? Number(match[1]) : 0;
        const end = match ? Math.min(Number(match[2]), data.length - 1) : data.length - 1;
        if (match && end > start && start < 1024 * 1024)
          firstRangeStarts.push(start);
        if (match && end > start && start < 1024 * 1024 && failures === 1 && doubleFailure) {
          failures++; res.writeHead(500, {"Content-Length":0}); res.end(); return;
        }
        res.writeHead(match ? 206 : 200, {
          "Accept-Ranges":"bytes", ETag:'"recovery-test"', "Content-Type":"application/octet-stream",
          "Content-Length":end-start+1,
          ...(match ? {"Content-Range":`bytes ${start}-${end}/${data.length}`} : {}),
        });
        if (match && end > start && start === 0 && failures === 0) {
          failures++;
          res.write(data.subarray(start, start + prefix));
          const deadline = Date.now() + 5000;
          const timer = setInterval(() => {
            if ([...downloader.segmentStreams].some(r => r.downboundPart?.start === 0 && r.downboundPart.requestReceived >= prefix)) {
              receivedBeforeReset = true;
              clearInterval(timer); res.destroy();
            } else if (Date.now() >= deadline) { clearInterval(timer); res.destroy(); }
          }, 5);
          res.once("close", () => clearInterval(timer));
          return;
        }
        res.end(data.subarray(start,end+1));
      });
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "downbound-recovery-count-"));
      t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(dir,{recursive:true,force:true}); });
      downloader = new ChunkDownloader({id:"recovery-count",url:`http://127.0.0.1:${server.address().port}/data.bin`,filename:"data.bin",savePath:dir,connections:2,partialStorageMode:storage});
      const segment = downloader.runSegment.bind(downloader);
      downloader.runSegment = async (part, signal) => {
        try { return await segment(part,signal); }
        catch (error) { observed.push({received:part.requestReceived,committed:downloader.partials.state.offsets[part.index]}); throw error; }
      };
      let failure;
      downloader.on("error", (_id,error) => { failure = error; });
      downloader.on("status", (_id,status,progress) => { if(status==="processing") finalizing=progress.downloadedSize; });
      await downloader.start();
      assert.equal(failure,undefined);
      assert.equal(downloader.status,"completed");
      assert.equal(receivedBeforeReset,true);
      assert.equal(failures,doubleFailure ? 2 : 1);
      assert.equal(observed.length,failures);
      assert.equal(observed[0].received,prefix);
      const retained = observed[0].committed;
      assert.ok(retained > 0 && retained <= prefix,"recovery must preserve the bytes durably retained before the disconnect");
      assert.deepEqual(firstRangeStarts,doubleFailure ? [0,retained,retained] : [0,retained]);
      if(doubleFailure) {
        assert.equal(observed[1].received,0,"a failed request must not retain the previous attempt's byte count");
        assert.equal(observed[1].committed,retained,"an empty retry must preserve the previous checkpoint");
      }
      assert.equal(finalizing,data.length,"retransmitted bytes cannot inflate finalizing progress");
      assert.deepEqual(await fs.readFile(path.join(dir,"data.bin")),data);
    });
  }
}

test("a short origin throttle retries the rejected range without restarting the file", async (t) => {
  const dir = await temporary(t, "downbound-range-throttle-");
  const server = await fixtureServer(t, {
    size: 4 * 1024 * 1024,
    extra(request, response, _url, state) {
      if (!/^bytes=\d{2,}-\d+$/.test(request.headers.range || "") || state.failures)
        return false;
      state.failures++;
      response.writeHead(429, { "Retry-After": "1" });
      response.end();
      return true;
    },
  });
  const engine = new ChunkDownloader({ url: `${server.url}/file.bin`, savePath: dir, connections: 2 });
  engine.on("error", (_id, error) => assert.fail(error));
  await engine.start();
  assert.equal(engine.status, "completed");
  assert.equal(server.state.failures, 1);
  assert.equal(server.state.requests.filter((request) => request.range === "bytes=0-0").length, 1);
  assert.deepEqual(await fs.readFile(path.join(dir, engine.filename)), server.state.data);
});

test("repeated disconnects can recover when every attempt makes durable range progress", async (t) => {
  const dir = await temporary(t, "downbound-progress-retry-");
  const server = await fixtureServer(t, {
    size: 4 * 1024 * 1024,
    extra(request, response, _url, state) {
      const range = /^bytes=(\d+)-(2097151)$/.exec(request.headers.range || "");
      if (!range || state.failures >= 3) return false;
      state.failures++;
      const start = Number(range[1]);
      const end = Number(range[2]);
      response.writeHead(206, {
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${state.data.length}`,
        "Content-Type": "application/octet-stream",
        ETag: state.etag,
      });
      response.write(state.data.subarray(start, start + 512 * 1024));
      const abort = setTimeout(() => response.destroy(), 100);
      response.once("close", () => clearTimeout(abort));
      return true;
    },
  });
  const engine = new ChunkDownloader({ url: `${server.url}/file.bin`, savePath: dir, connections: 2 });
  engine.on("error", (_id, error) => assert.fail(error));
  await engine.start();
  assert.equal(engine.status, "completed");
  assert.equal(server.state.failures, 3);
  assert.deepEqual(await fs.readFile(path.join(dir, engine.filename)), server.state.data);
});
