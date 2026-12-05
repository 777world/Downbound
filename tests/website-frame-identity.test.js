"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { clearReplacedDocument, belongsToDocument } = require("../src/extension/website-frame-identity");

test("replacement iframe documents discard old network observations even when the frame ID is reused", () => {
  const network = new Map([
    ["old-manifest", { tabId: 7, frameId: 3, documentId: "document-old", type: "hls" }],
    ["old-segment", { tabId: 7, frameId: 3, documentId: "document-old", type: "segment" }],
    ["other-frame", { tabId: 7, frameId: 4, documentId: "document-other", type: "hls" }],
  ]);
  assert.equal(clearReplacedDocument(network, 7, 3, "document-new"), 2);
  assert.equal(network.has("old-manifest"), false);
  assert.equal(network.has("old-segment"), false);
  assert.equal(network.has("other-frame"), true);
  assert.equal(belongsToDocument({ documentId: "document-new" }, "document-new"), true);
  assert.equal(belongsToDocument({ documentId: "document-old" }, "document-new"), false);
});

test("frame matching uses document IDs when available and keeps legacy browsers isolated", () => {
  assert.equal(belongsToDocument({ documentId: "current" }, "current"), true);
  assert.equal(belongsToDocument({ documentId: "old" }, "current"), false);
  assert.equal(belongsToDocument({ documentId: null }, null), true);
  assert.equal(belongsToDocument({ documentId: "current" }, null), false);
});
