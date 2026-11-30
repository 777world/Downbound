"use strict";

const dns = require("node:dns");
const net = require("node:net");
const { isPublicAddress } = require("./remote-torrent");
const { validateUrl } = require("./utils");

function peerTubeHost(host) {
  return typeof host === "string" && host.length <= 253 && host.includes(".") &&
    !net.isIP(host) && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host) &&
    host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function validatePublicUrl(value, policy) {
  const url = new URL(validateUrl(value));
  const host = url.hostname.toLowerCase();
  let allowed;
  if (policy === "archive-public") allowed = host === "archive.org" || host.endsWith(".archive.org");
  else if (policy === "debrid-private") allowed = /(^|\.)download\.real-debrid\.com$/i.test(host) && !url.hash && url.href.length<=8192;
  else if (policy === "universal-public") allowed = peerTubeHost(host) && !/(?:^|\.)(?:example|onion|home|arpa)$/.test(host) && !url.hash && url.href.length <= 8192;
  else if (policy === "phone-public") allowed = peerTubeHost(host) && !url.hash;
  else if (policy === "commons-public") allowed =
    (host === "commons.wikimedia.org" && url.pathname === "/w/api.php") ||
    (host === "upload.wikimedia.org" && !url.search && !url.hash && /^\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+$/.test(url.pathname));
  else if (typeof policy === "string" && policy.startsWith("reddit-public:")) {
    const id=policy.slice("reddit-public:".length);
    const parts=url.pathname.split("/");
    allowed=/^[a-z0-9_-]{3,80}$/i.test(id) && host==="v.redd.it" && !url.hash &&
      parts[1]===id && parts.length>=3 && parts.length<=8 &&
      parts.slice(2).every(part=>/^[A-Za-z0-9_.-]{1,180}$/.test(part)&&part!=="."&&part!=="..");
  } else if (typeof policy === "string" && policy.startsWith("peertube-public:")) {
    const instance = policy.slice("peertube-public:".length);
    allowed = peerTubeHost(instance) && host === instance;
  } else throw new Error("Unknown public transfer policy.");
  if (url.protocol !== "https:" || url.port || !allowed)
    throw new Error("The provider URL is outside the allowed public HTTPS hosts.");
  return url.href;
}

// DNS results are checked at the actual socket lookup, not in an earlier
// preflight request that would allow a second, unvalidated DNS resolution.
function createPublicLookup(lookup = dns.lookup) {
  return (hostname, options, callback) => {
    if (typeof options === "number") options = { family: options };
    lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) return callback(error);
      if (!Array.isArray(addresses) || !addresses.length ||
          addresses.some(record => !record ||
            ![4, 6].includes(record.family) ||
            net.isIP(record.address) !== record.family ||
            !isPublicAddress(record.address)))
        return callback(new Error("The provider host did not resolve exclusively to public addresses."));
      const candidates = addresses.filter(record => !options?.family || record.family === options.family);
      if (!candidates.length) return callback(new Error("The provider host has no public address for the requested family."));
      if (options?.all) return callback(null, candidates);
      return callback(null, candidates[0].address, candidates[0].family);
    });
  };
}

function validatePublicHeaders(headers) {
  const allowed = new Set(["range", "if-range", "accept", "if-none-match", "if-modified-since"]);
  if (Object.keys(headers).some(name => !allowed.has(name.toLowerCase())))
    throw new Error("The provider download contains an unsupported request header.");
}

module.exports = { validatePublicUrl, createPublicLookup, validatePublicHeaders, peerTubeHost };
