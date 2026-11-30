(() => {
  const MAX_BYTES = 8 * 1024 * 1024 * 1024;
  const CHUNK_BYTES = 256 * 1024;

  function parseLength(value) {
    if (value == null || value === "") return null;
    const length = Number(value);
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BYTES)
      throw new Error("The browser file exceeds Downbound’s 8 GiB transfer limit.");
    return length;
  }

  function encodeBase64(bytes) {
    let binary = "";
    for (let index = 0; index < bytes.length; index++)
      binary += String.fromCharCode(bytes[index]);
    return btoa(binary);
  }

  async function streamResponse(response, { page, filename, send, trustContentLength = true }) {
    if (!response || !response.ok)
      throw new Error("The browser could not read the original file.");
    if (typeof send !== "function")
      throw new Error("The browser transfer channel is unavailable.");

    const length = trustContentLength
      ? parseLength(response.headers?.get?.("content-length"))
      : null;
    const mimeType = String(response.headers?.get?.("content-type") || "")
      .trim()
      .slice(0, 160);
    const begin = await send({
      action: "begin",
      page,
      filename: String(filename || "browser-file").slice(0, 220),
      length,
      mimeType,
    });
    if (!begin?.uploadId)
      throw new Error("Downbound did not create a browser transfer.");

    const reader = response.body?.getReader?.();
    let offset = 0;
    let pending = new Uint8Array(CHUNK_BYTES);
    let pendingLength = 0;
    const sendChunk = async (bytes) => {
      if (
        offset + bytes.length > MAX_BYTES ||
        (length !== null && offset + bytes.length > length)
      )
        throw new Error("The browser file exceeds its declared transfer size.");
      await send({
        action: "chunk",
        uploadId: begin.uploadId,
        offset,
        data: encodeBase64(bytes),
      });
      offset += bytes.length;
    };
    try {
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!(value instanceof Uint8Array))
            throw new Error("The browser returned an invalid file stream.");
          let index = 0;
          while (index < value.byteLength) {
            const count = Math.min(CHUNK_BYTES - pendingLength, value.byteLength - index);
            pending.set(value.subarray(index, index + count), pendingLength);
            pendingLength += count;
            index += count;
            if (pendingLength === CHUNK_BYTES) {
              await sendChunk(pending);
              pending = new Uint8Array(CHUNK_BYTES);
              pendingLength = 0;
            }
          }
        }
      } else if (length !== 0) {
        throw new Error("The browser did not provide a readable file stream.");
      }

      if (pendingLength) await sendChunk(pending.subarray(0, pendingLength));
      if (length !== null && offset !== length)
        throw new Error(`The browser stream ended early (${offset} of ${length} bytes).`);
      await send({ action: "finish", uploadId: begin.uploadId });
      return { length: offset, mimeType };
    } catch (error) {
      await reader?.cancel(error).catch(() => {});
      await send({ action: "abort", uploadId: begin.uploadId }).catch(() => {});
      throw error;
    } finally {
      reader?.releaseLock?.();
    }
  }

  function responseFilename(response, requested, url) {
    let filename = typeof requested === "string" ? requested.trim() : "";
    const disposition = response.headers?.get?.("content-disposition") || "";
    const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition);
    const plain = /filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(disposition);
    if (!filename && encoded) {
      try { filename = decodeURIComponent(encoded[1].trim()); } catch {}
    }
    if (!filename && plain) filename = (plain[1] || plain[2] || "").trim();
    if (!filename) {
      try {
        const pathname = new URL(response.url || url).pathname;
        filename = decodeURIComponent(pathname.split("/").filter(Boolean).at(-1) || "");
      } catch {}
    }
    return String(filename || "download")
      .split(/[\\/]/).filter(Boolean).at(-1)
      .replace(/[<>:"|?*\x00-\x1f]/g, "_").slice(0, 180) || "download";
  }

  async function fetchAndStream(url, {
    page,
    filename,
    includeSiteCookies = true,
    send,
    fetchImpl = globalThis.fetch,
  } = {}) {
    if (typeof fetchImpl !== "function")
      throw new Error("The browser network service is unavailable.");
    const response = await fetchImpl(url, {
      method: "GET",
      credentials: includeSiteCookies ? "include" : "omit",
      redirect: "follow",
      referrer: page,
      referrerPolicy: "strict-origin-when-cross-origin",
      cache: "no-store",
    });
    if (!response.ok) {
      const detail = response.status === 401 || response.status === 403
        ? "The browser also received an authentication or verification response. Complete the site's sign-in or verification in the original tab, then retry."
        : "The browser received HTTP " + response.status + ".";
      await response.body?.cancel().catch(() => {});
      const error = new Error(detail);
      if (response.status === 401 || response.status === 403)
        error.code = "AUTH_REQUIRED";
      throw error;
    }
    let finalUrl;
    try { finalUrl = new URL(response.url || url); } catch {}
    if (response.type === "opaque" || !finalUrl || !["http:", "https:"].includes(finalUrl.protocol))
      throw new Error("The browser could not read the redirected file response.");

    const mimeType = String(response.headers?.get?.("content-type") || "")
      .split(";")[0].trim().toLowerCase();
    const outputName = responseFilename(response, filename, url);
    if (mimeType === "text/html" && !/\.html?$/i.test(outputName)) {
      await response.body?.cancel().catch(() => {});
      const error = new Error("The browser received a verification or sign-in page instead of the file. Complete it in the original tab; Downbound will not save that page as a download.");
      error.code = "VERIFICATION_PAGE";
      throw error;
    }
    // Fetch may transparently decompress a response while retaining a wire-size
    // Content-Length. Count the decoded bytes ourselves instead of trusting it.
    return streamResponse(response, {
      page,
      filename: outputName,
      send,
      trustContentLength: false,
    });
  }

  const transfer = Object.freeze({
    MAX_BYTES,
    CHUNK_BYTES,
    parseLength,
    streamResponse,
    responseFilename,
    fetchAndStream,
  });
  globalThis.DownboundBrowserTransfer = transfer;
  if (typeof module === "object" && module.exports) module.exports = transfer;
})();
