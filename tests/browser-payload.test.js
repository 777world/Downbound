const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const {
  BrowserPayloads,
  MAX_BYTES,
  MAX_CHUNK,
} = require("../src/main/browser-integration/BrowserPayloads");
const { DownloadManager } = require("../src/main/engine/DownloadManager");
const {
  providerFor,
  classifyOutput,
} = require("../src/extension/site-downloads");
const { temporary, waitFor } = require("./helpers");

test("browser payload transfers ordered bytes and enforces session ownership", async (t) => {
  const folder = await temporary(t);
  const work = path.join(folder, "work");
  const manager = new DownloadManager({
    tempPath: work,
    settings: { defaultDownloadPath: folder },
  });
  const payloads = new BrowserPayloads(work, manager);
  t.after(async () => {
    await payloads.close();
    await manager.shutdown();
  });
  const begin = {
    action: "begin",
    filename: "artifact.txt",
    page: "https://claude.ai/chat/test",
    length: 5,
  };
  await assert.rejects(
    payloads.receive({ ...begin, length: MAX_BYTES + 1 }, "one"),
    /metadata/,
  );
  const { uploadId } = await payloads.receive(begin, "one");
  const chunk = {
    action: "chunk",
    uploadId,
    offset: 0,
    data: Buffer.from("hello").toString("base64"),
  };
  await assert.rejects(payloads.receive(chunk, "two"), /unavailable/);
  assert.equal((await payloads.receive(chunk, "one")).offset, 5);
  const { id, sha256 } = await payloads.receive({ action: "finish", uploadId }, "one");
  assert.equal(sha256, createHash("sha256").update("hello").digest("hex"));
  await waitFor(() => manager.requireItem(id).status === "completed");
  assert.equal(
    await fs.readFile(path.join(folder, "artifact.txt"), "utf8"),
    "hello",
  );
  assert.equal(manager.getAll()[0].browserPayloadPath, undefined);
  assert.deepEqual(await fs.readdir(work), []);
});


test("browser payloads accept unknown-length streams and verify their SHA-256", async (t) => {
  const folder = await temporary(t);
  const work = path.join(folder, "work");
  const manager = new DownloadManager({
    tempPath: work,
    settings: { defaultDownloadPath: folder },
  });
  const payloads = new BrowserPayloads(work, manager);
  t.after(async () => {
    await payloads.close();
    await manager.shutdown();
  });

  const body = Buffer.alloc(600000);
  for (let index = 0; index < body.length; index++) body[index] = index % 239;
  const { uploadId } = await payloads.receive({
    action: "begin",
    filename: "generated-video",
    page: "https://chatgpt.com/c/test",
    length: null,
    mimeType: "video/mp4",
  }, "browser");
  let offset = 0;
  for (const size of [MAX_CHUNK, MAX_CHUNK, body.length - 2 * MAX_CHUNK]) {
    const chunk = body.subarray(offset, offset + size);
    await payloads.receive({
      action: "chunk",
      uploadId,
      offset,
      data: chunk.toString("base64"),
    }, "browser");
    offset += chunk.length;
  }
  const result = await payloads.receive({ action: "finish", uploadId }, "browser");
  await waitFor(() => manager.requireItem(result.id).status === "completed");
  const output = await fs.readFile(path.join(folder, "generated-video.mp4"));
  assert.deepEqual(output, body);
  assert.equal(
    createHash("sha256").update(output).digest("hex"),
    result.sha256,
  );
  assert.ok(MAX_BYTES > 64 * 1024 * 1024);
  assert.deepEqual(await fs.readdir(work), []);
});

test("provider output classifiers recognize common AI platforms and reject lookalike hosts", () => {
  assert.equal(providerFor("https://perplexity.ai/search/test"), "Perplexity");
  assert.equal(providerFor("https://app.suno.ai/song/test"), "Suno");
  assert.equal(providerFor("https://aistudio.google.com/prompts/new_chat"), "Google AI Studio");
  assert.equal(providerFor("https://app.higgsfield.ai/create"), "Higgsfield");
  assert.equal(providerFor("https://claude.ai.example.com/"), null);
  assert.equal(providerFor("https://notchatgpt.com/"), null);
  assert.equal(
    classifyOutput(
      "https://suno.com/song/test",
      "https://cdn1.suno.ai/fixture.mp3",
      "audio/mpeg",
    ).title,
    "Suno audio",
  );
  assert.equal(
    classifyOutput(
      "https://chatgpt.com/c/test",
      "https://files.oaiusercontent.com/image",
      "image/png",
    ).title,
    "ChatGPT image",
  );
  assert.equal(
    classifyOutput(
      "https://chatgpt.com/c/test",
      "https://files.oaiusercontent.com/video.mp4",
      "video/mp4",
    ).title,
    "ChatGPT video",
  );
  assert.equal(
    classifyOutput(
      "https://www.perplexity.ai/",
      "https://example.com/file",
      "",
      "attachment",
    ).title,
    "Perplexity file",
  );
  assert.deepEqual(
    classifyOutput(
      "https://downloads.example/",
      "https://cdn.downloads.example/app.apk",
      "application/vnd.android.package-archive",
      'attachment; filename="app.apk"',
    ),
    { kind: "file", title: "cdn.downloads.example file" },
  );
});
