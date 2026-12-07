"use strict";

// A local server whose failure modes are switchable, so retry, budget, redirect
// and compatibility behaviour can be tested without the public internet. Every
// switch is independent; a scenario opts into only what it needs.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const { resolveOpenSSL } = require("../helpers");

const DEFAULTS = Object.freeze({
  tls: false,
  size: 4 * 1024 * 1024,
  contentType: "application/octet-stream",
  filename: "fixture.bin",
  ranges: true,
  etagMode: "strong",
  latencyMs: 0,
  perConnectionBytesPerSecond: 0,
  slowConnectionRatio: 0,
  slowConnectionBytesPerSecond: 256 * 1024,
  dropAfterBytes: 0,
  dropEvery: 1,
  maxConnections: 0,
  status429Burst: 0,
  status503Burst: 0,
  retryAfterSeconds: 0,
  redirectTo: null,
  requireCookie: null,
  requireHeader: null,
  botCheck: false,
  contentDisposition: "attachment",
  htmlInterstitial: false,
});

function fixtureBytes(size) {
  const data = Buffer.alloc(size);
  for (let index = 0; index < size; index++) data[index] = index % 251;
  return data;
}

function wait(milliseconds) {
  return milliseconds > 0
    ? new Promise((resolve) => setTimeout(resolve, milliseconds))
    : Promise.resolve();
}

function cookieValues(header) {
  const values = new Map();
  for (const part of String(header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    values.set(
      part.slice(0, separator).trim(),
      part.slice(separator + 1).trim(),
    );
  }
  return values;
}

async function certificate(t) {
  const folder = await fs.mkdtemp(
    path.join(os.tmpdir(), "downbound-fault-tls-"),
  );
  t.after(() =>
    fs.rm(folder, { recursive: true, force: true }).catch(() => {}),
  );
  const openssl = resolveOpenSSL();
  execFileSync(
    openssl,
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      path.join(folder, "key.pem"),
      "-out",
      path.join(folder, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return {
    cert: await fs.readFile(path.join(folder, "cert.pem")),
    key: await fs.readFile(path.join(folder, "key.pem")),
  };
}

// t is optional so scripts can start the server without a test context.
async function startFaultServer(t, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const data = fixtureBytes(settings.size);
  const state = {
    requests: 0,
    active: 0,
    maxActive: 0,
    bytesWritten: 0,
    dropped: 0,
    statuses: [],
    etagSeen: [],
    cookiesSeen: [],
  };
  const slow = new Set();
  let throttled = 0;

  const etagFor = () => {
    if (settings.etagMode === "none") return undefined;
    if (settings.etagMode === "weak") return 'W/"fixture-v1"';
    if (settings.etagMode === "changes") return `"fixture-v${state.requests}"`;
    return '"fixture-v1"';
  };

  const refused = async (res, status, extra = {}) => {
    state.statuses.push(status);
    const headers = { "content-type": "text/plain", ...extra };
    if (settings.retryAfterSeconds && [429, 503].includes(status))
      headers["retry-after"] = String(settings.retryAfterSeconds);
    res.writeHead(status, headers);
    res.end(`fixture ${status}`);
  };

  const handle = async (req, res) => {
    const requestNumber = ++state.requests;
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    res.once("close", () => {
      state.active--;
    });
    const url = new URL(req.url, "http://localhost");

    await wait(settings.latencyMs);

    if (settings.status429Burst > 0) {
      settings.status429Burst--;
      return refused(res, 429);
    }
    if (settings.status503Burst > 0) {
      settings.status503Burst--;
      return refused(res, 503);
    }
    if (settings.redirectTo && url.pathname !== "/redirected") {
      state.statuses.push(302);
      res.writeHead(302, {
        location: `${settings.redirectTo}/redirected${url.search}`,
      });
      return res.end();
    }
    if (settings.maxConnections && state.active > settings.maxConnections)
      return refused(res, 429, { "retry-after": "1" });
    if (settings.requireHeader) {
      const actual = req.headers[settings.requireHeader.name.toLowerCase()];
      if (actual !== settings.requireHeader.value) return refused(res, 403);
    }
    if (settings.requireCookie) {
      state.cookiesSeen.push(req.headers.cookie || "");
      const cookies = cookieValues(req.headers.cookie);
      if (
        cookies.get(settings.requireCookie.name) !==
        settings.requireCookie.value
      )
        return refused(res, 403);
    }
    if (settings.botCheck) {
      const agent = String(req.headers["user-agent"] || "");
      const browserLike =
        /^Mozilla\/5\.0 .*Chrome\/\d+/.test(agent) &&
        Boolean(req.headers["accept-language"]);
      if (!browserLike) return refused(res, 403);
    }
    if (settings.htmlInterstitial) {
      state.statuses.push(200);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(
        "<!doctype html><html><body><form>Sign in to continue</form></body></html>",
      );
    }

    let start = 0;
    let end = data.length - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (settings.ranges && range) {
      start = range[1] ? Number(range[1]) : 0;
      end = range[2] ? Number(range[2]) : data.length - 1;
      if (start > end || start >= data.length) {
        res.writeHead(416, { "content-range": `bytes */${data.length}` });
        return res.end();
      }
      end = Math.min(end, data.length - 1);
      status = 206;
    }

    const etag = etagFor();
    if (etag) {
      state.etagSeen.push(etag);
      if (req.headers["if-range"] && req.headers["if-range"] !== etag) {
        // The representation changed; the whole file is sent instead.
        start = 0;
        end = data.length - 1;
        status = 200;
      }
    }
    state.statuses.push(status);
    const headers = {
      "content-type": settings.contentType,
      "content-length": String(end - start + 1),
      "accept-ranges": settings.ranges ? "bytes" : "none",
    };
    if (etag) headers.etag = etag;
    if (status === 206)
      headers["content-range"] = `bytes ${start}-${end}/${data.length}`;
    if (settings.contentDisposition === "attachment")
      headers["content-disposition"] =
        `attachment; filename="${settings.filename}"`;
    else if (settings.contentDisposition === "inline")
      headers["content-disposition"] =
        `inline; filename="${settings.filename}"`;
    res.writeHead(status, headers);
    if (req.method === "HEAD") return res.end();

    if (
      settings.dropAfterBytes > 0 &&
      end - start + 1 > settings.dropAfterBytes &&
      requestNumber % settings.dropEvery === 0
    ) {
      const prefix = data.subarray(start, start + settings.dropAfterBytes);
      state.bytesWritten += prefix.length;
      res.write(prefix, () => {
        state.dropped++;
        req.socket.destroy();
      });
      return;
    }

    const rate =
      settings.perConnectionBytesPerSecond &&
      (slow.has(requestNumber) ||
        (settings.slowConnectionRatio > 0 &&
          Math.random() < settings.slowConnectionRatio))
        ? settings.slowConnectionBytesPerSecond
        : settings.perConnectionBytesPerSecond;
    const chunkSize = 64 * 1024;
    let position = start;
    const write = () => {
      if (res.destroyed) return;
      const next = Math.min(end + 1, position + chunkSize);
      const chunk = data.subarray(position, next);
      position = next;
      state.bytesWritten += chunk.length;
      const flushed = res.write(chunk);
      if (position > end) return res.end();
      const delay = rate ? Math.ceil((chunk.length / rate) * 1000) : 0;
      const continueWriting = () => setTimeout(write, delay);
      if (flushed) continueWriting();
      else res.once("drain", continueWriting);
    };
    // Reserved for deterministic slow-connection scenarios in benchmarks.
    if (settings.slowConnectionRatio > 0 && throttled < 1) {
      slow.add(requestNumber);
      throttled++;
    }
    write();
  };

  const tls = settings.tls ? await certificate(t || { after() {} }) : null;
  const server = tls
    ? https.createServer({ key: tls.key, cert: tls.cert }, handle)
    : http.createServer(handle);
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    });
  t?.after?.(close);
  return {
    url: `${settings.tls ? "https" : "http"}://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    state,
    settings,
    cert: tls?.cert,
    close,
  };
}

module.exports = { DEFAULTS, startFaultServer };
