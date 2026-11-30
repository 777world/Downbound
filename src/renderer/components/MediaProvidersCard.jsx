import React, { useEffect, useState } from "react";
import { LuRefreshCw } from "react-icons/lu";
import { api, errorMessage } from "../api";
import { Button, ErrorBanner } from "./ui";
import { useI18n } from "../i18n/useI18n";

const providerNames = {
  tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook",
  youtube: "YouTube", "internet-archive": "Internet Archive",
  peertube: "PeerTube", "wikimedia-commons": "Wikimedia Commons",
  reddit: "Reddit",
};
const healthStates = new Set([
  "healthy", "not-checked", "temporarily-unavailable",
  "browser-session-required", "incompatible", "disabled", "unsupported",
]);

export default function MediaProvidersCard() {
  const { t, language } = useI18n();
  const [providers, setProviders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api.invoke("media:provider-status").then(
      (result) => { if (active) setProviders(Array.isArray(result) ? result : []); },
      (cause) => { if (active) setError(errorMessage(cause)); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision]);

  return (
    <section className="settings-panel provider-panel" aria-busy={loading}>
      <div className="settings-section-heading provider-panel-heading">
        <div>
          <h2>{t("providers.title")}</h2>
          <p>{t("providers.description")}</p>
        </div>
        <Button icon={LuRefreshCw} disabled={loading}
          onClick={() => setRevision(value => value + 1)}>
          {t("providers.refresh")}
        </Button>
      </div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {loading && <p className="provider-notice" role="status">{t("providers.loading")}</p>}
      {!loading && !error && !providers.length &&
        <p className="provider-notice">{t("providers.empty")}</p>}
      {providers.map(provider => {
        const permissions = provider.permissions || [];
        const source = permissions.includes("yt-dlp.subprocess") ? "ytdlp" :
          permissions.includes("browser.active-playback.read") ? "browser" :
          permissions.some(value => value.startsWith("network:")) ? "native" : "other";
        const health = healthStates.has(provider.health?.state) ? provider.health.state : "unknown";
        const date = provider.health?.lastCheckedAt ? new Date(provider.health.lastCheckedAt) : null;
        const checked = date && Number.isFinite(date.getTime()) ? date.toLocaleString(language) : "";
        return (
          <div className="provider-row" key={provider.id}>
            <div className="provider-identity">
              <h3>{providerNames[provider.id] || provider.id}</h3>
              <p>{t("providers.source." + source)} <span aria-hidden="true">·</span> <bdi>{provider.version}</bdi></p>
              {provider.update?.availableVersion &&
                <p>{t("providers.update", {version:provider.update.availableVersion})}</p>}
            </div>
            <div className="provider-health">
              <span className="provider-status" data-health={health}>
                <span aria-hidden="true" className="provider-status-dot" />
                {t("providers.health." + health)}
              </span>
              {checked && <small>{checked}</small>}
            </div>
          </div>
        );
      })}
      {providers.some(provider => provider.update?.state === "unconfigured") &&
        <p className="provider-notice">{t("providers.updateNote")}</p>}
    </section>
  );
}
