const test = require("node:test");
const assert = require("node:assert/strict");
const { pipeline } = require("node:stream/promises");
const { PassThrough } = require("node:stream");
const { createMegaFetch } = require("../src/main/engine/mega-stream");

function rangeFromUrl(input) {
  const match = /\/(\d+)-(\d+)$/.exec(new URL(input).pathname);
  assert.ok(match, "the MEGA signed download URL must end in a byte range");
  return { start: Number(match[1]), end: Number(match[2]) };
}

function responseBody(bytes, start, end, { chunkSize = 5, delayMs = 0, resetAfter = null } = {}) {
  let offset = start;
  let sent = 0;
  let reset = resetAfter;
  return new ReadableStream({
    async pull(controller) {
      if (delayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (reset !== null && sent >= reset) {
        reset = null;
        controller.error(new Error("simulated socket reset"));
        return;
      }
      if (offset > end) {
        controller.close();
        return;
      }
      const remainingBeforeReset =
        reset === null ? Infinity : reset - sent;
      const length = Math.min(
        chunkSize,
        end - offset + 1,
        remainingBeforeReset,
      );
      if (length <= 0) {
        controller.error(new Error("invalid simulated chunk length"));
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + length));
      offset += length;
      sent += length;
    },
  });
}

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("MEGA stream uses an idle timeout rather than a whole-file deadline", async () => {
  const payload = Buffer.from(Array.from({ length: 32 }, (_, index) => index));
  const fetch = createMegaFetch({
    fetchImpl: async (input) => {
      const { start, end } = rangeFromUrl(input);
      return new Response(
        responseBody(payload, start, end, {
          chunkSize: 1,
          delayMs: 5,
        }),
        { status: 200 },
      );
    },
    signal: new AbortController().signal,
    timeout: 20,
    retryDelayMs: 1,
  });

  const response = await fetch(
    "https://cdn.mega.test/data/0-" + (payload.length - 1),
  );
  assert.deepEqual(await collect(response.body), payload);
});

test("MEGA stream retries an interrupted range without duplicating AES blocks", async () => {
  const payload = Buffer.from(
    Array.from({ length: 48 }, (_, index) => (index * 7) % 251),
  );
  const starts = [];
  let requests = 0;
  const fetch = createMegaFetch({
    fetchImpl: async (input) => {
      const { start, end } = rangeFromUrl(input);
      starts.push(start);
      requests += 1;
      return new Response(
        responseBody(payload, start, end, {
          chunkSize: 19,
          resetAfter: requests === 1 ? 19 : null,
        }),
        { status: 200 },
      );
    },
    signal: new AbortController().signal,
    timeout: 100,
    retryDelayMs: 1,
  });

  const response = await fetch(
    "https://cdn.mega.test/data/0-" + (payload.length - 1),
  );
  assert.deepEqual(await collect(response.body), payload);
  assert.deepEqual(starts, [0, 16]);
});

test("MEGA retry exhaustion reaches the consumer as a stream error", async () => {
  let requests = 0;
  const fetch = createMegaFetch({
    fetchImpl: async () => {
      requests += 1;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("simulated socket reset"));
          },
        }),
        { status: 200 },
      );
    },
    signal: new AbortController().signal,
    timeout: 100,
    maxRetries: 2,
    retryDelayMs: 1,
  });

  const response = await fetch("https://cdn.mega.test/data/0-31");
  const destination = new PassThrough();
  await assert.rejects(
    pipeline(response.body, destination),
    /MEGA data stream failed after 2 automatic retries/,
  );
  assert.equal(requests, 3);
});

test("MEGA source errors are forwarded to megajs pipe destinations", async () => {
  const fetch = createMegaFetch({
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("simulated socket reset"));
          },
        }),
        { status: 200 },
      ),
    signal: new AbortController().signal,
    timeout: 100,
    maxRetries: 0,
    retryDelayMs: 1,
  });

  const response = await fetch("https://cdn.mega.test/data/0-31");
  const destination = new PassThrough();
  const failure = new Promise((resolve) =>
    destination.once("error", resolve),
  );
  response.body.pipe(destination);
  const error = await failure;
  assert.match(error.message, /MEGA data stream failed after 0 automatic retries/);
});

test("MEGA bandwidth-limit responses pass through for megajs error handling", async () => {
  const fetch = createMegaFetch({
    fetchImpl: async () =>
      new Response("limited", {
        status: 509,
        headers: { "x-mega-time-left": "41" },
      }),
    signal: new AbortController().signal,
    timeout: 100,
    retryDelayMs: 1,
  });

  const response = await fetch("https://cdn.mega.test/data/0-31");
  assert.equal(response.status, 509);
  assert.equal(response.headers.get("x-mega-time-left"), "41");
});

test("MEGA fetch rejects insecure transport URLs", async () => {
  const fetch = createMegaFetch({
    fetchImpl: async () => {
      throw new Error("fetch should not be called");
    },
    signal: new AbortController().signal,
    timeout: 100,
  });

  await assert.rejects(
    fetch("http://cdn.mega.test/data/0-31"),
    /insecure transfer URL/,
  );
});
