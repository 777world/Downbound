const languages = require("../shared/languages.json");
const { translate: translateText } = require("../shared/translate.mjs");

const supported = new Set(languages.map(({ code }) => code));
const resources = Object.create(null);

function translate(code, key, values) {
  // English is the shared fallback. Other catalogs are loaded only when
  // selected; the allowlist prevents paths from being supplied by callers.
  const selected = supported.has(code) ? code : "en";
  resources.en ||= require("../shared/locales/en.json");
  if (!resources[selected])
    resources[selected] = require("../shared/locales/" + selected + ".json");
  return translateText(resources, selected, key, values);
}

module.exports = { translate };
