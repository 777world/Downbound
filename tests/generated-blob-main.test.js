"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.resolve(__dirname, "../src/extension/generated-blob-main.js"), "utf8",
);
function fixture(host = "chatgpt.com") {
  let nativeClicks = 0;
  const listeners = new Map();
  const dispatch = (kind, event) => {
    for (const listener of listeners.get(kind) || []) listener(event);
  };
  const origin = "https://" + host;
  const url = "blob:" + origin + "/550e8400-e29b-41d4-a716-446655440000";
  const window = {
    addEventListener(kind, handler) {
      if (!listeners.has(kind)) listeners.set(kind, []);
      listeners.get(kind).push(handler);
    },
    postMessage(data) {
      dispatch("message", { source: window, origin, data });
    },
  };
  const document = {
    addEventListener: window.addEventListener.bind(window),
  };
  class Anchor {
    constructor() {
      this.isConnected = false;
      this.href = url;
      this.download = "generated-image.png";
    }
    click() { nativeClicks++; }
  }
  const context = {
    window, document, location: { hostname: host, origin },
    HTMLAnchorElement: Anchor, URL, Date, crypto: { randomUUID: () => "blob-1" },
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(source, context, { filename: "generated-blob-main.js" });
  const gesture = (label = "Download image") => dispatch("click", {
    isTrusted: true,
    target: { closest: () => ({ textContent: label }) },
  });
  return { window, Anchor, gesture, getNativeClicks: () => nativeClicks };
}
test("detached AI generated Blob waits for desktop and never duplicates native copy", () => {
  const f = fixture();
  f.window.postMessage({ type: "downbound:generated-blob:enable", enabled: true });
  f.gesture();
  let request;
  f.window.addEventListener("message", (event) => {
    if (event.data.type === "downbound:generated-blob") {
      request = event.data;
      f.window.postMessage({ type: "downbound:generated-blob:ack", id: request.id, state: "received" });
      f.window.postMessage({ type: "downbound:generated-blob:ack", id: request.id, state: "complete", accepted: true });
    }
  });
  new f.Anchor().click();
  assert.equal(request.filename, "generated-image.png");
  assert.equal(f.getNativeClicks(), 0);
  new f.Anchor().click();
  assert.equal(f.getNativeClicks(), 1, "gesture cannot silently authorize multiple generated files");
});
test("rejected desktop upload asks the user before returning a generated file to the browser", () => {
  const f = fixture();
  f.window.postMessage({ type: "downbound:generated-blob:enable", enabled: true });
  f.gesture();
  let fallback;
  f.window.addEventListener("message", (event) => {
    if (event.data.type === "downbound:generated-blob") {
      f.window.postMessage({ type: "downbound:generated-blob:ack", id: event.data.id, state: "received" });
      f.window.postMessage({ type: "downbound:generated-blob:ack", id: event.data.id, state: "complete", accepted: false });
    }
    if (event.data.type === "downbound:generated-blob:fallback")
      fallback = event.data;
  });
  new f.Anchor().click();
  assert.equal(f.getNativeClicks(), 0, "failed transfers must not silently download in the browser");
  assert.equal(fallback.url, "blob:https://chatgpt.com/550e8400-e29b-41d4-a716-446655440000");
  assert.equal(fallback.filename, "generated-image.png");
});

test("generated Blob interception works on previously unknown websites after a trusted download gesture", () => {
  const f = fixture("downloads.example.net");
  f.window.postMessage({ type: "downbound:generated-blob:enable", enabled: true });
  f.gesture();
  let request;
  f.window.addEventListener("message", (event) => {
    if (event.data.type === "downbound:generated-blob") {
      request = event.data;
      f.window.postMessage({ type: "downbound:generated-blob:ack", id: request.id, state: "received" });
      f.window.postMessage({ type: "downbound:generated-blob:ack", id: request.id, state: "complete", accepted: true });
    }
  });
  new f.Anchor().click();
  assert.equal(request.filename, "generated-image.png");
  assert.match(request.url, /^blob:https:\/\/downloads\.example\.net\//);
  assert.equal(f.getNativeClicks(), 0);
});

test("disabled bridge leaves page downloads unchanged", () => {
  const f = fixture();
  f.gesture();
  new f.Anchor().click();
  assert.equal(f.getNativeClicks(), 1);
});
test("ordinary Save navigation cannot authorize a later Blob download", () => {
  const f = fixture();
  f.window.postMessage({ type: "downbound:generated-blob:enable", enabled: true });
  f.gesture("Save design workflow");
  new f.Anchor().click();
  assert.equal(f.getNativeClicks(), 1);
});
test("both browser packages inject the guarded main-world bridge on HTTP(S) sites", () => {
  for (const name of ["manifest.json","manifest-firefox.json"]) {
    const manifest = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, "../src/extension", name), "utf8",
    ));
    const bridge = manifest.content_scripts.find(
      (item) => item.world === "MAIN",
    );
    assert.deepEqual(bridge.js, ["generated-blob-main.js"]);
    assert.equal(bridge.run_at, "document_start");
    assert.deepEqual(bridge.matches, ["http://*/*", "https://*/*"]);
    const contentScript = manifest.content_scripts.find(
      (item) => item.world !== "MAIN" && item.js.includes("content.js"),
    );
    assert.ok(
      contentScript.js.indexOf("browser-transfer.js") < contentScript.js.indexOf("content.js"),
      "the streaming helper must load before the isolated content script",
    );
    if (manifest.background?.scripts)
      assert.ok(
        manifest.background.scripts.indexOf("browser-transfer.js") <
          manifest.background.scripts.indexOf("background.js"),
        "Firefox must load the streaming helper before its background script",
      );
  }
  const background = fs.readFileSync(
    path.resolve(__dirname, "../src/extension/background.js"), "utf8",
  );
  assert.match(background, /"browser-transfer\.js"/);
  const build = fs.readFileSync(
    path.resolve(__dirname, "../scripts/build-extension.js"), "utf8",
  );
  assert.match(build, /"browser-transfer\.js"/);
});
