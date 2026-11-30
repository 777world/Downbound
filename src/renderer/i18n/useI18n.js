import { useEffect, useMemo, useSyncExternalStore } from "react";
import useSettingsStore from "../stores/useSettingsStore";
import { ensureLocale, subscribeLocale, localeSnapshot, isRtl, languages, translate } from ".";

export function useI18n() {
  const language = useSettingsStore(
    (state) => state.settings.language || "en",
  );
  const catalog = useSyncExternalStore(subscribeLocale, () => localeSnapshot(language));
  useEffect(() => { ensureLocale(language).catch(() => {}); }, [language]);
  return useMemo(
    () => ({
      language,
      languages,
      rtl: isRtl(language),
      t: (key, values) => translate(language, key, values),
    }),
    [language, catalog],
  );
}
