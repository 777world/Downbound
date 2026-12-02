import React, { useEffect, useRef, useState } from "react";
import { LuDownload, LuRefreshCw, LuX } from "react-icons/lu";
import { api, errorMessage } from "../api";
import { Button, ErrorBanner } from "./ui";
import { useI18n } from "../i18n/useI18n";

function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return "";
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export default function MediaToolsCard({ onInstalled, onBusyChange, autoInstall = false }) {
  const { t } = useI18n();
  const [status, setStatus] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const installedCallback = useRef(onInstalled);
  const busyCallback = useRef(onBusyChange);
  const autoStarted = useRef(false);
  installedCallback.current = onInstalled;
  busyCallback.current = onBusyChange;

  useEffect(() => {
    busyCallback.current?.(busy);
    return () => busyCallback.current?.(false);
  }, [busy]);

  useEffect(() => {
    let active = true;
    api
      .invoke("media:tools-status")
      .then((value) => {
        if (!active) return;
        setStatus(value);
        if (value.installed) installedCallback.current?.(value);
      })
      .catch((cause) => active && setError(errorMessage(cause)));
    const stop = api.on("media:tools-progress", setProgress);
    return () => {
      active = false;
      stop();
    };
  }, []);

  const install = async () => {
    setBusy(true);
    setError("");
    setProgress({ received: 0, total: 0, fraction: null });
    try {
      const value = await api.invoke("media:tools-install");
      setStatus(value);
      setProgress(null);
      installedCallback.current?.(value);
    } catch (cause) {
      setError(errorMessage(cause));
      setProgress(null);
    } finally {
      setBusy(false);
      api
        .invoke("media:tools-status")
        .then(setStatus)
        .catch(() => {});
    }
  };

  const check = async () => {
    setChecking(true);
    setError('');
    try { setStatus(await api.invoke('media:tools-check')); }
    catch (cause) { setError(errorMessage(cause)); await api.invoke('media:tools-status').then(setStatus).catch(()=>{}); }
    finally { setChecking(false); }
  };
  const cancel = async () => {
    await api.invoke("media:tools-cancel").catch(() => {});
  };
  useEffect(() => {
    if (!autoInstall || !status || status.installed || autoStarted.current)
      return;
    autoStarted.current = true;
    void install();
  }, [autoInstall, status]);
  const installed = status?.installed === true;
  const fraction = progress?.fraction;

  return (
    <section
      className="settings-panel media-tools-card"
      aria-labelledby="media-tools-title"
    >
      <div className="settings-section-heading">
        <h2 id="media-tools-title">{t("media.toolsCard.title")}</h2>
        <p>{t("media.toolsCard.description")}</p>
      </div>
      <div className="media-tools-card-content">
        <div>
          <strong>{t("media.toolsCard.ytdlp")}</strong>
          <p role="status">
            {busy
              ? t("media.toolsCard.preparing")
              : installed
              ? status.updateAvailable
                ? (status.available && status.independentUpdates ? t("providers.update", {version:status.availableVersion}) : t("media.toolsCard.repair", { version: status.availableVersion }))
                : t("media.toolsCard.installed", { version: status.version })
              : t("media.toolsCard.missing", {
                  version: status?.availableVersion || "",
                })}
          </p>
          {busy && (
            <div className="media-tools-progress">
              <progress
                max="1"
                {...(Number.isFinite(fraction) ? { value: fraction } : {})}
                aria-label={t("media.toolsCard.progress")}
              />
              <span>
                {progress?.total
                  ? `${formatBytes(progress.received)} / ${formatBytes(progress.total)}`
                  : t("media.toolsCard.preparing")}
              </span>
            </div>
          )}
          {error && <ErrorBanner>{error}</ErrorBanner>}
        </div>
        <div className="media-tools-actions">
          {status?.independentUpdates && api.desktop && !busy && (
            <Button icon={LuRefreshCw} variant="secondary" disabled={checking} onClick={check}>
              {t(checking ? "updates.checking" : "updates.checkButton")}
            </Button>
          )}
          {busy ? (
            <Button icon={LuX} onClick={cancel}>
              {t("common.cancel")}
            </Button>
          ) : (
            <Button
              icon={
                installed && status?.updateAvailable ? LuRefreshCw : LuDownload
              }
              variant={installed ? "secondary" : "primary"}
              disabled={
                !api.desktop ||
                !status || checking ||
                (installed && !status.updateAvailable)
              }
              onClick={install}
            >
              {installed
                ? status.updateAvailable
                  ? t("media.toolsCard.update")
                  : t("media.toolsCard.current")
                : error
                  ? t("media.toolsCard.retry")
                  : t("media.toolsCard.install")}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
