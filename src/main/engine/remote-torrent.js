"use strict";

const dns = require("node:dns").promises;
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const { validateUrl } = require("./utils");

const MAX_TORRENT_BYTES = 16 * 1024 * 1024;
const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ACCEPT =
  "application/x-bittorrent, application/octet-stream;q=0.9, */*;q=0.1";

function inIpv4Range(address, network, bits) {
  const octets = address.split(".").map(Number);
  const base = network.split(".").map(Number);
  if (
    octets.length !== 4 ||
    base.length !== 4 ||
    [...octets, ...base].some(
      (value) => !Number.isInteger(value) || value < 0 || value > 255,
    )
  )
    return false;
  const number = octets.reduce((value, octet) => value * 256 + octet, 0);
  const prefix = base.reduce((value, octet) => value * 256 + octet, 0);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((number >>> 0) & mask) === ((prefix >>> 0) & mask);
}

function expandIpv6(value) {
  let normalized = value.toLowerCase().split("%")[0];
  const ipv4Tail = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalized);
  if (ipv4Tail) {
    if (net.isIP(ipv4Tail[1]) !== 4) return null;
    const octets = ipv4Tail[1].split(".").map(Number);
    const tail = [
      ((octets[0] << 8) | octets[1]).toString(16),
      ((octets[2] << 8) | octets[3]).toString(16),
    ];
    const prefix = normalized.slice(0, ipv4Tail.index);
    normalized = prefix + (prefix.endsWith(":") ? "" : ":") + tail.join(":");
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if ([...left, ...right].some((part) => !/^[0-9a-f]{1,4}$/.test(part)))
    return null;
  const missing = 8 - left.length - right.length;
  if (
    (halves.length === 1 && missing !== 0) ||
    (halves.length === 2 && missing < 1)
  )
    return null;
  return [...left, ...Array(missing).fill("0"), ...right].map((part) =>
    parseInt(part, 16),
  );
}

function isPublicIpv4(address) {
  const blocked = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ];
  return !blocked.some(([network, bits]) =>
    inIpv4Range(address, network, bits),
  );
}

function isPublicAddress(rawAddress) {
  const address = String(rawAddress || "").split("%")[0];
  const family = net.isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) {
    const groups = expandIpv6(address);
    if (!groups) return false;
    const ipv4Mapped = groups.slice(0, 5).every((group) => group === 0) &&
      groups[5] === 0xffff;
    if (ipv4Mapped) {
      const octets = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255];
      return isPublicIpv4(octets.join("."));
    }
    const globallyRoutable = (groups[0] & 0xe000) === 0x2000;
    const reserved =
      (groups[0] === 0x2001 &&
        (groups[1] === 0 ||
          groups[1] === 2 ||
          groups[1] === 0xdb8 ||
          (groups[1] >= 0x10 && groups[1] <= 0x2f))) ||
      groups[0] === 0x2002 ||
      (groups[0] === 0x3fff && groups[1] < 0x1000);
    return globallyRoutable && !reserved;
  }
  return false;
}

function rejectMixedAddressSet(addresses) {
  const hasPublicAddress = addresses.some(({ address }) =>
    isPublicAddress(address),
  );
  const hasNonPublicAddress = addresses.some(
    ({ address }) => !isPublicAddress(address),
  );
  if (hasPublicAddress && hasNonPublicAddress)
    throw new Error(
      "The torrent file server resolved to mixed public and private/reserved addresses.",
    );
}

function unbracket(hostname) {
  const value = String(hostname || "");
  return value.startsWith("[") && value.endsWith("]")
    ? value.slice(1, -1)
    : value;
}

function abortError(signal) {
  return signal.reason || new Error("The torrent file request was cancelled.");
}

async function resolveAddresses(hostname, lookup, signal) {
  const host = unbracket(hostname);
  const family = net.isIP(host);
  if (family) return [{ address: host, family }];
  if (signal.aborted) throw abortError(signal);

  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const addresses = await Promise.race([
      Promise.resolve().then(() => lookup(host, { all: true, verbatim: true })),
      aborted,
    ]);
    if (
      !Array.isArray(addresses) ||
      addresses.length === 0 ||
      addresses.some(
        ({ address, family: addressFamily }) =>
          !net.isIP(address) || net.isIP(address) !== addressFamily,
      )
    )
      throw new Error("The torrent file server did not resolve to a valid address.");
    const seen = new Set();
    return addresses.filter(({ address }) => {
      const key = address.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function requestOnce(rawUrl, { addresses, signal, timeoutMs }) {
  const url = new URL(rawUrl);
  const transport = url.protocol === "https:" ? https : http;
  const expectedHostname = unbracket(url.hostname).toLowerCase();
  const pinnedAddresses = addresses.map(({ address, family }) => ({
    address,
    family,
  }));
  const agent = new transport.Agent({
    keepAlive: false,
    lookup(hostname, options, callback) {
      if (unbracket(hostname).toLowerCase() !== expectedHostname) {
        callback(new Error("The torrent request changed hosts unexpectedly."));
        return;
      }
      if (options?.all) callback(null, pinnedAddresses);
      else
        callback(
          null,
          pinnedAddresses[0].address,
          pinnedAddresses[0].family,
        );
    },
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      agent.destroy();
      reject(error);
    };
    const request = transport.request(
      url,
      {
        agent,
        method: "GET",
        signal,
        headers: {
          Accept: ACCEPT,
          "Accept-Encoding": "identity",
        },
      },
      (response) => {
        if (settled) {
          response.destroy();
          agent.destroy();
          return;
        }
        settled = true;
        resolve({ response, cleanup: () => agent.destroy() });
      },
    );
    request.once("error", fail);
    request.setTimeout(timeoutMs, () =>
      request.destroy(new Error("Torrent file request timed out.")),
    );
    request.end();
  });
}

async function discardResponse(result) {
  try {
    result.response.destroy();
  } catch {}
  try {
    result.cleanup();
  } catch {}
}

async function requestTorrent(
  rawUrl,
  { signal, timeoutMs, lookup, requestImpl, publicOnly=false },
) {
  let current = validateUrl(rawUrl);
  let currentAddresses = await resolveAddresses(
    new URL(current).hostname,
    lookup,
    signal,
  );
  rejectMixedAddressSet(currentAddresses);
  if(publicOnly&&currentAddresses.some(({address})=>!isPublicAddress(address)))throw new Error("Private torrent metadata addresses require explicit local approval.");
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const result = await requestImpl(current, {
      addresses: currentAddresses,
      signal,
      timeoutMs,
    });
    const { response } = result;
    const location = response.headers.location;
    if (!REDIRECT_STATUSES.has(response.statusCode) || !location) return result;
    if (redirects === MAX_REDIRECTS) {
      await discardResponse(result);
      throw new Error("The torrent file server redirected too many times.");
    }

    let next;
    try {
      next = validateUrl(new URL(location, current).href);
    } catch (error) {
      await discardResponse(result);
      throw error;
    }
    if (
      new URL(current).protocol === "https:" &&
      new URL(next).protocol === "http:"
    ) {
      await discardResponse(result);
      throw new Error("The torrent file server redirected from HTTPS to HTTP.");
    }

    const sourceUsesPublicAddress = currentAddresses.some(({ address }) =>
      isPublicAddress(address),
    );
    await discardResponse(result);
    const nextAddresses = await resolveAddresses(
      new URL(next).hostname,
      lookup,
      signal,
    );
    rejectMixedAddressSet(nextAddresses);
    if (
      sourceUsesPublicAddress &&
      nextAddresses.some(({ address }) => !isPublicAddress(address))
    )
      throw new Error(
        "The torrent file server redirected to a private network address.",
      );

    current = next;
    currentAddresses = nextAddresses;
  }
  throw new Error("The torrent file server redirected too many times.");
}

async function readRemoteTorrent(
  url,
  {
    timeoutMs = 30000,
    lookup = dns.lookup,
    requestImpl = requestOnce,
    signal,
    publicOnly=false,
  } = {},
) {
  const controller = new AbortController();
  const timeoutError = new Error("Torrent file request timed out.");
  timeoutError.name = "AbortError";
  const timer = setTimeout(() => controller.abort(timeoutError), timeoutMs);
  const abortFromCaller = () =>
    controller.abort(signal.reason || new Error("Torrent file request cancelled."));
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });
  let result;
  try {
    result = await requestTorrent(url, {
      signal: controller.signal,
      timeoutMs,
      lookup,
      requestImpl,
      publicOnly,
    });
    const { response } = result;
    const status = Number(response.statusCode) || 0;
    if (status < 200 || status >= 300) {
      await discardResponse(result);
      throw new Error("Torrent file request returned HTTP " + status + ".");
    }

    const declaredLength = Number(response.headers["content-length"]);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_TORRENT_BYTES) {
      await discardResponse(result);
      throw new Error("The torrent file is larger than the 16 MB limit.");
    }

    const chunks = [];
    let length = 0;
    for await (const chunk of response) {
      length += chunk.length;
      if (length > MAX_TORRENT_BYTES) {
        await discardResponse(result);
        throw new Error("The torrent file is larger than the 16 MB limit.");
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks, length);
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error;
    if (
      controller.signal.reason === timeoutError ||
      error.name === "AbortError" ||
      error.message === "Torrent file request timed out."
    )
      throw new Error("The torrent file request timed out.");
    throw error;
  } finally {
    if (result) await discardResponse(result);
    signal?.removeEventListener("abort", abortFromCaller);
    clearTimeout(timer);
  }
}

module.exports = { MAX_TORRENT_BYTES, readRemoteTorrent, isPublicAddress };
