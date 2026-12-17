import React, { useState } from "react";
import useQuickMenu from "./useQuickMenu";
import { LuCheck, LuChevronDown, LuMonitor, LuPalette } from "react-icons/lu";
import { errorMessage } from "../api";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { themes } from "../utils/theme";
import { useI18n } from "../i18n/useI18n";

export default function ThemeSwitcher() {
  const { t } = useI18n();
  const selected = useSettingsStore(
    (state) => state.settings.theme || "nord",
  );
  const save = useSettingsStore((state) => state.save);
  const { open, root, close, onKeyDown, menuId, triggerProps } = useQuickMenu();
  const [busy, setBusy] = useState(false);
  const current = themes.find((theme) => theme.id === selected);
  const choose = async (theme) => {
    setBusy(true);
    try {
      await save("theme", theme);
      close(true);
    } catch (error) {
      useUIStore.getState().notify(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="theme-switcher" ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="theme-quick-button"
        aria-label={`${selected === "system" ? t("common.system") : current?.name || "Obsidian"} · ${t("shell.chooseTheme")}`}
        {...triggerProps}
      >
        <LuPalette />
        <span className="theme-quick-name">
          {selected === "system" ? t("common.system") : current?.name || "Obsidian"}
        </span>
        <LuChevronDown className="theme-chevron" />
      </button>
      {open && (
        <div
          className="theme-quick-menu"
          id={menuId}
          role="menu"
          aria-label={t("shell.chooseTheme")}
        >
          <div className="theme-menu-heading" role="none">
            <span>{t("shell.themeMenu").toUpperCase()}</span>
            <button
              type="button"
              role="menuitem"
              onClick={() => { close(true); useUIStore.getState().setActiveTab("themes"); }}
            >
              {t("shell.viewThemes")}
            </button>
          </div>
          <div className="theme-menu-list" role="none">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selected === "system"}
              disabled={busy}
              onClick={() => choose("system")}
            >
              <span className="theme-system-icon">
                <LuMonitor />
              </span>
              <span>{t("common.system")}</span>
              {selected === "system" && <LuCheck />}
            </button>
            {themes.map((theme) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={selected === theme.id}
                disabled={busy}
                key={theme.id}
                onClick={() => choose(theme.id)}
              >
                <span className="theme-mini-swatches" aria-hidden>
                  {[
                    theme.colors["--bg"],
                    theme.colors["--panel"],
                    theme.colors["--accent"],
                  ].map((color) => (
                    <i key={color} style={{ background: color }} />
                  ))}
                </span>
                <span>{theme.name}</span>
                {selected === theme.id && <LuCheck />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
