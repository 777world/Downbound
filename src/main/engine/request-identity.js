"use strict";

// Direct downloads (pasted links, the queue, feeds) otherwise reach a server as
// the application rather than as the browser that produced the link, and many
// sites refuse an unfamiliar client outright. The default identity is therefore
// a desktop Chromium user-agent; a user can still choose to identify as
// Downbound, and browser hand-offs always keep the browser's own headers.
//
// A user-agent alone does not defeat fingerprint-based bot checks. Do not
// describe it as a fix for those sites.
const FALLBACK_CHROMIUM_MAJOR = "142";
const APP_USER_AGENT = `Downbound/${require("../../../package.json").version}`;

const ACCEPT_LANGUAGE = Object.freeze({
  en: "en-US,en;q=0.9",
  ar: "ar,en;q=0.8",
  de: "de-DE,de;q=0.9,en;q=0.8",
  es: "es-ES,es;q=0.9,en;q=0.8",
  fr: "fr-FR,fr;q=0.9,en;q=0.8",
  ja: "ja-JP,ja;q=0.9,en;q=0.8",
  pt: "pt-BR,pt;q=0.9,en;q=0.8",
});

function chromiumMajor(version) {
  const major = /^(\d+)/.exec(String(version || ""))?.[1];
  return major || FALLBACK_CHROMIUM_MAJOR;
}

function browserUserAgent(chromeVersion) {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromiumMajor(chromeVersion)}.0.0.0 Safari/537.36`;
}

function acceptLanguageFor(language) {
  return ACCEPT_LANGUAGE[language] || ACCEPT_LANGUAGE.en;
}

function createRequestIdentity({
  identifyAsDownbound = false,
  language = "en",
  chromeVersion,
} = {}) {
  return Object.freeze({
    identifyAsDownbound: identifyAsDownbound === true,
    acceptLanguage: acceptLanguageFor(language),
    userAgent:
      identifyAsDownbound === true
        ? APP_USER_AGENT
        : browserUserAgent(chromeVersion),
  });
}

const DEFAULT_IDENTITY = createRequestIdentity();

// Headers the browser supplied always win, in any letter case, so a forwarded
// user-agent is never duplicated or replaced.
function identityHeaders(headers, identity = DEFAULT_IDENTITY) {
  const present = new Set(
    Object.keys(headers || {}).map((name) => name.toLowerCase()),
  );
  const defaults = {
    "User-Agent": identity.userAgent,
    Accept: "*/*",
    "Accept-Language": identity.acceptLanguage,
  };
  return Object.fromEntries(
    Object.entries(defaults).filter(
      ([name]) => !present.has(name.toLowerCase()),
    ),
  );
}

module.exports = {
  ACCEPT_LANGUAGE,
  APP_USER_AGENT,
  DEFAULT_IDENTITY,
  acceptLanguageFor,
  browserUserAgent,
  createRequestIdentity,
  identityHeaders,
};
