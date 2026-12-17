"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const browserTransfer = require("../src/extension/browser-transfer");

function fixture({ sendMessage, automatic = true, pageHref = "https://unlisted-site.example/downloads" } = {}) {
  const source = fs.readFileSync("src/extension/content.js", "utf8");
  const listeners = {};
  const registration = {};
  const messages = [];
  const timers = [];
  const appended = [];
  const notices = [];
  const fallback = {
    href: "",
    download: "",
    clicked: 0,
    removed: false,
    click() { this.clicked++; },
    remove() { this.removed = true; },
  };
  const api = {
    storage: {
      local: {
        get: async () => ({ downboundExtensionEnabled: true }),
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      id: "downbound-browser-test",
      sendMessage(message) {
        messages.push(message);
        return sendMessage
          ? sendMessage(message)
          : Promise.resolve({ success: true, action: "queued" });
      },
      onMessage: { addListener() {} },
    },
  };
  const document = {
    title: "Download interception fixture",
    documentElement: { append(node) { notices.push(node); } },
    addEventListener(type, listener, options) {
      if (type === "click" && (options === true || options?.capture))
        listeners.clickCapture = listener;
      else listeners[type] = listener;
      if (type === "click" && !(options === true || options?.capture))
        registration.clickOptions = options;
    },
    createElement(tag) {
      if (tag === "a") return fallback;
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
    body: { append(node) { appended.push(node); } },
    querySelectorAll() { return []; },
  };
  const window = {};
  window.top = window;
  vm.runInNewContext(source, {
    globalThis: {
      browser: api,
      DownboundBrowserTransfer: browserTransfer,
      DownboundSiteDownloads: {
        providerFor: (value) => {
          try {
            const host = new URL(value).hostname.toLowerCase();
            return host === "chatgpt.com" || host.endsWith(".chatgpt.com") ||
              host === "chat.openai.com" ? "ChatGPT" : null;
          } catch { return null; }
        },
        prefersBrowser: () => false,
      },
      DownboundSocialLinks: {
        socialSite: (value) => {
          try {
            const host = new URL(value).hostname.toLowerCase();
            if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) return "youtube";
            if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "tiktok";
            if (host === "facebook.com" || host.endsWith(".facebook.com")) return "facebook";
            if (host === "instagram.com" || host.endsWith(".instagram.com")) return "instagram";
          } catch {}
          return false;
        },
      },
      DownboundDownloadPreferences: {
        enabledKey: "downboundExtensionEnabled",
        automaticKey: "downboundAutomaticHandoff",
        siteKey: () => "keep-site",
        get: async () => ({
          automatic,
          keepInBrowser: false,
          includeSiteCookies: true,
        }),
      },
    },
    window,
    document,
    location: {
      href: pageHref,
      origin: new URL(pageHref).origin,
    },
    Element: class Element {},
    MutationObserver: class { observe() {} },
    Node: { ELEMENT_NODE: 1 },
    URL,
    Blob,
    btoa: (binary) => Buffer.from(binary, "binary").toString("base64"),
    fetch: async (url) => ({
      ok: true,
      url,
      headers: { get: () => null },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("payload"));
          controller.close();
        },
      }),
    }),
    ReadableStream,
    TextEncoder,
    Uint8Array,
    setTimeout(callback, milliseconds) {
      timers.push({ callback, milliseconds });
      return 7;
    },
    clearTimeout() {},
  });
  return { listeners, registration, messages, timers, appended, notices, fallback };
}

function click(link, isTrusted = true) {
  return {
    isTrusted,
    defaultPrevented: false,
    button: 0,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: {
      closest: (selector) =>
        selector === "a[href],button,[role='button']" ? link : null,
    },
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
  };
}

function dispatchClick(f, event) {
  f.listeners.clickCapture?.(event);
  if (!event.propagationStopped) f.listeners.click?.(event);
}

test("same-origin Blob failure presents an explicit browser-save action when desktop is unavailable", async () => {
  const anchor = {
    localName: "a",
    href: "blob:https://unlisted-site.example/file-id",
    download: "clip.bin",
    textContent: "Download",
    hasAttribute: (name) => name === "download",
    getAttribute: () => "clip.bin",
  };
  const f = fixture({
    sendMessage: () => Promise.reject(new Error("desktop unavailable")),
  });
  await new Promise(setImmediate);
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, true);
  assert.equal(f.notices.length, 1);
  const notice = f.notices[0];
  const save = notice.shadow.querySelector(".save");
  assert.equal(typeof save.listeners.click, "function");
  await save.click();
  assert.deepEqual(f.appended, [f.fallback]);
  assert.match(f.fallback.href, /^blob:/);
  assert.equal(f.fallback.download, "clip.bin");
  assert.equal(f.fallback.clicked, 1);
  assert.equal(f.fallback.removed, true);
  assert.equal(notice.removed, true);
});

test("direct download links are left to the browser download event", async () => {
  const anchor = {
    localName: "a",
    href: "https://cdn.example.test/files/archive.zip?token=abc",
    download: "archive.zip",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "archive.zip" : null,
  };
  const f = fixture();
  await new Promise(setImmediate);
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);

  // The browser must create the download item; downloads.onCreated hands the
  // genuine event to Downbound with its real final URL and request metadata.
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("Antigravity Download navigation is not intercepted with automatic capture enabled", async () => {
  const f = fixture({ pageHref: "https://antigravity.google/" });
  await new Promise(setImmediate);
  const anchor = {
    localName: "a",
    href: "https://antigravity.google/download",
    download: "",
    textContent: "Download",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("Antigravity direct installer links stay with the browser", async () => {
  const f = fixture({ pageHref: "https://antigravity.google/download" });
  await new Promise(setImmediate);
  const anchor = {
    localName: "a",
    href: "https://edgedl.me.gvt1.com/edgedl/release2/j0qc3/antigravity/stable/2.9.0-4671306730438656/windows-x64/Antigravity%20IDE.exe",
    download: "",
    textContent: "Download for Windows",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("torrent links are left to the browser download event", async () => {
  const anchor = {
    localName: "a",
    href: "https://tracker.example.test/releases/linux.torrent?token=abc",
    download: "",
    textContent: "",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const f = fixture();
  await new Promise(setImmediate);
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("ordinary inline media links are not mistaken for download links", async () => {
  const anchor = {
    localName: "a",
    href: "https://media.example.test/trailer.mp4",
    download: "",
    textContent: "Watch trailer",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const f = fixture();
  await new Promise(setImmediate);
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, false);
  assert.equal(f.messages.length, 0);
});

test("download-labelled links without a download attribute are left to the browser", async () => {
  const anchor = {
    localName: "a",
    href: "https://files.example.test/export?id=42",
    download: "",
    textContent: "Download generated file",
    hasAttribute: () => false,
    getAttribute: (name) => name === "aria-label" ? "Download generated file" : null,
  };
  const f = fixture();
  await new Promise(setImmediate);
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("site controls are not intercepted before their own click handlers", async () => {
  const f = fixture({ pageHref: "https://chatgpt.com/c/test" });
  await new Promise(setImmediate);
  const button = {
    localName: "button",
    href: "https://chatgpt.com/c/test",
    download: "",
    textContent: "Save",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  let siteHandlerRan = false;
  const event = click(button);
  siteHandlerRan = true;
  dispatchClick(f, event);

  assert.equal(siteHandlerRan, true);
  assert.equal(f.registration.clickOptions, undefined, "extension must listen in the bubble phase");
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("same-site ChatGPT history links with Save in the title remain navigation", async () => {
  const f = fixture({ pageHref: "https://chatgpt.com/c/current" });
  await new Promise(setImmediate);
  const historyLink = {
    localName: "a",
    href: "https://chatgpt.com/c/saved-workflow",
    download: "",
    textContent: "Save design workflow",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(historyLink);
  dispatchClick(f, event);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("same-site generic Download navigation remains with the website", async () => {
  const f = fixture({ pageHref: "https://site.example/current" });
  await new Promise(setImmediate);
  const navigationLink = {
    localName: "a",
    href: "https://site.example/download-center",
    download: "",
    textContent: "Download center",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(navigationLink);
  f.listeners.click(event);

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("same-site download endpoints still hand files to Downbound", async () => {
  const f = fixture({ pageHref: "https://chatgpt.com/c/current" });
  await new Promise(setImmediate);
  const downloadLink = {
    localName: "a",
    href: "https://chatgpt.com/backend-api/files/file-123/download",
    download: "",
    textContent: "Download generated image",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(downloadLink);
  dispatchClick(f, event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, true);
  assert.equal(f.messages[0].type, "download");
  assert.equal(f.messages[0].url, downloadLink.href);
});

test("ChatGPT video links are handed off before site download handlers can stop propagation", async () => {
  const f = fixture({ pageHref: "https://chatgpt.com/c/test" });
  await new Promise(setImmediate);
  const videoLink = {
    localName: "a",
    href: "https://files.oaiusercontent.com/generated/video-123.mp4?token=abc",
    download: "",
    textContent: "Generated video",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(videoLink);
  dispatchClick(f, event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(f.messages[0].type, "download");
  assert.equal(f.messages[0].url, videoLink.href);
  assert.equal(f.messages[0].kind, "file");
});

test("ChatGPT download links to supported social video pages use the media flow", async () => {
  const f = fixture({ pageHref: "https://chatgpt.com/c/test" });
  await new Promise(setImmediate);
  const videoLink = {
    localName: "a",
    href: "https://www.youtube.com/watch?v=abc123",
    download: "",
    textContent: "Download this video",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const event = click(videoLink);
  dispatchClick(f, event);
  await new Promise(setImmediate);

  assert.equal(event.defaultPrevented, true);
  assert.equal(f.messages[0].type, "download");
  assert.equal(f.messages[0].kind, "media");
});

test("download buttons with an exposed data URL are captured", async () => {
  const button = {
    href: "",
    download: "",
    textContent: "Download generated image",
    hasAttribute: () => false,
    getAttribute: (name) => ({
      "data-download-url": "https://cdn.example.test/generated/image.png",
      "data-filename": "generated.png",
    })[name] || null,
  };
  const f = fixture();
  await new Promise(setImmediate);
  const event = click(button);
  f.listeners.click(event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented, true);
  assert.equal(f.messages[0].type, "download");
  assert.equal(f.messages[0].url, "https://cdn.example.test/generated/image.png");
  assert.equal(f.messages[0].filename, "generated.png");
});

test("a trusted AI download button authorizes its generated synthetic blob link", async () => {
  const f = fixture({
    sendMessage: (message) => Promise.resolve(
      message.action === "begin"
        ? { success: true, uploadId: "upload-1" }
        : { success: true },
    ),
  });
  await new Promise(setImmediate);
  const button = {
    href: "",
    textContent: "Download generated video",
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const intent = click(button, true);
  f.listeners.click(intent);
  assert.equal(intent.defaultPrevented, false);

  const anchor = {
    localName: "a",
    href: "blob:https://unlisted-site.example/generated-id",
    download: "generated.mp4",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "generated.mp4" : null,
  };
  const generated = click(anchor, false);
  f.listeners.click(generated);
  await new Promise(setImmediate);

  assert.equal(generated.defaultPrevented, true);
  assert.deepEqual(
    f.messages.map((message) => message.action),
    ["begin", "chunk", "finish"],
  );
  assert.equal(f.messages[0].filename, "generated.mp4");
});

test("ChatGPT generated-video buttons authorize Blob capture in capture phase", async () => {
  const f = fixture({
    pageHref: "https://chatgpt.com/c/test",
    sendMessage: (message) => Promise.resolve(
      message.action === "begin"
        ? { success: true, uploadId: "upload-1" }
        : { success: true },
    ),
  });
  await new Promise(setImmediate);
  const button = {
    localName: "button",
    href: "",
    download: "",
    textContent: "",
    hasAttribute: () => false,
    getAttribute: (name) => name === "aria-label" ? "Download generated video" : null,
  };
  const intent = click(button, true);
  f.listeners.clickCapture(intent);
  assert.equal(intent.defaultPrevented, false);

  const anchor = {
    localName: "a",
    href: "blob:https://chatgpt.com/generated-video",
    download: "generated-video.mp4",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "generated-video.mp4" : null,
  };
  const generated = click(anchor, false);
  f.listeners.click(generated);
  await new Promise(setImmediate);

  assert.equal(generated.defaultPrevented, true);
  assert.deepEqual(f.messages.map((message) => message.action), ["begin", "chunk", "finish"]);
  assert.equal(f.messages[0].filename, "generated-video.mp4");
});

test("definitive desktop rejection retries through the browser network stack first", async () => {
  const anchor = {
    localName: "a",
    href: "https://files.oaiusercontent.com/files/archive.zip",
    download: "archive.zip",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "archive.zip" : null,
  };
  const f = fixture({
    pageHref: "https://chatgpt.com/c/test",
    sendMessage: (message) => Promise.resolve(
      message.type === "download"
        ? { success: false, error: "server refused" }
        : { success: true, browserManaged: true },
    ),
  });
  await new Promise(setImmediate);
  const event = click(anchor);
  dispatchClick(f, event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(
    f.messages.map((message) => message.type),
    ["download", "browser-fetch"],
  );
  assert.equal(f.messages[1].url, anchor.href);
  assert.equal(f.messages[1].filename, "archive.zip");
});


test("ordinary browser retry failures offer Save with browser recovery", async () => {
  const anchor = {
    localName: "a",
    href: "https://files.oaiusercontent.com/files/archive.zip",
    download: "archive.zip",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "archive.zip" : null,
  };
  const f = fixture({
    pageHref: "https://chatgpt.com/c/test",
    sendMessage: (message) => Promise.resolve(
      message.type === "download"
        ? { success: false, error: "server refused" }
        : message.type === "browser-fetch"
          ? { success: false, error: "browser also received HTTP 403" }
          : { success: true, browserManaged: true },
    ),
  });
  await new Promise(setImmediate);
  const event = click(anchor);
  dispatchClick(f, event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(f.messages.map((message) => message.type), ["download", "browser-fetch"]);
  assert.equal(f.notices.length, 1);
  await f.notices[0].shadow.querySelector(".save").click();
  assert.deepEqual(
    f.messages.map((message) => message.type),
    ["download", "browser-fetch", "browser-download-fallback"],
  );
  assert.equal(f.messages[2].url, anchor.href);
  assert.equal(f.messages[2].filename, "archive.zip");
});

test("verification pages never offer a browser Save As path", async () => {
  const anchor = {
    localName: "a",
    href: "https://files.oaiusercontent.com/files/archive.zip",
    download: "archive.zip",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "archive.zip" : null,
  };
  const f = fixture({
    pageHref: "https://chatgpt.com/c/test",
    sendMessage: (message) => Promise.resolve(
      message.type === "download"
        ? { success: false, error: "server refused" }
        : message.type === "browser-fetch"
          ? {
              success: false,
              code: "VERIFICATION_PAGE",
              error: "The browser received a verification or sign-in page instead of the file.",
            }
          : { success: true, browserManaged: true },
    ),
  });
  await new Promise(setImmediate);
  const event = click(anchor);
  dispatchClick(f, event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(f.messages.map((message) => message.type), ["download", "browser-fetch"]);
  assert.equal(f.notices.length, 0);
  assert.equal(
    f.messages.some((message) => message.type === "browser-download-fallback"),
    false,
  );
});

test("manual capture mode leaves explicit download links untouched", async () => {
  const anchor = {
    href: "https://cdn.example.test/files/archive.zip",
    download: "archive.zip",
    textContent: "",
    hasAttribute: (name) => name === "download",
    getAttribute: (name) => name === "download" ? "archive.zip" : null,
  };
  const f = fixture({ automatic: false });
  await new Promise(setImmediate);
  const event = click(anchor);
  f.listeners.click(event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(f.messages, []);
});

test("explicit torrent metadata anchor is captured before the native dialog", async () => {
  const f=fixture();
  await new Promise(setImmediate);
  const anchor={localName:"a",href:"https://files.example.test/open.torrent?download=1",download:"open.torrent",hasAttribute:n=>n==="download",getAttribute:n=>n==="download"?"open.torrent":null};
  const event=click(anchor);
  event.target.closest=()=>anchor;
  dispatchClick(f,event);
  await new Promise(setImmediate);
  assert.equal(event.defaultPrevented,true);
  assert.equal(f.messages.filter(m=>m.type==="download").length,1);
  assert.equal(f.messages.find(m=>m.type==="download").url,anchor.href);
});
test("early torrent capture respects disabled automatic capture and modified clicks", async () => {
  for(const automatic of [false,true]){
    const f=fixture({automatic});
    await new Promise(setImmediate);
    const anchor={href:"https://files.example.test/open.torrent",download:"open.torrent",hasAttribute:()=>false,getAttribute:()=>null};
    const event=click(anchor);
    event.target.closest=()=>anchor;
    if(automatic)event.ctrlKey=true;
    dispatchClick(f,event);
    await new Promise(setImmediate);
    assert.equal(event.defaultPrevented,false);
    assert.deepEqual(f.messages,[]);
  }
});


test("explicit same-origin unsigned download is captured before browser dialog, only once", async () => {
  const f=fixture();await new Promise(setImmediate);
  const anchor={localName:"a",href:"https://unlisted-site.example/files/archive.zip",download:"archive.zip",hasAttribute:n=>n==="download",getAttribute:n=>n==="download"?"archive.zip":null};
  const event=click(anchor);event.target.closest=()=>anchor;dispatchClick(f,event);await new Promise(setImmediate);
  assert.equal(event.defaultPrevented,true);assert.equal(f.messages.length,1);assert.equal(f.messages[0].type,"download");
});
test("early capture leaves signed, cross-origin, navigational, scripted and modified links alone", async () => {
  for(const [url,attrs,modified,trusted] of [
    ["https://unlisted-site.example/archive.zip?token=x",["download"],false,true],
    ["https://cdn.example.test/archive.zip",["download"],false,true],
    ["https://unlisted-site.example/archive.zip",[],false,true],
    ["https://unlisted-site.example/archive.zip",["download","onclick"],false,true],
    ["https://unlisted-site.example/archive.zip",["download","target"],false,true],
    ["https://unlisted-site.example/archive.zip",["download"],true,true],
    ["https://unlisted-site.example/archive.zip",["download"],false,false]
  ]){
    const f=fixture();await new Promise(setImmediate);
    const anchor={localName:"a",href:url,download:attrs.includes("download")?"archive.zip":"",hasAttribute:n=>attrs.includes(n),getAttribute:()=>null};
    const event=click(anchor,trusted);event.target.closest=()=>anchor;event.ctrlKey=modified;
    dispatchClick(f,event);await new Promise(setImmediate);assert.equal(event.defaultPrevented,false,url);assert.deepEqual(f.messages,[]);
  }
});
test("ambiguous early download acceptance never automatically replays the file", async()=>{
 const f=fixture({sendMessage:async()=>({success:false,ambiguous:true,error:"lost ack"})});await new Promise(setImmediate);
 const anchor={href:"https://unlisted-site.example/archive.zip",download:"archive.zip",hasAttribute:n=>n==="download",getAttribute:()=>null};
 const e=click(anchor);e.target.closest=()=>anchor;dispatchClick(f,e);await new Promise(setImmediate);
 assert.equal(e.defaultPrevented,true);assert.deepEqual(f.messages.map(m=>m.type),["download"]);assert.equal(f.notices.length,1);assert.equal(f.notices[0].shadow.querySelector(".save").removed,true);
});
