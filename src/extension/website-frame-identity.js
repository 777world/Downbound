"use strict";
(function (root) {
  function normalizeDocumentId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\x00-\x20\x7f]/.test(value)
      ? value
      : null;
  }

  function clearReplacedDocument(network, tabId, frameId, documentId) {
    const current = normalizeDocumentId(documentId);
    if (!current || !(network instanceof Map)) return 0;
    let removed = 0;
    for (const [key, entry] of network) {
      if (entry.tabId === tabId && entry.frameId === frameId && entry.documentId !== current) {
        network.delete(key);
        removed++;
      }
    }
    return removed;
  }

  function belongsToDocument(entry, documentId) {
    const current = normalizeDocumentId(documentId);
    return current ? entry.documentId === current : !normalizeDocumentId(entry.documentId);
  }

  const api = Object.freeze({ normalizeDocumentId, clearReplacedDocument, belongsToDocument });
  root.DownboundWebsiteFrameIdentity = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
