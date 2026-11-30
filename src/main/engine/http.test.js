"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { request } = require("./http");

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
