const test = require("node:test");
const assert = require("node:assert/strict");
const { HttpConnectionBudget } = require("./http-connection-budget");
const { request } = require("./http");
const { fixtureServer, waitFor } = require("../../../tests/helpers");
const { finished } = require("node:stream/promises");

async function read(response) {
  response.resume();
  await finished(response);
}

test("default origin budget honors the downloader's eight-connection setting", async () => {
  const budget = new HttpConnectionBudget();
  const origin = "https://default-budget.example";
  const leases = await Promise.all(
    Array.from({ length: 8 }, () => budget.acquire(origin)),
  );
  assert.equal(budget.origins.get(origin).limit, 8);
  assert.equal(budget.origins.get(origin).active, 8);
  for (const release of leases) release();
  assert.equal(budget.active, 0);
});

test("high-latency segmented transfers step up to sixteen after a healthy wave", async () => {
  const budget = new HttpConnectionBudget({ global: 64, initial: 8, maximum: 64 });
  const origin = "https://high-latency.example";
  const leases = await Promise.all(
    Array.from({ length: 8 }, () => budget.acquire(origin, undefined, 16)),
  );
  for (const release of leases) {
    release({
      complete: true,
      statusCode: 206,
      headers: { "content-length": "4194304" },
      requestLatencyMs: 80,
    });
  }
  assert.equal(budget.origins.get(origin).limit, 16);
  assert.equal(budget.active, 0);
});

test("HTTP feedback measures first-body-byte latency without consuming response data", async (t) => {
  const server = await fixtureServer(t, {
    extra(_request, response, url, state) {
      if (url.pathname !== "/slow-first-byte") return false;
      response.writeHead(206, {
        "Content-Length": state.data.length,
        "Content-Range": "bytes 0-" + (state.data.length - 1) + "/" + state.data.length,
      });
      setTimeout(() => response.end(state.data), 70);
      return true;
    },
  });
  const budget = new HttpConnectionBudget({ global: 64, initial: 1, maximum: 64 });
  const { response } = await request(server.url + "/slow-first-byte", {
    budget,
    connectionDemand: 16,
  });
  await read(response);
  const state = budget.origins.get(new URL(server.url).origin);
  assert.ok(state.requestLatencyMs >= 50);
  assert.equal(state.limit, 16);
  assert.deepEqual(server.state.requests.map(({ url }) => url), ["/slow-first-byte"]);
});

test("low-latency transfers retain gradual connection growth", async () => {
  const budget = new HttpConnectionBudget({ global: 64, initial: 8, maximum: 64 });
  const origin = "https://low-latency.example";
  const leases = await Promise.all(
    Array.from({ length: 8 }, () => budget.acquire(origin, undefined, 16)),
  );
  for (const release of leases) {
    release({
      complete: true,
      statusCode: 206,
      headers: { "content-length": "4194304" },
      requestLatencyMs: 20,
    });
  }
  assert.equal(budget.origins.get(origin).limit, 9);
});

test("rate limits suppress the latency-based connection jump", async () => {
  const budget = new HttpConnectionBudget({ global: 64, initial: 8, maximum: 64 });
  const origin = "https://rate-limited.example";
  const leases = await Promise.all(
    Array.from({ length: 8 }, () => budget.acquire(origin, undefined, 16)),
  );
  leases[0]({ statusCode: 429, retryAfterMs: 1 });
  for (const release of leases.slice(1)) {
    release({
      complete: true,
      statusCode: 206,
      headers: { "content-length": "4194304" },
      requestLatencyMs: 80,
    });
  }
  assert.ok(budget.origins.get(origin).limit < 16);
  assert.equal(budget.active, 0);
});

test("429s in a single wave leave the two admitted transfer lanes usable", async (t) => {
  let now = 100_000;
  t.mock.method(Date, "now", () => now);
  const budget = new HttpConnectionBudget({ global: 8, initial: 8, maximum: 8 });
  const origin = "https://two-lane.example";
  const wave = await Promise.all(Array.from({ length: 8 }, () => budget.acquire(origin)));
  for (const release of wave.slice(2)) release({statusCode:429,retryAfterMs:1000});
  const state = budget.origins.get(origin);
  assert.equal(state.limit, 2);
  assert.equal(state.retryAt, now + 1000);
  for (const release of wave.slice(0, 2)) release();
  now += 1001;
  const resumed = await Promise.all([budget.acquire(origin), budget.acquire(origin)]);
  resumed.forEach(release => release());
  assert.equal(budget.active, 0);
});

test("downloads requesting fewer than sixteen connections never jump to sixteen", async () => {
  const budget = new HttpConnectionBudget({ global: 64, initial: 8, maximum: 64 });
  const origin = "https://small-transfer.example";
  const leases = await Promise.all(
    Array.from({ length: 8 }, () => budget.acquire(origin, undefined, 8)),
  );
  for (const release of leases) {
    release({
      complete: true,
      statusCode: 206,
      headers: { "content-length": "4194304" },
      requestLatencyMs: 80,
    });
  }
  assert.equal(budget.origins.get(origin).limit, 9);
});
test("socket budget caps simultaneous responses for one origin", async (t) => {
  const server = await fixtureServer(t, {
    size: 256 * 1024,
    extra(_request, response, _url, state) {
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      response.once("finish", () => {
        state.active--;
      });
      response.writeHead(200, { "Content-Length": state.data.length });
      setTimeout(() => response.end(state.data), 15);
      return true;
    },
  });
  const budget = new HttpConnectionBudget({
    global: 4,
    initial: 2,
    maximum: 2,
  });
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      const { response } = await request(`${server.url}/file.bin`, { budget });
      await read(response);
    }),
  );
  assert.equal(server.state.maxActive, 2);
});

test("the HTTP agent can honor a configured 64-connection transfer", async (t) => {
  const server = await fixtureServer(t, {
    size: 256 * 1024,
    extra(_request, response, _url, state) {
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      response.once("finish", () => {
        state.active--;
      });
      response.writeHead(200, { "Content-Length": state.data.length });
      setTimeout(() => response.end(state.data), 40);
      return true;
    },
  });
  const budget = new HttpConnectionBudget({
    global: 64,
    initial: 64,
    maximum: 64,
  });
  await Promise.all(
    Array.from({ length: 64 }, async () => {
      const { response } = await request(`${server.url}/file.bin`, { budget });
      await read(response);
    }),
  );
  assert.equal(server.state.maxActive, 64);
});

test("origin backoff permits another origin and can be cancelled while queued", async () => {
  const budget = new HttpConnectionBudget({
    global: 3,
    initial: 2,
    maximum: 3,
  });
  const origin = "http://example.test";
  const release = await budget.acquire(origin);
  release({ statusCode: 429, retryAfterMs: 30 });
  const startedAt = Date.now();
  const pending = budget.acquire(origin);
  const another = await budget.acquire("http://another.test");
  another();
  const controller = new AbortController();
  const aborted = budget.acquire(origin, controller.signal);
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  const recovered = await pending;
  assert.ok(Date.now() - startedAt >= 25);
  assert.equal(budget.origins.get(origin).limit, 1);
  recovered({
    complete: true,
    statusCode: 206,
    headers: { "content-length": "1048576" },
  });
  assert.equal(budget.origins.get(origin).limit, 2);
});

test("adaptive budget reduces concurrency after sustained measured throughput collapse", async () => {
  const budget = new HttpConnectionBudget({global: 8,initial: 4,maximum: 4});
  const origin = "https://slow-origin.example";
  const feedback = async (elapsedMs) => {
    const releases = await Promise.all(Array.from({length:3},() => budget.acquire(origin)));
    // Three requests were in flight: this is a rough aggregate-throughput sample.
    releases[0]({statusCode:206,complete:true,headers:{"content-length":"2097152"},elapsedMs});
    releases[1](); releases[2]();
  };
  await feedback(100);
  // Five observations warm up the baseline; six subsequent slow samples
  // are required before a reduction. A single slowdown must never tune it.
  for(let i=0;i<10;i++)await feedback(4500);
  const state=budget.origins.get(origin);
  assert.equal(state.limit,3);
  assert.equal(state.active,0);
  assert.equal(budget.active,0);
});

test("adaptive budget does not learn from incomplete, tiny or errored responses", async () => {
  const budget = new HttpConnectionBudget({global:8,initial:4,maximum:4});
  const origin="https://untrusted.example";
  const bad=[
    {statusCode:206,complete:false,headers:{"content-length":"99999999"},elapsedMs:5000},
    {statusCode:206,complete:true,headers:{"content-length":"1024"},elapsedMs:5000},
    {statusCode:500,complete:true,headers:{"content-length":"2097152"},elapsedMs:5000},
    {statusCode:206,complete:true,headers:{"content-length":"invalid"},elapsedMs:5000},
    {statusCode:206,complete:true,headers:{"content-length":"2097152"},elapsedMs:0},
  ];
  for(const response of bad){
    const releases=await Promise.all(Array.from({length:3},()=>budget.acquire(origin)));
    releases[0](response);releases[1]();releases[2]();
  }
  assert.equal(budget.origins.get(origin).limit,4);
  assert.equal(budget.origins.get(origin).observedSamples,0);
});

test("adaptive feedback remains isolated per origin", async () => {
  const budget=new HttpConnectionBudget({global:8,initial:3,maximum:3});
  const fast=await budget.acquire("https://fast.example");
  const slow=await budget.acquire("https://slow.example");
  slow({statusCode:429,retryAfterMs:1});
  fast({statusCode:206,complete:true,headers:{"content-length":"2097152"},elapsedMs:60});
  assert.equal(budget.origins.get("https://fast.example").limit,3);
  assert.equal(budget.origins.get("https://slow.example").limit,1);
});

test("duplicate lease release cannot corrupt global or per-origin capacity", async () => {
  const budget = new HttpConnectionBudget({ global: 1, initial: 1, maximum: 1 });
  const origin = "https://duplicate-release.example";
  const first = await budget.acquire(origin);
  const secondPending = budget.acquire(origin);
  first({ statusCode: 200 });
  const second = await secondPending;
  assert.equal(budget.active, 1);
  assert.equal(budget.origins.get(origin).active, 1);
  first({ statusCode: 429, retryAfterMs: 1000 });
  assert.equal(budget.active, 1);
  assert.equal(budget.origins.get(origin).active, 1);
  assert.equal(budget.origins.get(origin).limit, 1);
  second();
  second();
  assert.equal(budget.active, 0);
  assert.equal(budget.origins.get(origin).active, 0);
});

test("successful completion without headers cannot throw or strand a lease", async () => {
  const budget = new HttpConnectionBudget({ global: 1, initial: 1, maximum: 3 });
  const origin = "https://headerless.example";
  const release = await budget.acquire(origin);
  assert.doesNotThrow(() => release({ statusCode: 200, complete: true }));
  assert.equal(budget.active, 0);
  assert.equal(budget.origins.get(origin).active, 0);
  assert.equal(budget.origins.get(origin).limit, 1);
  const next = await budget.acquire(origin);
  next();
  assert.equal(budget.active, 0);
});


test("idle origin states are reclaimed after a burst of distinct hosts", async () => {
  const budget = new HttpConnectionBudget({global: 320, initial: 1, maximum: 1});
  const leases = await Promise.all(
    Array.from({length: 300}, (_, index) =>
      budget.acquire(`https://origin-${index}.example`)),
  );
  assert.equal(budget.origins.size, 300);
  for (const release of leases) release();
  assert.equal(budget.active, 0);
  assert.equal(budget.origins.size, 256);
});

test("pruning never drops active leases, waiters or rate-limited origins", async () => {
  const budget = new HttpConnectionBudget({global: 320, initial: 1, maximum: 1});
  const leases = await Promise.all(
    Array.from({length: 260}, (_, index) =>
      budget.acquire(`https://origin-${index}.example`)),
  );
  const limited = "https://origin-0.example";
  leases[0]({statusCode:429,retryAfterMs:60_000});
  for (let i=1;i<leases.length;i++) leases[i]();
  assert.ok(budget.origins.has(limited));
  assert.equal(budget.origins.size, 256);
  assert.equal(budget.active, 0);
});

test("a DNS failure releases its lease so the same budget can serve the next request", async (t) => {
  const budget = new HttpConnectionBudget({ global: 2, initial: 2, maximum: 2 });
  const dnsError = Object.assign(new Error("fixture DNS failure"), {
    code: "ENOTFOUND",
  });

  await assert.rejects(
    request("http://missing.fixture.invalid/file.bin", {
      budget,
      requestOptions: {
        lookup(_hostname, options, callback) {
          if (typeof options === "function") callback = options;
          queueMicrotask(() => callback(dnsError));
        },
      },
    }),
    { code: "ENOTFOUND" },
  );
  assert.equal(budget.active, 0);
  assert.equal(budget.origins.get("http://missing.fixture.invalid").active, 0);

  const server = await fixtureServer(t, { size: 32 });
  const { response } = await request(`${server.url}/file.bin`, { budget });
  await read(response);
  assert.equal(budget.active, 0);
  assert.deepEqual(server.state.requests.map(({ url }) => url), ["/file.bin"]);
});

test("aborting a request while the server is silent releases its active lease", async (t) => {
  let responseTimer;
  const server = await fixtureServer(t, {
    extra(_request, response, url, state) {
      if (url.pathname !== "/silent") return false;
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      response.once("close", () => {
        state.active--;
        clearTimeout(responseTimer);
      });
      responseTimer = setTimeout(() => response.end("late"), 30_000);
      return true;
    },
  });
  const budget = new HttpConnectionBudget({ global: 1, initial: 1, maximum: 1 });
  const controller = new AbortController();
  const pending = request(`${server.url}/silent`, {
    budget,
    signal: controller.signal,
    timeout: 5_000,
  });

  await waitFor(() => server.state.active === 1);
  assert.equal(budget.active, 1);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(budget.active, 0);
  assert.equal(budget.origins.get(new URL(server.url).origin).active, 0);
});


// A second throttling response under parallel load is evidence that the
// previous recovery was premature. Do not learn from in-flight successes.
test("repeated throttling holds the reduced limit until cooldown expires", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const budget = new HttpConnectionBudget({global:16, initial:8, maximum:16});
  const origin = "https://repeat-limit.example";
  const healthy = {statusCode:206,complete:true,headers:{"content-length":"2097152"},requestLatencyMs:20,elapsedMs:100};
  const first = await budget.acquire(origin, undefined, 16);
  first({statusCode:429,retryAfterMs:1});
  now += 2;
  const wave = await Promise.all(Array.from({length:4},()=>budget.acquire(origin,undefined,16)));
  wave[0]({statusCode:503,retryAfterMs:20});
  wave.slice(1).forEach(release=>release(healthy));
  const state=budget.origins.get(origin);
  assert.equal(state.limit,2);
  assert.ok(state.congestionCooldownUntil > now);
  const other=await budget.acquire("https://unrelated.example");
  other(healthy);
  assert.equal(budget.origins.get("https://unrelated.example").limit,8);
  now += 21;
  for(let i=0;i<8;i++){
    const leases=await Promise.all([budget.acquire(origin),budget.acquire(origin)]);
    leases.forEach(release=>release(healthy));
    assert.equal(state.limit,2);
  }
  now=state.congestionCooldownUntil+1;
  const recovered=await Promise.all([budget.acquire(origin),budget.acquire(origin)]);
  recovered.forEach(release=>release(healthy));
  assert.equal(state.limit,3);
  assert.equal(budget.active,0);
});

test("global contention rotates between eligible origins while preserving per-origin FIFO", async () => {
  const budget = new HttpConnectionBudget({ global: 1, initial: 1, maximum: 1 });
  const order = [];
  const a = "https://busy.example";
  const b = "https://interactive.example";
  const first = await budget.acquire(a);
  const requests = [
    ...[1,2,3].map(i => budget.acquire(a).then(release => { order.push("a"+i); release(); })),
    ...[1,2].map(i => budget.acquire(b).then(release => { order.push("b"+i); release(); })),
  ];
  first();
  await Promise.all(requests);
  assert.deepEqual(order, ["a1","b1","a2","b2","a3"]);
  assert.equal(budget.active, 0);
  assert.equal(budget.waiting.size, 0);
});

test("queued cancellation removes the correct origin entry and keeps the remaining FIFO", async () => {
  const budget = new HttpConnectionBudget({global:1,initial:1,maximum:1});
  const origin = "https://cancel.example";
  const first = await budget.acquire(origin);
  const controller = new AbortController();
  const cancelled = budget.acquire(origin, controller.signal);
  const next = budget.acquire(origin);
  controller.abort();
  await assert.rejects(cancelled, {name:"AbortError"});
  assert.equal(budget.origins.get(origin).waiting,1);
  first();
  const release = await next;
  assert.equal(budget.origins.get(origin).waiting,0);
  release();
  assert.equal(budget.active,0);
  assert.equal(budget.waiting.size,0);
});

test("backoff timer waits for available global capacity and wakes after a release", async () => {
  const budget = new HttpConnectionBudget({global:1,initial:1,maximum:1});
  const a = "https://backoff.example", b = "https://busy.example";
  const first = await budget.acquire(a);
  first({statusCode:429,retryAfterMs:30});
  const other = await budget.acquire(b);
  const waiting = budget.acquire(a);
  assert.equal(budget.timer,undefined);
  other();
  const release = await waiting;
  release();
  assert.equal(budget.active,0);
  assert.equal(budget.waiting.size,0);
});
