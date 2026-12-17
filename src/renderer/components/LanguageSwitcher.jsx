import React, { useState } from "react";
import useQuickMenu from "./useQuickMenu";
import { LuCheck, LuChevronDown, LuLanguages } from "react-icons/lu";
import { errorMessage } from "../api";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { languages } from "../i18n";
import { useI18n } from "../i18n/useI18n";

export default function LanguageSwitcher() {
  const { t, language } = useI18n();
  const save = useSettingsStore((state) => state.save);
  const { open, root, close, onKeyDown, menuId, triggerProps } = useQuickMenu();
  const [busy, setBusy] = useState(false);
  const current = languages.find((item) => item.code === language);

  const choose = async (code) => {
    setBusy(true);
    try {
      await save("language", code);
      close(true);
    } catch (error) {
      useUIStore.getState().notify(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="theme-switcher language-switcher" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="theme-quick-button"
        aria-label={`${current?.label || "EN"}: ${t("shell.chooseLanguage")}. ${current?.name || "English"}`}
        {...triggerProps}
      >
        <LuLanguages />
        <span className="theme-quick-name">{current?.label || "EN"}</span>
        <LuChevronDown className="theme-chevron" />
      </button>
      {open && (
        <div
          className="theme-quick-menu language-quick-menu"
          id={menuId}
          role="menu"
          aria-label={t("shell.languageMenu")}
        >
          <div className="theme-menu-heading" role="none">
            <span>{t("shell.languageMenu").toUpperCase()}</span>
          </div>
          <div className="theme-menu-list" role="none">
            {languages.map((item) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={language === item.code}
                disabled={busy}
                key={item.code}
                onClick={() => choose(item.code)}
              >
                <span className="language-code">{item.label}</span>
                <span className="language-name">{item.name}</span>
                {language === item.code && <LuCheck />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
