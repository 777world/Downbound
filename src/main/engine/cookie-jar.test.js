"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  cookieHeaderFor,
  normalizeCookieJar,
} = require("./cookie-jar");

const jar = normalizeCookieJar([
  {
    name: "session",
    value: "alpha",
    domain: "example.test",
    path: "/",
    hostOnly: true,
  },
  {
    name: "cdn",
    value: "beta",
    domain: "cdn.example.test",
    path: "/files",
    hostOnly: false,
  },
  {
    name: "secure",
    value: "gamma",
    domain: "cdn.example.test",
    path: "/files",
    secure: true,
  },
]);

test("only the hop's own host receives its cookie", () => {
  assert.equal(
    cookieHeaderFor(jar, "https://cdn.example.test/files/a.bin"),
    "cdn=beta; secure=gamma",
  );
  assert.equal(
    cookieHeaderFor(jar, "https://example.test/files/a.bin"),
    "session=alpha",
  );
  assert.equal(cookieHeaderFor(jar, "https://other.test/files/a.bin"), "");
});

test("a secure cookie never travels over plain HTTP", () => {
  assert.equal(
    cookieHeaderFor(jar, "http://cdn.example.test/files/a.bin"),
    "cdn=beta",
  );
});

test("host-only and domain cookies differ for subdomains", () => {
  assert.equal(
    cookieHeaderFor(jar, "https://sub.example.test/"),
    "",
    "a host-only cookie is not sent to a subdomain",
  );
  const domainJar = normalizeCookieJar([
    {
      name: "shared",
      value: "1",
      domain: ".example.test",
      path: "/",
      hostOnly: false,
    },
  ]);
  assert.equal(
    cookieHeaderFor(domainJar, "https://deep.sub.example.test/"),
    "shared=1",
  );
  assert.equal(cookieHeaderFor(domainJar, "https://notexample.test/"), "");
});

test("path matching follows the directory boundary", () => {
  const paths = normalizeCookieJar([
    { name: "root", value: "1", domain: "example.test", path: "/" },
    { name: "files", value: "2", domain: "example.test", path: "/files" },
  ]);
  assert.equal(
    cookieHeaderFor(paths, "https://example.test/files/x"),
    "files=2; root=1",
    "longer paths are sent first",
  );
  assert.equal(cookieHeaderFor(paths, "https://example.test/filesx"), "root=1");
  assert.equal(
    cookieHeaderFor(paths, "https://example.test/files/deeper/x"),
    "files=2; root=1",
  );
});

test("expired cookies are dropped", () => {
  const expiring = normalizeCookieJar([
    {
      name: "old",
      value: "1",
      domain: "example.test",
      path: "/",
      expirationDate: 1000,
    },
    {
      name: "fresh",
      value: "2",
      domain: "example.test",
      path: "/",
      expirationDate: 4102444800,
    },
  ]);
  assert.equal(
    cookieHeaderFor(expiring, "https://example.test/", 2000 * 1000),
    "fresh=2",
  );
  assert.equal(
    cookieHeaderFor(expiring, "https://example.test/", 4102444800 * 1000),
    "",
  );
});

test("a malformed jar is rejected instead of partly used", () => {
  assert.throws(() => normalizeCookieJar("cookie"), /list/);
  assert.throws(() => normalizeCookieJar([{ name: "a" }]), /Cookie value/);
  assert.throws(
    () =>
      normalizeCookieJar([
        { name: "a", value: "b", domain: "https://example.test" },
      ]),
    /domain/,
  );
  assert.throws(
    () =>
      normalizeCookieJar([
        { name: "a", value: "line\r\nInjected: x", domain: "example.test" },
      ]),
    /invalid data/,
  );
  assert.throws(
    () =>
      normalizeCookieJar([
        { name: "a", value: "b", domain: "example.test", extra: true },
      ]),
    /unsupported field/,
  );
  assert.throws(
    () =>
      normalizeCookieJar([
        { name: "a", value: "b", domain: "example.test", expirationDate: "x" },
      ]),
    /expiry/,
  );
  assert.throws(
    () =>
      normalizeCookieJar(
        Array.from({ length: 201 }, (_, index) => ({
          name: `n${index}`,
          value: "v",
          domain: "example.test",
        })),
      ),
    /too many cookies/,
  );
});

test("an empty jar stays absent and a leading dot is normalised", () => {
  assert.equal(normalizeCookieJar([]), undefined);
  assert.equal(normalizeCookieJar(undefined), undefined);
  const [entry] = normalizeCookieJar([
    { name: "a", value: "b", domain: ".Example.Test", path: "/" },
  ]);
  assert.equal(entry.domain, "example.test");
  assert.equal(entry.hostOnly, true);
  assert.equal(entry.secure, false);
});
