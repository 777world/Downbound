"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validatePublicUrl, createPublicLookup } = require("./public-transfer-policy");
const { request } = require("./http");

test("archive policy accepts only HTTPS archive-owned DNS names and no credentials or nonstandard port", () => {
  for (const url of ["https://archive.org/download/id/a.mp4", "https://ia123.us.archive.org/a.mp4"])
    assert.equal(validatePublicUrl(url, "archive-public"), url);
  for (const url of ["http://archive.org/a", "https://archive.org.evil.test/a",
    "https://evilarchive.org/a", "https://archive.org:8443/a",
    "https://a:b@archive.org/a", "https://127.0.0.1/a", "https://[::1]/a"])
    assert.throws(() => validatePublicUrl(url, "archive-public"), /public|credentials|protocol/i);
  assert.throws(() => validatePublicUrl("https://archive.org/a", "unknown"), /policy/i);
});

test("public DNS lookup returns only validated addresses and rejects mixed or private results", async () => {
  const resolve = (addresses, options = { all: true }) => new Promise((resolve, reject) => {
    const lookup = createPublicLookup((_host, _options, done) => done(null, addresses));
    lookup("archive.org", options, (error, address, family) => error ? reject(error) : resolve({ address, family }));
  });
  const public4 = { address: "8.8.8.8", family: 4 };
  const public6 = { address: "2606:4700:4700::1111", family: 6 };
  assert.deepEqual((await resolve([public4, public6])).address, [public4, public6]);
  assert.deepEqual(await resolve([public4, public6], { family: 6 }), public6);
  for (const address of ["127.0.0.1", "192.168.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "2001:db8::1"]) {
    const record = { address, family: require("node:net").isIP(address) };
    await assert.rejects(resolve([record]), /public/i);
    await assert.rejects(resolve([public4, record]), /public/i);
  }
  await assert.rejects(resolve([]), /public/i);
  await assert.rejects(resolve([{address: "8.8.8.8", family: 6}]), /public/i);
});

test("HTTP public policy rejects unsafe targets before any connection or budget acquisition", async () => {
  let acquisitions = 0;
  const budget = { acquire() { acquisitions++; throw new Error("unexpected network"); } };
  for (const url of ["http://archive.org/a", "https://localhost/a", "https://127.0.0.1/a"])
    await assert.rejects(request(url, { networkPolicy: "archive-public", budget }), /public/i);
  await assert.rejects(request("https://archive.org/a", { networkPolicy: "archive-public", headers: { Host: "localhost" }, budget }), /header/i);
  await assert.rejects(request("https://archive.org/a", { networkPolicy: "archive-public", requestOptions: { rejectUnauthorized: false }, budget }), /options/i);
  assert.equal(acquisitions, 0);
});

test("provider queue policy is persisted and forwarded to its transfer engine", async (t) => {
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const { EventEmitter } = require("node:events");
  const { Database } = require("../database/database");
  const { DownloadsRepo } = require("../database/downloads-repo");
  const { DownloadManager } = require("./DownloadManager");
  const folder = await fs.mkdtemp(path.join(__dirname, ".public-policy-test-"));
  const database = new Database(folder);
  await database.initialize();
  const repo = new DownloadsRepo(database);
  let forwarded;
  const manager = new DownloadManager({
    settings: { defaultDownloadPath: folder, autoStartDownloads: false },
    downloadsRepo: repo,
    tempPath: path.join(folder, "work"),
    engineFactory: (_item, options) => { forwarded = options; return new EventEmitter(); },
  });
  t.after(async () => { manager.stopped = true; database.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const url = "https://archive.org/download/item/clip.mp4";
  await assert.rejects(manager.addDownload({url: "https://localhost/a", networkPolicy: "archive-public"}), /public/i);
  await assert.rejects(manager.addDownload({url, networkPolicy: "archive-public", headers: {Cookie: "secret"}}), /header/i);
  const id = await manager.addDownload({url, networkPolicy: "archive-public"});
  assert.equal(repo.get(id).networkPolicy, "archive-public");
  await assert.rejects(manager.recover(id, {url:"ftp://archive.org/file"}), /protocols: http:, https:/i);
  await assert.rejects(manager.recover(id, {url:"https://localhost/file"}), /public/i);
  assert.equal(repo.get(id).url, url);
  await assert.rejects(manager.refreshBrowserDownload(id, {url}), /browser session/i);
  manager.createEngine(manager.requireItem(id));
  assert.equal(forwarded.networkPolicy, "archive-public");
});

test("public HTTPS redirect rejects an unsafe hop and releases its connection budget", async (t) => {
  const https = require("node:https");
  const { EventEmitter } = require("node:events");
  let calls = 0, releases = 0, destroyed = 0;
  t.mock.method(https, "request", (_url, options, onResponse) => {
    calls++;
    assert.equal(typeof options.agent.options.lookup, "function");
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = () => {
      const response = new EventEmitter();
      response.statusCode = 302;
      response.headers = { location: "https://127.0.0.1/secret" };
      response.destroy = () => { destroyed++; response.emit("close"); };
      onResponse(response);
      req.emit("response", response);
    };
    return req;
  });
  const budget = { async acquire() { return () => { releases++; }; } };
  await assert.rejects(request("https://archive.org/download/item/clip.mp4", {networkPolicy:"archive-public",budget}), /public/i);
  assert.equal(calls, 1);
  assert.equal(destroyed, 1);
  assert.equal(releases, 1);
});

test("Commons transfer policy uses one stream, identifiable requests and conservative rate-limit backoff", async t => {
  const {ChunkDownloader}=require("./ChunkDownloader");
  const https=require("node:https");
  const {EventEmitter}=require("node:events");
  const url="https://upload.wikimedia.org/wikipedia/commons/e/ec/Example.webm";
  const chunk=new ChunkDownloader({url,networkPolicy:"commons-public",connections:64});
  Object.assign(chunk,{resumable:true,etag:'"valid"',acceptRanges:true,totalSize:32*1024*1024});
  assert.equal(chunk.connections,1);
  assert.equal(chunk.desiredSegments(),1);
  const normal=new ChunkDownloader({url,connections:8});
  assert.equal(normal.connections,8);
  const observed=[];
  let releaseInfo;
  t.mock.method(https,"request",(_url,options,onResponse)=>{
    assert.equal(options.agent.maxSockets,1);
    assert.equal(options.headers["User-Agent"],"Downbound/"+require("../../../package.json").version+" ("+require("../../../package.json").homepage+")");
    assert.equal(typeof options.agent.options.lookup,"function");
    const req=new EventEmitter();req.setTimeout=()=>{};
    req.end=()=>{
      const response=new EventEmitter();
      response.statusCode=429;
      response.headers=observed.length?{"retry-after":"120"}:{};
      response.destroy=()=>response.emit("close");
      observed.push(response);
      onResponse(response);req.emit("response",response);
    };
    return req;
  });
  const budget={async acquire(){return info=>{releaseInfo=info;};}};
  const first=await request(url,{networkPolicy:"commons-public",budget});
  assert.equal(first.response.retryAfterMs,60000);
  first.response.destroy();
  assert.equal(releaseInfo.retryAfterMs,60000);
  const second=await request(url,{networkPolicy:"commons-public",budget});
  assert.equal(second.response.retryAfterMs,120000);
  second.response.destroy();
  assert.equal(releaseInfo.retryAfterMs,120000);
});

test("Commons probe never guesses a checksum-sidecar URL",async t=>{
  const {ChunkDownloader}=require("./ChunkDownloader");
  const https=require("node:https");
  const {EventEmitter}=require("node:events");
  const url="https://upload.wikimedia.org/wikipedia/commons/e/ec/Example.webm";
  const urls=[];
  t.mock.method(https,"request",(target,options,onResponse)=>{
    urls.push(target.href);
    assert.equal(options.headers.Range,"bytes=0-0");
    const req=new EventEmitter();req.setTimeout=()=>{};
    req.end=()=>{
      const response=new EventEmitter();
      response.statusCode=206;
      response.headers={"content-range":"bytes 0-0/6000","content-length":"1","content-type":"video/webm","accept-ranges":"bytes",etag:'"fixture"'};
      response.destroy=()=>response.emit("close");
      onResponse(response);req.emit("response",response);
    };
    return req;
  });
  const engine=new ChunkDownloader({url,networkPolicy:"commons-public"});
  const info=await engine.probe();
  assert.equal(info.totalSize,6000);
  assert.deepEqual(urls,[url]);
});
