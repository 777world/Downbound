"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_BYTES,
  CHUNK_BYTES,
  parseLength,
  streamResponse,
  fetchAndStream,
} = require("../src/extension/browser-transfer");

test("browser transfer streams unknown-length response bodies in bounded chunks", async () => {
  const bytes = new Uint8Array(600000);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
  const response = new Response(bytes, {
    headers: { "Content-Type": "video/mp4" },
  });
  const messages = [];
  const result = await streamResponse(response, {
    page: "https://chatgpt.com/c/test",
    filename: "generated.mp4",
    send: async (message) => {
      messages.push(message);
      return message.action === "begin" ? { uploadId: "upload-1" } : { success: true };
    },
  });

  assert.equal(result.length, bytes.length);
  assert.equal(result.mimeType, "video/mp4");
  assert.equal(messages[0].action, "begin");
  assert.equal(messages[0].length, null);
  assert.equal(messages[0].mimeType, "video/mp4");
  const chunks = messages.filter((message) => message.action === "chunk");
  assert.deepEqual(chunks.map((message) => message.offset), [0, CHUNK_BYTES, CHUNK_BYTES * 2]);
  assert.ok(chunks.every((message) => Buffer.from(message.data, "base64").length <= CHUNK_BYTES));
  assert.deepEqual(
    Buffer.concat(chunks.map((message) => Buffer.from(message.data, "base64"))),
    Buffer.from(bytes),
  );
  assert.equal(messages.at(-1).action, "finish");
});

test("browser transfer aborts an incomplete declared-length response", async () => {
  const response = new Response(new Uint8Array([1, 2]), {
    headers: { "Content-Length": "3" },
  });
  const actions = [];
  await assert.rejects(
    streamResponse(response, {
      page: "https://claude.ai/chat/test",
      filename: "file.bin",
      send: async (message) => {
        actions.push(message.action);
        return message.action === "begin" ? { uploadId: "upload-2" } : { success: true };
      },
    }),
    /ended early/,
  );
  assert.deepEqual(actions, ["begin", "chunk", "abort"]);
});


test("browser-native retry uses the selected cookie policy and streams the redirected response", async () => {
  const bytes = new Uint8Array([7, 8, 9, 10]);
  const response = new Response(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": "4",
      "Content-Disposition": "attachment; filename*=UTF-8''browser%20retry.bin",
    },
  });
  let requestOptions;
  const messages = [];
  const result = await fetchAndStream("https://cdn.example/file", {
    page: "https://example.com/download",
    includeSiteCookies: false,
    fetchImpl: async (_url, options) => {
      requestOptions = options;
      return response;
    },
    send: async (message) => {
      messages.push(message);
      return message.action === "begin" ? { uploadId: "browser-retry" } : { success: true };
    },
  });
  assert.equal(requestOptions.credentials, "omit");
  assert.equal(requestOptions.referrer, "https://example.com/download");
  assert.equal(result.length, bytes.length);
  assert.equal(messages[0].filename, "browser retry.bin");
  assert.equal(messages[0].length, null, "decoded browser streams must not trust wire Content-Length");
  assert.deepEqual(
    Buffer.from(messages.find((message) => message.action === "chunk").data, "base64"),
    Buffer.from(bytes),
  );
});

test("browser-native retry refuses verification HTML instead of queuing it as a file", async () => {
  const response = new Response("<html>Verify you are human</html>", {
    headers: { "Content-Type": "text/html" },
  });
  await assert.rejects(
    fetchAndStream("https://cdn.example/file.zip", {
      page: "https://example.com/download",
      filename: "file.zip",
      send: async () => ({ uploadId: "never-used" }),
      fetchImpl: async () => response,
    }),
    (error) => {
      assert.match(error.message, /verification or sign-in page/);
      assert.equal(error.code, "VERIFICATION_PAGE");
      return true;
    },
  );
});

test("browser transfer size parsing rejects invalid or oversized lengths", () => {
  assert.equal(parseLength(null), null);
  assert.equal(parseLength("0"), 0);
  assert.equal(parseLength(String(MAX_BYTES)), MAX_BYTES);
  assert.throws(() => parseLength("-1"), /8 GiB/);
  assert.throws(() => parseLength(String(MAX_BYTES + 1)), /8 GiB/);
  assert.throws(() => parseLength("unknown"), /8 GiB/);
});
