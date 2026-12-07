"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ACCEPT_LANGUAGE,
  APP_USER_AGENT,
  acceptLanguageFor,
  browserUserAgent,
  createRequestIdentity,
  identityHeaders,
} = require("./request-identity");

test("the browser identity tracks the supplied Chromium version", () => {
  assert.match(
    browserUserAgent("125.0.6422.60"),
    /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/125\.0\.0\.0 Safari\/537\.36$/,
  );
  // A runtime without a Chromium version keeps a whole, parseable string.
  assert.match(browserUserAgent(undefined), /Chrome\/\d+\.0\.0\.0 Safari/);
  assert.match(
    browserUserAgent("not-a-version"),
    /Chrome\/\d+\.0\.0\.0 Safari/,
  );
});

test("the identity setting switches between browser and application identity", () => {
  const browser = createRequestIdentity({ language: "fr" });
  assert.match(browser.userAgent, /Mozilla\/5\.0/);
  assert.equal(browser.acceptLanguage, ACCEPT_LANGUAGE.fr);
  const application = createRequestIdentity({ identifyAsDownbound: true });
  assert.equal(application.userAgent, APP_USER_AGENT);
  assert.match(application.userAgent, /^Downbound\//);
});

test("every interface language has a stable Accept-Language value", () => {
  for (const [code, value] of Object.entries(ACCEPT_LANGUAGE)) {
    assert.equal(acceptLanguageFor(code), value);
    assert.match(value, /^[a-z]{2}/);
  }
  assert.equal(acceptLanguageFor("unknown"), ACCEPT_LANGUAGE.en);
});

test("identity headers never replace a caller header in any letter case", () => {
  const identity = createRequestIdentity({});
  const merged = {
    ...identityHeaders(
      { "user-agent": "Browser/1", ACCEPT: "text/html" },
      identity,
    ),
  };
  assert.equal(merged["User-Agent"], undefined);
  assert.equal(merged.Accept, undefined);
  assert.equal(merged["Accept-Language"], identity.acceptLanguage);

  const defaults = identityHeaders({}, identity);
  assert.equal(defaults["User-Agent"], identity.userAgent);
  assert.equal(defaults.Accept, "*/*");
});
