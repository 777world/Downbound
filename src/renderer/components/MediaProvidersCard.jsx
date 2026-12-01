import React, { useEffect, useState } from "react";
import { LuRefreshCw, LuGlobe } from "react-icons/lu";
import { SiYoutube, SiTiktok, SiFacebook, SiInstagram, SiReddit, SiPeertube, SiWikimediacommons, SiInternetarchive } from "react-icons/si";
import { api, errorMessage } from "../api";
import { Button, ErrorBanner } from "./ui";
import { useI18n } from "../i18n/useI18n";

const providerNames = {
  tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook",
  youtube: "YouTube", "internet-archive": "Internet Archive",
  peertube: "PeerTube", "wikimedia-commons": "Wikimedia Commons",
  reddit: "Reddit",
};
const providerIcons = {
  youtube: [SiYoutube, "currentColor"], tiktok: [SiTiktok, "currentColor"],
  facebook: [SiFacebook, "currentColor"], instagram: [SiInstagram, "currentColor"],
  reddit: [SiReddit, "currentColor"], peertube: [SiPeertube, "currentColor"],
  "wikimedia-commons": [SiWikimediacommons, "currentColor"],
  "internet-archive": [SiInternetarchive, "currentColor"],
};
const healthStates = new Set([
  "healthy", "not-checked", "temporarily-unavailable", "checked-on-use", "tools-ready", "tools-required", "browser-connected",
  "browser-session-required", "incompatible", "disabled", "unsupported",
]);

export default function MediaProvidersCard() {
  const { t, language } = useI18n();
  const [providers, setProviders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => api.on("browser:changed", () => setRevision(value => value + 1)), []);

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
        const state = provider.readiness?.state || provider.health?.state;
        const health = healthStates.has(state) ? state : "unknown";
        const date = provider.health?.lastCheckedAt ? new Date(provider.health.lastCheckedAt) : null;
        const checked = date && Number.isFinite(date.getTime()) ? date.toLocaleString(language) : "";
        const [BrandIcon, brandColor] = providerIcons[provider.id] || [LuGlobe, "currentColor"];
        return (
          <div className="provider-row" key={provider.id}>
            <span className="provider-brand" style={{ color: brandColor }}><BrandIcon aria-hidden="true" /></span>
            <div className="provider-identity">
              <h3>{providerNames[provider.id] || (provider.id === "universal-public" ? t("providers.name.universal") : provider.id === "public-media" ? t("providers.name.public") : provider.id)}</h3>
              <p>{t("providers.source." + source)} <span aria-hidden="true">·</span> <bdi>{provider.version}</bdi></p>
              {provider.update?.availableVersion &&
                <p>{t("providers.update", {version:provider.update.availableVersion})}</p>}
            </div>
            <div className="provider-health">
              <span className="provider-status" data-health={health}>
                <span aria-hidden="true" className="provider-status-dot" />
                {t("providers.health." + health)}
              </span>
              {checked && provider.health?.state !== "not-checked" && <small>{t("providers.health." + (healthStates.has(provider.health?.state) ? provider.health.state : "unknown"))} · {checked}</small>}
            </div>
          </div>
        );
      })}
      {providers.some(provider => provider.update?.state === "unconfigured") &&
        <p className="provider-notice">{t("providers.updateNote")}</p>}
    </section>
  );
}
