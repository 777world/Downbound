import React, { useState } from "react";
import { api, errorMessage } from "../api";
import { ErrorBanner, Switch } from "./ui";
import useSettingsStore from "../stores/useSettingsStore";
import { useI18n } from "../i18n/useI18n";

export default function SocialMediaAutoDownload() {
  const { t } = useI18n();
  const settings = useSettingsStore((state) => state.settings);
  const save = useSettingsStore((state) => state.save);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const change = async (enabled) => {
    setSaving(true);
    setError("");
    try {
      await save("autoDownloadSocialMedia", enabled);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-panel social-media-auto-download">
      <div className="settings-section-heading">
        <h2>{t("media.autoDownloadSocial.title")}</h2>
        <p>{t("media.autoDownloadSocial.description")}</p>
      </div>
      <div className="setting-row">
        <div>
          <h3>{t("media.autoDownloadSocial.title")}</h3>
          <p>{t("media.autoDownloadSocial.scope")}</p>
        </div>
        <Switch
          label={t("media.autoDownloadSocial.title")}
          checked={settings.autoDownloadSocialMedia === true}
          onChange={change}
          disabled={!api.desktop || saving}
        />
      </div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
    </section>
  );
}
