"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Readable } = require("node:stream");
const { MAX_TORRENT_BYTES, readRemoteTorrent } = require("./remote-torrent");

async function fixture(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/source.torrent`;
}

test("remote torrent metadata is streamed and returned byte-for-byte", async (t) => {
  const bytes = Buffer.from("d4:infod4:name4:testee");
  const url = await fixture(t, (_request, response) => {
    response.writeHead(200, { "content-type": "application/x-bittorrent" });
    response.end(bytes);
  });
  assert.deepEqual(await readRemoteTorrent(url), bytes);
});

test("remote torrent metadata rejects an oversized declared response", async (t) => {
  const url = await fixture(t, (_request, response) => {
    response.writeHead(200, { "content-length": MAX_TORRENT_BYTES + 1 });
    response.end();
  });
  await assert.rejects(readRemoteTorrent(url), /16 MB limit/);
});

test("remote torrent metadata rejects an oversized streamed response", async (t) => {
  const url = await fixture(t, (_request, response) => {
    response.writeHead(200, { "transfer-encoding": "chunked" });
    response.end(Buffer.alloc(MAX_TORRENT_BYTES + 1));
  });
  await assert.rejects(readRemoteTorrent(url), /16 MB limit/);
});

test("remote torrent metadata enforces its request deadline", async (t) => {
  const url = await fixture(t, () => {});
  await assert.rejects(
    readRemoteTorrent(url, { timeoutMs: 30 }),
    /request timed out/,
  );
});

test("remote torrent metadata validates and follows a relative redirect", async (t) => {
  const bytes = Buffer.from("d4:infod4:name4:testee");
  const requests = [];
  const url = await fixture(t, (request, response) => {
    requests.push(request.url);
    if (request.url === "/source.torrent") {
      response.writeHead(302, { location: "/final.torrent" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "application/x-bittorrent" });
    response.end(bytes);
  });
  assert.deepEqual(await readRemoteTorrent(url), bytes);
  assert.deepEqual(requests, ["/source.torrent", "/final.torrent"]);
});

test("remote torrent metadata refuses an HTTPS-to-HTTP redirect", async () => {
  let requests = 0;
  await assert.rejects(
    readRemoteTorrent("https://example.com/source.torrent", {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      requestImpl: async () => {
        requests++;
        return fakeResponse(302, { location: "http://127.0.0.1:1234/final.torrent" });
      },
    }),
    /redirected from HTTPS to HTTP/,
  );
  assert.equal(requests, 1);
});

test("remote torrent metadata rejects embedded credentials in redirect URLs", async () => {
  let requests = 0;
  await assert.rejects(
    readRemoteTorrent("https://example.com/source.torrent", {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      requestImpl: async () => {
        requests++;
        return fakeResponse(302, {
          location: "https://user:secret@example.com/final.torrent",
        });
      },
    }),
    /embedded credentials/,
  );
  assert.equal(requests, 1);
});

test("remote torrent metadata caps the number of redirect hops", async () => {
  let requests = 0;
  await assert.rejects(
    readRemoteTorrent("https://example.com/source.torrent", {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      requestImpl: async () => {
        requests++;
        return fakeResponse(302, { location: "/next.torrent" });
      },
    }),
    /redirected too many times/,
  );
  assert.equal(requests, 11);
});

function fakeResponse(statusCode, headers = {}, bytes = Buffer.alloc(0)) {
  const response = Readable.from(bytes.length ? [bytes] : []);
  response.statusCode = statusCode;
  response.headers = headers;
  return { response, cleanup() {} };
}

test("a public torrent host cannot redirect into a private network", async () => {
  let requests = 0;
  await assert.rejects(
    readRemoteTorrent("https://public.example/source.torrent", {
      lookup: async (hostname) =>
        hostname === "public.example"
          ? [{ address: "93.184.216.34", family: 4 }]
          : [{ address: "127.0.0.1", family: 4 }],
      requestImpl: async () => {
        requests++;
        return fakeResponse(302, { location: "https://127.0.0.1/private.torrent" });
      },
    }),
    /redirected to a private network address/,
  );
  assert.equal(requests, 1);
});

test("a torrent host with mixed public and private DNS answers is rejected before connecting", async () => {
  let requests = 0;
  await assert.rejects(
    readRemoteTorrent("https://mixed.example/source.torrent", {
      lookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ],
      requestImpl: async () => {
        requests++;
        return fakeResponse(200, {}, Buffer.from("unexpected"));
      },
    }),
    /mixed public and private\/reserved addresses/,
  );
  assert.equal(requests, 0);
});

test("a directly selected LAN torrent may redirect within the private network", async () => {
  const bytes = Buffer.from("local torrent data");
  let requests = 0;
  const result = await readRemoteTorrent("http://127.0.0.1/source.torrent", {
    requestImpl: async (url) => {
      requests++;
      if (url.endsWith("/source.torrent"))
        return fakeResponse(302, { location: "http://192.168.1.8/final.torrent" });
      return fakeResponse(200, {}, bytes);
    },
  });
  assert.deepEqual(result, bytes);
  assert.equal(requests, 2);
});

test("torrent host DNS answers are pinned to the connection", async (t) => {
  let receivedHost;
  const url = await fixture(t, (request, response) => {
    receivedHost = request.headers.host;
    response.writeHead(200, { "content-type": "application/x-bittorrent" });
    response.end("pinned");
  });
  const parsed = new URL(url);
  const aliasUrl = "http://downbound.test:" + parsed.port + "/source.torrent";
  const bytes = await readRemoteTorrent(aliasUrl, {
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  assert.deepEqual(bytes, Buffer.from("pinned"));
  assert.equal(receivedHost, "downbound.test:" + parsed.port);
});

test("torrent DNS lookup is bounded by the request deadline", async () => {
  let requested = false;
  await assert.rejects(
    readRemoteTorrent("https://slow.example/source.torrent", {
      timeoutMs: 20,
      lookup: () => new Promise(() => {}),
      requestImpl: async () => {
        requested = true;
        return fakeResponse(200, {}, Buffer.from("unexpected"));
      },
    }),
    /request timed out/,
  );
  assert.equal(requested, false);
});

test("a public torrent redirect rejects reserved IPv4 and IPv6 destinations", async () => {
  const blocked = [
    ["0.0.0.0", 4],
    ["10.0.0.1", 4],
    ["100.64.0.1", 4],
    ["127.0.0.1", 4],
    ["::ffff:127.0.0.1", 6],
    ["169.254.169.254", 4],
    ["172.16.0.1", 4],
    ["192.0.0.1", 4],
    ["192.0.2.1", 4],
    ["192.88.99.1", 4],
    ["192.168.1.1", 4],
    ["198.18.0.1", 4],
    ["198.51.100.1", 4],
    ["203.0.113.1", 4],
    ["224.0.0.1", 4],
    ["240.0.0.1", 4],
    ["::", 6],
    ["::1", 6],
    ["fc00::1", 6],
    ["fe80::1", 6],
    ["ff02::1", 6],
    ["2001:db8::1", 6],
    ["2001:2::1", 6],
    ["2001:10::1", 6],
    ["2001:20::1", 6],
    ["2002::1", 6],
    ["3fff::1", 6],
  ];
  for (const [address, family] of blocked) {
    let requests = 0;
    await assert.rejects(
      readRemoteTorrent("https://public.example/source.torrent", {
        lookup: async (hostname) =>
          hostname === "public.example"
            ? [{ address: "93.184.216.34", family: 4 }]
            : [{ address, family }],
        requestImpl: async () => {
          requests++;
          return fakeResponse(302, { location: "https://target.example/file.torrent" });
        },
      }),
      /redirected to a private network address/,
      address,
    );
    assert.equal(requests, 1, address);
  }
});

test("a public CDN destination is allowed and remains pinned", async () => {
  const bytes = Buffer.from("public CDN torrent");
  const requests = [];
  const result = await readRemoteTorrent("https://public.example/source.torrent", {
    lookup: async (hostname) => {
      requests.push("dns:" + hostname);
      return [{ address: hostname === "cdn.example" ? "8.8.8.8" : "93.184.216.34", family: 4 }];
    },
    requestImpl: async (url, options) => {
      requests.push(url + " via " + options.addresses[0].address);
      if (url.endsWith("/source.torrent"))
        return fakeResponse(302, { location: "https://cdn.example/file.torrent" });
      return fakeResponse(200, {}, bytes);
    },
  });
  assert.deepEqual(result, bytes);
  assert.ok(requests.includes("https://cdn.example/file.torrent via 8.8.8.8"));
});

test("IPv4-mapped public IPv6 redirects are classified by their IPv4 destination", async () => {
  const bytes = Buffer.from("mapped public address");
  const result = await readRemoteTorrent("https://public.example/source.torrent", {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    requestImpl: async (url) => {
      if (url.endsWith("/source.torrent"))
        return fakeResponse(302, { location: "https://[::ffff:8.8.8.8]/file.torrent" });
      return fakeResponse(200, {}, bytes);
    },
  });
  assert.deepEqual(result, bytes);
});

test("remote torrent request aborts promptly when its caller cancels", async (t) => {
  let requestArrivedResolve;
  let responseClosedResolve;
  const requestArrived = new Promise((resolve) => (requestArrivedResolve = resolve));
  const responseClosed = new Promise((resolve) => (responseClosedResolve = resolve));
  const url = await fixture(t, (_request, response) => {
    requestArrivedResolve();
    response.once("close", responseClosedResolve);
  });
  const controller = new AbortController();
  const pending = readRemoteTorrent(url, { signal: controller.signal });
  await requestArrived;
  controller.abort(new Error("Torrent request cancelled by test."));
  await assert.rejects(pending, /Torrent request cancelled by test/);
  await responseClosed;
});
