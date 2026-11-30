import { translate as translateText } from "../../shared/translate.mjs";
import en from "../../shared/locales/en.json";
import languages from "../../shared/languages.json";
import { createLocaleResources } from "./locale-resources.mjs";

const locale = createLocaleResources(en, {
  ar: () => import("../../shared/locales/ar.json"),
  fr: () => import("../../shared/locales/fr.json"),
  es: () => import("../../shared/locales/es.json"),
  de: () => import("../../shared/locales/de.json"),
  pt: () => import("../../shared/locales/pt.json"),
  ja: () => import("../../shared/locales/ja.json"),
});
export const ensureLocale = locale.ensure;
export const subscribeLocale = locale.subscribe;
export const localeSnapshot = locale.getSnapshot;
export const translate = (code, key, values) =>
  translateText(locale.resources, code, key, values);
export { languages };
export const isRtl = (code) =>
  languages.find((language) => language.code === code)?.dir === "rtl";
