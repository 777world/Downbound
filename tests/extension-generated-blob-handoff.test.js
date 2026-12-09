"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const browserTransfer = require("../src/extension/browser-transfer");

const script = fs.readFileSync(
  path.resolve(__dirname, "../src/extension/content.js"), "utf8",
);
const preferencesScript = fs.readFileSync(
  path.resolve(__dirname, "../src/extension/download-preferences.js"), "utf8",
);

async function handoff({ body = Buffer.from("exact AI download bytes"), header = null, oversized = false, desktopAvailable = true, preferences = {} } = {}) {
  const messages = [];
  let nativeClicks = 0;
  let handler;
  let resolveFinished;
  const notices = [];
  const fallbackAnchor = {
    href: "", download: "",
    click() { nativeClicks++; resolveFinished(); },
    remove() {},
  };
  const finished = new Promise((resolve) => { resolveFinished = resolve; });
  const document = {
    title: "ChatGPT file",
    documentElement: { append(node) { notices.push(node); } },
    querySelectorAll: () => [],
    addEventListener(name, listener) {
      if (name === "click") handler = listener;
    },
    createElement(tag) {
      if (tag === "a") return fallbackAnchor;
      if (tag === "div") {
        const nodes = new Map();
        const shadow = {
          innerHTML: "",
          querySelector(selector) {
            if (!nodes.has(selector)) {
              const listeners = {};
              nodes.set(selector, {
                textContent: "",
                disabled: false,
                listeners,
                addEventListener(type, listener) { listeners[type] = listener; },
                remove() { this.removed = true; },
                click() { return listeners.click?.(); },
              });
            }
            return nodes.get(selector);
          },
        };
        return {
          style: { cssText: "" },
          shadow,
          removed: false,
          attachShadow() { return shadow; },
          remove() { this.removed = true; },
        };
      }
      throw new Error("Unexpected element: " + tag);
    },
    body: { append() {} },
  };
  const response = {
    ok: true,
    url: "blob:https://chatgpt.com/550e8400-e29b-41d4-a716-446655440000",
    headers: { get: (name) => name === "content-length" ? header : null },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(body));
        controller.close();
      },
    }),
  };
  const window = {};
  window.top = window;
  const context = {
    chrome: {
      storage: {
        local: { async get() { return preferences; } },
        onChanged: { addListener() {} },
      },
      runtime: {
        id: "downbound-fixture",
        onMessage: { addListener() {} },
        async sendMessage(message) {
          messages.push(message);
          if (!desktopAvailable) return { success: false, error: "Desktop unavailable." };
          if (message.action === "begin") return { success: true, uploadId: "upload-1" };
          if (message.action === "finish") resolveFinished();
          return { success: true };
        },
      },
    },
    window,
    document,
    location: { href: "https://chatgpt.com/c/test", origin: "https://chatgpt.com" },
    DownboundSiteDownloads: { providerFor: () => "ChatGPT" },
    DownboundSocialLinks: { socialSite: () => null, postLink: () => null },
    fetch: async () => response,
    DownboundBrowserTransfer: browserTransfer,
    URL, Blob, Uint8Array, ReadableStream,
    btoa: (data) => Buffer.from(data, "binary").toString("base64"),
    Element: class Element {},
    Node: { ELEMENT_NODE: 1 },
    MutationObserver: class { observe() {} },
    clearTimeout, setTimeout,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(preferencesScript, context, { filename: "download-preferences.js" });
  vm.runInContext(script, context, { filename: "content.js" });
  await new Promise(setImmediate);
  assert.equal(typeof handler, "function", "AI-provider click handler should install");
  let prevented = false;
  handler({
    isTrusted: true, defaultPrevented: false, button: 0,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    target: { closest: () => ({
      href: "blob:https://chatgpt.com/550e8400-e29b-41d4-a716-446655440000",
      download: "assistant-file.bin",
    }) },
    preventDefault() { prevented = true; },
  });
  if (!prevented) return { prevented, nativeClicks, messages };
  await new Promise(setImmediate);
  const result = { prevented, get nativeClicks() { return nativeClicks; }, messages, notices, fallbackAnchor, finished };
  if (notices.length && nativeClicks === 0) return result;
  await Promise.race([
    finished,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("Blob handoff did not settle")), 1500)),
  ]);
  return result;
}

for (const header of [null, "0"]) {
  test("AI Blob handoff uses actual bytes when Content-Length is " + String(header), async () => {
    const body = Buffer.from([0, 1, 2, 128, 255, 10, 13, 42]);
    const result = await handoff({ body, header });
    assert.equal(result.prevented, true);
    assert.equal(result.nativeClicks, 0, "one owner: no duplicate browser copy");
    const begin = result.messages.find((message) => message.action === "begin");
    assert.equal(begin.length, null, "streamed Blob length is counted from actual bytes");
    const chunks = result.messages.filter((message) => message.action === "chunk");
    assert.deepEqual(Buffer.concat(chunks.map((chunk) =>
      Buffer.from(chunk.data, "base64"))), body);
    assert.equal(result.messages.at(-1).action, "finish");
  });
}

test("oversized browser Blob offers an explicit browser-save before desktop upload begins", async () => {
  const result = await handoff({ header: String(browserTransfer.MAX_BYTES + 1) });
  assert.equal(result.nativeClicks, 0);
  assert.equal(result.messages.length, 0);
  assert.equal(result.notices.length, 1);
  await result.notices[0].shadow.querySelector(".save").click();
  await result.finished;
  assert.equal(result.nativeClicks, 1);
});

test("manual-only and per-site settings leave generated files to the browser", async () => {
  for (const preferences of [
    { downboundAutomaticHandoff: false },
    { "downbound:downloads:keep:chatgpt.com": true },
  ]) {
    const result = await handoff({ preferences });
    assert.equal(result.prevented, false);
    assert.deepEqual(result.messages, []);
  }
});

test("desktop rejection requires explicit approval before returning Blob to browser", async () => {
  const result = await handoff({ desktopAvailable: false });
  assert.equal(result.nativeClicks, 0);
  assert.equal(result.messages.some((message) => message.action === "finish"), false);
  assert.equal(result.notices.length, 1);
  await result.notices[0].shadow.querySelector(".save").click();
  await result.finished;
  assert.equal(result.nativeClicks, 1);
});
