"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { fixtureServer } = require("../../../tests/helpers");
const { request } = require("./http");
const { createRequestIdentity } = require("./request-identity");
const { normalizeCookieJar } = require("./cookie-jar");

async function drain(response) {
  response.resume();
  await new Promise((resolve) => response.once("end", resolve));
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("HTTP redirect policy rejects a disallowed CDN hop before sending a request", async (t) => {
  let secondServerRequests = 0;
  const second = http.createServer((_request, response) => {
    secondServerRequests++;
    response.end("should not be requested");
  });
  const secondUrl = await listen(second);
  t.after(() => new Promise((resolve) => second.close(resolve)));
  const first = http.createServer((_request, response) => {
    response.writeHead(302, { location: `${secondUrl}/segment.ts` });
    response.end();
  });
  const firstUrl = await listen(first);
  t.after(() => new Promise((resolve) => first.close(resolve)));

  await assert.rejects(
    request(`${firstUrl}/manifest.m3u8`, {
      allowRedirect: (url) => new URL(url).origin === firstUrl,
    }),
    /redirected outside the allowed download hosts/,
  );
  assert.equal(secondServerRequests, 0);
});

test("HTTP redirect policy can permit a validated same-origin redirect", async (t) => {
  const target = http.createServer((_request, response) => response.end("ready"));
  const targetUrl = await listen(target);
  t.after(() => new Promise((resolve) => target.close(resolve)));
  const origin = http.createServer((_request, response) => {
    response.writeHead(307, { location: `${targetUrl}/media.mp4` });
    response.end();
  });
  const originUrl = await listen(origin);
  t.after(() => new Promise((resolve) => origin.close(resolve)));

  const result = await request(`${originUrl}/redirect`, {
    allowRedirect: (url) => url === `${targetUrl}/media.mp4`,
  });
  assert.equal(result.url, `${targetUrl}/media.mp4`);
  assert.equal(result.response.statusCode, 200);
  result.response.resume();
});

test("HTTP redirects strip sensitive headers before crossing origins", async (t) => {
  let receivedHeaders;
  const target = http.createServer((request, response) => {
    receivedHeaders = request.headers;
    response.end("ready");
  });
  const targetUrl = await listen(target);
  t.after(() => new Promise((resolve) => target.close(resolve)));
  const origin = http.createServer((_request, response) => {
    response.writeHead(302, { location: `${targetUrl}/file.bin` });
    response.end();
  });
  const originUrl = await listen(origin);
  t.after(() => new Promise((resolve) => origin.close(resolve)));

  const result = await request(`${originUrl}/redirect`, {
    headers: {
      Authorization: "Bearer secret-token",
      Cookie: "session=secret-cookie",
      "X-Request-Id": "download-42",
    },
  });
  result.response.resume();

  assert.equal(result.url, `${targetUrl}/file.bin`);
  assert.equal(receivedHeaders.authorization, undefined);
  assert.equal(receivedHeaders.cookie, undefined);
  assert.equal(receivedHeaders["x-request-id"], "download-42");
  assert.equal(result.headers.Authorization, undefined);
  assert.equal(result.headers.Cookie, undefined);
  assert.equal(result.headers["X-Request-Id"], "download-42");
});

async function captureHeaders(t, options = {}) {
  let seen;
  const server = http.createServer((incoming, response) => {
    seen = incoming.headers;
    response.end("ok");
  });
  const url = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { response } = await request(`${url}/file.bin`, options);
  await drain(response);
  return seen;
}

test("a direct download without a caller identity uses the browser identity", async (t) => {
  const seen = await captureHeaders(t);
  assert.match(seen["user-agent"], /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\)/);
  assert.match(seen["user-agent"], /Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
  assert.equal(seen["accept-language"], "en-US,en;q=0.9");
  assert.equal(seen.accept, "*/*");
  // Byte ranges require the server not to compress the payload.
  assert.equal(seen["accept-encoding"], "identity");
});

test("a caller-supplied identity wins in any letter case", async (t) => {
  const seen = await captureHeaders(t, {
    headers: { "user-agent": "Browser/1.0", ACCEPT: "video/*" },
  });
  assert.equal(seen["user-agent"], "Browser/1.0");
  assert.equal(seen.accept, "video/*");
});

test("identifying as Downbound replaces the browser identity", async (t) => {
  const seen = await captureHeaders(t, {
    requestIdentity: createRequestIdentity({ identifyAsDownbound: true }),
  });
  assert.match(seen["user-agent"], /^Downbound\//);
  assert.doesNotMatch(seen["user-agent"], /Mozilla/);
});

test("the identity preference carries the interface language", async (t) => {
  const seen = await captureHeaders(t, {
    requestIdentity: createRequestIdentity({ language: "ja" }),
  });
  assert.equal(seen["accept-language"], "ja-JP,ja;q=0.9,en;q=0.8");
});

test("an untrusted local certificate fails as a certificate error", async (t) => {
  const fixture = await fixtureServer(t, { tls: true, size: 4096 });
  await assert.rejects(request(`${fixture.url}/file.bin`), (error) => {
    assert.equal(error.code, "CERTIFICATE_ERROR");
    assert.equal(error.retryable, false);
    assert.equal(typeof error.certificateCode, "string");
    assert.match(error.message, /certificate/i);
    return true;
  });
});

test("turning system certificate trust off still verifies the bundled roots", async (t) => {
  const fixture = await fixtureServer(t, { tls: true, size: 4096 });
  await assert.rejects(
    request(`${fixture.url}/file.bin`, { trustSystemCertificates: false }),
    (error) => error.code === "CERTIFICATE_ERROR",
  );
});

test("a supplied CA makes the same connection usable", async (t) => {
  const fixture = await fixtureServer(t, { tls: true, size: 4096 });
  const { response } = await request(`${fixture.url}/file.bin`, {
    requestOptions: { ca: fixture.cert },
  });
  assert.equal(response.statusCode, 200);
  await drain(response);
});

test("a cookie jar follows the redirect without carrying the first host's cookie", async (t) => {
  const seen = {};
  const target = http.createServer((incoming, response) => {
    seen.target = incoming.headers.cookie;
    response.end("ok");
  });
  await new Promise((resolve) => target.listen(0, resolve));
  t.after(() => new Promise((resolve) => target.close(resolve)));
  const origin = http.createServer((incoming, response) => {
    seen.origin = incoming.headers.cookie;
    response.writeHead(302, {
      location: `http://localhost:${target.address().port}/file.bin`,
    });
    response.end();
  });
  await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => origin.close(resolve)));

  const jar = normalizeCookieJar([
    { name: "origin", value: "1", domain: "127.0.0.1", path: "/" },
    { name: "cdn", value: "2", domain: "localhost", path: "/" },
  ]);
  const { response, headers } = await request(
    `http://127.0.0.1:${origin.address().port}/start`,
    { headers: { Cookie: "legacy=yes" }, cookieJar: jar },
  );
  await drain(response);
  // The jar is authoritative for every hop, so the legacy header is not sent.
  assert.equal(seen.origin, "origin=1");
  assert.equal(seen.target, "cdn=2");
  assert.equal(headers.Cookie, undefined);
});

test("a jar never appears in the returned request description", async (t) => {
  const server = http.createServer((_incoming, response) => {
    response.writeHead(403);
    response.end("refused");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const jar = normalizeCookieJar([
    {
      name: "session",
      value: "super-secret-value",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  const { response, headers } = await request(
    `http://127.0.0.1:${server.address().port}/file.bin`,
    { cookieJar: jar },
  );
  await drain(response);
  assert.equal(response.statusCode, 403);
  assert.equal(headers.Cookie, undefined);
  assert.doesNotMatch(JSON.stringify(headers), /super-secret-value/);
});
