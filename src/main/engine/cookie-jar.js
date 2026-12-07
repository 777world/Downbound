"use strict";

// Cookies a browser hand-off carried for its own hosts. The jar is held in
// memory for the life of the job only: it is never persisted, logged or put in
// an error message, and each redirect hop receives only the cookies that its
// own host, path and scheme allow (RFC 6265 section 5).
const MAX_COOKIES = 200;
const MAX_NAME = 256;
const MAX_VALUE = 4096;
const MAX_DOMAIN = 253;
const MAX_PATH = 1024;
const MAX_TOTAL_BYTES = 64 * 1024;
const FIELDS = new Set([
  "name",
  "value",
  "domain",
  "path",
  "secure",
  "httpOnly",
  "hostOnly",
  "expirationDate",
]);

function cookieText(value, maximum, label, { optional = false } = {}) {
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string" || !value || value.length > maximum)
    throw new Error(`${label} is invalid or too large.`);
  if (/[\r\n\0]/.test(value)) throw new Error(`${label} contains invalid data.`);
  return value;
}

// Strict by design: a malformed jar is rejected rather than partly used.
function normalizeCookieJar(input) {
  if (input === undefined || input === null) return undefined;
  if (!Array.isArray(input))
    throw new Error("Download cookies must be a list.");
  if (input.length > MAX_COOKIES)
    throw new Error("The download carries too many cookies.");
  const output = [];
  let total = 0;
  for (const raw of input) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.getPrototypeOf(raw) !== Object.prototype
    )
      throw new Error("Each download cookie must be a plain object.");
    for (const key of Object.keys(raw))
      if (!FIELDS.has(key))
        throw new Error("A download cookie contains an unsupported field.");
    const name = cookieText(raw.name, MAX_NAME, "Cookie name");
    const value = cookieText(raw.value, MAX_VALUE, "Cookie value");
    const domain = cookieText(raw.domain, MAX_DOMAIN, "Cookie domain")
      .replace(/^\./, "")
      .toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(domain))
      throw new Error("A download cookie has an invalid domain.");
    const path = cookieText(raw.path ?? "/", MAX_PATH, "Cookie path");
    if (path[0] !== "/")
      throw new Error("A download cookie has an invalid path.");
    const entry = {
      name,
      value,
      domain,
      path,
      secure: raw.secure === true,
      hostOnly: raw.hostOnly !== false,
    };
    if (raw.httpOnly === true) entry.httpOnly = true;
    if (raw.expirationDate !== undefined) {
      if (!Number.isFinite(raw.expirationDate))
        throw new Error("A download cookie has an invalid expiry.");
      entry.expirationDate = raw.expirationDate;
    }
    total += name.length + value.length + domain.length + path.length;
    if (total > MAX_TOTAL_BYTES)
      throw new Error("The download cookies are too large.");
    output.push(entry);
  }
  return output.length ? output : undefined;
}

function domainMatches(hostname, entry) {
  if (entry.hostOnly) return hostname === entry.domain;
  return (
    hostname === entry.domain || hostname.endsWith(`.${entry.domain}`)
  );
}

function pathMatches(requestPath, cookiePath) {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return (
    cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/"
  );
}

function cookieHeaderFor(jar, url, now = Date.now()) {
  if (!Array.isArray(jar) || !jar.length) return "";
  const target = new URL(url);
  const hostname = target.hostname.toLowerCase();
  const pathname = target.pathname || "/";
  const secure = target.protocol === "https:";
  return jar
    .filter((entry) => {
      if (entry.expirationDate !== undefined && entry.expirationDate * 1000 <= now)
        return false;
      if (entry.secure && !secure) return false;
      if (!domainMatches(hostname, entry)) return false;
      return pathMatches(pathname, entry.path);
    })
    .sort(
      (left, right) =>
        right.path.length - left.path.length ||
        left.name.localeCompare(right.name),
    )
    .map((entry) => `${entry.name}=${entry.value}`)
    .join("; ");
}

module.exports = { cookieHeaderFor, domainMatches, normalizeCookieJar, pathMatches };
