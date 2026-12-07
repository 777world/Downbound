"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { request } = require("../src/main/engine/http");
const { startFaultServer } = require("./helpers/fault-server");

async function drain(response) {
  response.resume();
  await new Promise((resolve) => response.once("end", resolve));
}

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.on("error", reject);
  });
}

test("the fixture serves deterministic bytes, ranges and an ETag", async (t) => {
  const fixture = await startFaultServer(t, { size: 4096 });
  const { response } = await request(`${fixture.url}/file.bin`, {
    headers: { Range: "bytes=0-99" },
  });
  assert.equal(response.statusCode, 206);
  assert.equal(response.headers["content-range"], "bytes 0-99/4096");
  assert.equal(response.headers["content-length"], "100");
  assert.equal(response.headers.etag, '"fixture-v1"');
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  assert.equal(body.length, 100);
  assert.equal(body[0], 0);
  assert.equal(body[99], 99);
});

test("ranges disabled ignores a range and serves the whole file", async (t) => {
  const fixture = await startFaultServer(t, { size: 2048, ranges: false });
  const { response } = await request(`${fixture.url}/file.bin`, {
    headers: { Range: "bytes=0-99" },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-length"], "2048");
  await drain(response);
});

test("the bot check refuses the application identity but accepts a browser one", async (t) => {
  const fixture = await startFaultServer(t, { size: 1024, botCheck: true });
  const refused = await get(`${fixture.url}/file.bin`, {
    "User-Agent": "Downbound/2.0",
  });
  assert.equal(refused.status, 403);
  const { response } = await request(`${fixture.url}/file.bin`);
  assert.equal(response.statusCode, 200);
  await drain(response);
});

test("a required cookie is enforced per request", async (t) => {
  const fixture = await startFaultServer(t, {
    size: 512,
    requireCookie: { name: "session", value: "abc123" },
  });
  const missing = await get(`${fixture.url}/file.bin`);
  assert.equal(missing.status, 403);
  const allowed = await get(`${fixture.url}/file.bin`, {
    Cookie: "theme=dark; session=abc123",
  });
  assert.equal(allowed.status, 200);
});

test("a 429 burst answers with Retry-After before serving", async (t) => {
  const fixture = await startFaultServer(t, {
    size: 512,
    status429Burst: 1,
    retryAfterSeconds: 3,
  });
  const { response } = await request(`${fixture.url}/file.bin`);
  assert.equal(response.statusCode, 429);
  assert.equal(response.retryAfterMs, 3000);
  response.destroy();
  const second = await request(`${fixture.url}/file.bin`);
  assert.equal(second.response.statusCode, 200);
  await drain(second.response);
});

test("a dropped connection reports fewer bytes than the file", async (t) => {
  const fixture = await startFaultServer(t, {
    size: 64 * 1024,
    dropAfterBytes: 4096,
  });
  let received = 0;
  await assert.rejects(
    new Promise((resolve, reject) => {
      const req = http.get(`${fixture.url}/file.bin`, (response) => {
        response.on("data", (chunk) => {
          received += chunk.length;
        });
        response.on("end", resolve);
        response.on("error", reject);
      });
      req.on("error", reject);
    }),
  );
  assert.equal(received, 4096);
  assert.equal(fixture.state.dropped, 1);
});

test("fault scheduling leaves probe ranges intact and cuts only the selected long response", async (t) => {
  const fixture = await startFaultServer(t, {
    size: 16 * 1024,
    dropAfterBytes: 4096,
    dropEvery: 2,
    latencyMs: 30,
  });
  const source = `${fixture.url}/file.bin`;
  await get(source, { Range: "bytes=0-0" });
  const probe = await get(source, { Range: "bytes=0-0" });
  assert.equal(probe.body.length, 1);
  const requests = await Promise.allSettled([get(source), get(source)]);
  assert.equal(requests.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(requests.filter((result) => result.status === "rejected").length, 1);
  assert.equal(fixture.state.dropped, 1);
});

test("the HTML interstitial is served as a web page", async (t) => {
  const fixture = await startFaultServer(t, {
    size: 512,
    htmlInterstitial: true,
  });
  const { response } = await request(`${fixture.url}/file.bin`);
  assert.match(response.headers["content-type"], /^text\/html/);
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.match(Buffer.concat(chunks).toString("utf8"), /Sign in/);
});

test("the ETag mode switches between strong, weak, absent and changing", async (t) => {
  const fixture = await startFaultServer(t, { size: 256 });
  const etag = async () => {
    const { response } = await request(`${fixture.url}/file.bin`);
    const value = response.headers.etag;
    await drain(response);
    return value;
  };
  assert.equal(await etag(), '"fixture-v1"');
  fixture.settings.etagMode = "weak";
  assert.equal(await etag(), 'W/"fixture-v1"');
  fixture.settings.etagMode = "none";
  assert.equal(await etag(), undefined);
  fixture.settings.etagMode = "changes";
  const first = await etag();
  const second = await etag();
  assert.notEqual(first, second);
});

test("the connection cap refuses a request while another transfer is open", async (t) => {
  const fixture = await startFaultServer(t, {
    size: 2 * 1024 * 1024,
    maxConnections: 1,
    perConnectionBytesPerSecond: 64 * 1024,
    slowConnectionBytesPerSecond: 64 * 1024,
    slowConnectionRatio: 1,
  });
  const first = await request(`${fixture.url}/file.bin`);
  assert.equal(first.response.statusCode, 200);
  const second = await request(`${fixture.url}/file.bin`);
  assert.equal(second.response.statusCode, 429);
  first.response.destroy();
  second.response.destroy();
});
