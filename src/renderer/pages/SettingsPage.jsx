import ExperienceSettings from "../components/ExperienceSettings";
import SupportSettings from "../components/SupportSettings";
import WorkspaceTools from "../components/WorkspaceTools";
import TorrentFeedsCard from "../components/TorrentFeedsCard";
import DnsSettingsCard from "../components/DnsSettingsCard";
import DebridCard from "../components/DebridCard";
import PhonePairingCard from "../components/PhonePairingCard";
import VpnKillSwitchCard from "../components/VpnKillSwitchCard";
import React, { useEffect, useRef, useState } from "react";
import {
  LuArrowDownToLine,
  LuFolderOpen,
  LuGlobe,
  LuShield,
  LuSlidersHorizontal,
  LuCheck,
  LuRotateCcw,
  LuExternalLink,
  LuCircleHelp,
  LuMonitor,
  LuPalette,
  LuRefreshCw,
  LuFilm,
  LuSearch,
} from "react-icons/lu";
import { api, errorMessage } from "../api";
import {
  Button,
  ConfirmDialog,
  ErrorBanner,
  Select,
  Switch,
} from "../components/ui";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { useI18n } from "../i18n/useI18n";
import { playCompletionSound } from "../utils/completion-sounds";
import MediaToolsCard from "../components/MediaToolsCard";
import MediaProvidersCard from "../components/MediaProvidersCard";
import { findSettings } from "../utils/settings-search.mjs";
import searchEntries from "../utils/settings-search-index.json";
function NumberControl({ value, onChange, min, max, label, suffix, disabled }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(String(value ?? ""));
  useEffect(() => setDraft(String(value ?? "")), [value]);
  const commit = () => {
    const number = Number(draft);
    if (
      draft.trim() &&
      Number.isInteger(number) &&
      number >= min &&
      number <= max
    ) {
      if (number !== value) onChange(number);
    } else {
      setDraft(String(value));
      useUIStore
        .getState()
        .notify(t("settings.numberRange", { label, min, max }), "error");
    }
  };
  return (
    <div className="number-control">
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step="1"
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      {suffix && <span>{suffix}</span>}
    </div>
  );
}
function ScheduleTime({ value, label, disabled, onChange }) {
  const minutes = Number.isInteger(value) ? value : 0;
  const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return (
    <input
      type="time"
      aria-label={label}
      value={time}
      disabled={disabled}
      onChange={(event) => {
        const match = /^(\d{2}):(\d{2})$/.exec(event.target.value);
        if (match) onChange(Number(match[1]) * 60 + Number(match[2]));
      }}
    />
  );
}
function VolumeControl({ value, disabled, onCommit, label }) {
  const currentValue = Number(value ?? 50);
  const [draft, setDraft] = useState(currentValue);
  const dragging = useRef(false);
  const committed = useRef(currentValue);
  useEffect(() => {
    if (!dragging.current) setDraft(currentValue);
    committed.current = currentValue;
  }, [currentValue]);
  const commit = (nextValue = draft) => {
    dragging.current = false;
    if (nextValue !== committed.current) {
      committed.current = nextValue;
      onCommit(nextValue);
    }
  };
  return (
    <div className="volume-control">
      <input
        aria-label={label}
        aria-valuetext={`${draft}%`}
        type="range"
        min="0"
        max="100"
        step="1"
        value={draft}
        disabled={disabled}
        onPointerDown={() => {
          dragging.current = true;
        }}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={(event) => commit(Number(event.currentTarget.value))}
        onPointerCancel={(event) => commit(Number(event.currentTarget.value))}
        onKeyUp={(event) => {
          if (
            [
              "ArrowLeft",
              "ArrowRight",
              "ArrowUp",
              "ArrowDown",
              "Home",
              "End",
              "PageUp",
              "PageDown",
            ].includes(event.key)
          ) {
            commit(Number(event.currentTarget.value));
          }
        }}
        onBlur={(event) => commit(Number(event.currentTarget.value))}
      />
      <output>{draft}%</output>
    </div>
  );
}
function SettingRow({
  searchId,
  title,
  description,
  children,
  disabled = false,
  tooltip,
}) {
  return (
    <div className={`setting-row ${disabled ? "unavailable" : ""}`} data-setting-target={searchId} tabIndex={searchId ? -1 : undefined}>
      <div>
        <h3 title={tooltip}>{title}</h3>
        <p>{description}</p>
      </div>
      <div className="setting-control">
        {React.isValidElement(children) && children.type === Switch
          ? React.cloneElement(children, { label: title })
          : children}
      </div>
    </div>
  );
}
export default function SettingsPage({
  capabilities,
  version,
  onToolsChanged,
}) {
  const { t } = useI18n();
  const settings = useSettingsStore((state) => state.settings),
    save = useSettingsStore((state) => state.save);
  const [section, setSection] = useState("downloads"),
    [saving, setSaving] = useState(""),
    [saved, setSaved] = useState(false),
    [error, setError] = useState(""),
    [reset, setReset] = useState(false),
    [cleanupStatus, setCleanupStatus] = useState(""),
    [updateStatus, setUpdateStatus] = useState("idle");
  const [search, setSearch] = useState("");
  const [destination, setDestination] = useState(null);
  const pageRef = useRef(null);
  const results = search.trim() ? findSettings(searchEntries.filter(entry => entry.requires !== "updates" || capabilities.updates), search, t) : [];
  const openResult = (entry) => {
    setSection(entry.section);
    setSearch("");
    setDestination({id: entry.requires === "adaptive" && !settings.adaptiveSpeedLimit ? "settings.adaptive.title" : entry.id});
  };
  useEffect(() => {
    if (!destination) return;
    const target = [...(pageRef.current?.querySelectorAll("[data-setting-target]") || [])].find(node => node.dataset.settingTarget === destination.id);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "instant" });
    }
    setDestination(null);
  }, [destination, section]);
  const checkUpdates = async () => {
    setUpdateStatus("checking");
    try {
      const result = await api.invoke("updates:check");
      setUpdateStatus(result?.status || "unavailable");
    } catch {
      setUpdateStatus("unavailable");
    }
  };
  const persist = async (key, value) => {
    setSaving(key);
    setSaved(false);
    setError("");
    try {
      await save(key, value);
      setSaved(true);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSaving("");
    }
  };
  const toggle = (key, disabled = false, label = key) => (
    <Switch
      label={label}
      checked={!!settings[key]}
      onChange={(value) => persist(key, value)}
      disabled={!!saving || disabled}
    />
  );
  const speed = (key, label) => (
    <NumberControl
      label={label}
      value={Math.round((settings[key] || 0) / 1024)}
      min={0}
      max={1024 ** 3}
      suffix="KB/s"
      disabled={!!saving}
      onChange={(value) => persist(key, value * 1024)}
    />
  );
  const number = (key, label, min, max, suffix) => (
    <NumberControl
      label={label}
      value={settings[key]}
      min={min}
      max={max}
      suffix={suffix}
      disabled={!!saving}
      onChange={(value) => persist(key, value)}
    />
  );
  return (
    <div className="page settings-page" ref={pageRef}>
      <h1 className="visually-hidden">{t("settings.title")}</h1>
      <div className="settings-commandbar">
        <span className="save-indicator">
          {saving ? (
            t("settings.saving")
          ) : saved ? (
            <>
              <LuCheck />
              {t("settings.saved")}
            </>
          ) : (
            t("settings.stored")
          )}
        </span>
      <div className="settings-search">
        <div className="settings-search-field">
          <LuSearch aria-hidden="true" />
          <input type="search" aria-label={t("settings.search.input")} placeholder={t("settings.search.input")} maxLength={120} value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setSearch(""); } else if (e.key === "Enter" && results.length) { e.preventDefault(); openResult(results[0]); } }} />
        </div>
        {search.trim() && <div className="settings-search-results" aria-label={t("settings.search.results")}>
          <p role="status">{results.length ? t("settings.search.results") : t("settings.search.empty")}</p>
          {results.map(entry => <button type="button" className="settings-search-result" key={entry.id} onClick={() => openResult(entry)}><span>{entry.title}</span><small>{entry.category}</small></button>)}
        </div>}
      </div>
      </div>
      <div className="precision-settings-workspace">
      <nav className="settings-tabs" aria-label={t("settings.categories")}>
        {[
          ["downloads", LuArrowDownToLine, t("settings.tab.downloads")],
          ["storage", LuFolderOpen, t("settings.tab.storage")],
          ["network", LuShield, t("settings.tab.network")],
          ["browser", LuGlobe, t("settings.tab.browser")],
          ["media", LuFilm, t("settings.tab.media")],
          ["application", LuSlidersHorizontal, t("settings.tab.application")],
          ["support", LuCircleHelp, t("settings.tab.support")],
        ].map(([key, Icon, label]) => (
          <button
            key={key}
            aria-current={section === key ? "page" : undefined}
            className={section === key ? "selected" : ""}
            onClick={() => { setSearch(""); setSection(key); }}
          >
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="precision-settings-content">
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {section === "downloads" && (
        <>
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("settings.transfer.title")}</h2>
              <p>{t("settings.transfer.description")}</p>
            </div>
            <SettingRow searchId="settings.autoStart.title"
              title={t("settings.autoStart.title")}
              description={t("settings.autoStart.description")}
            >
              {toggle("autoStartDownloads")}
            </SettingRow>
            <SettingRow searchId="settings.clipboardMonitor.title"
              title={t("settings.clipboardMonitor.title")}
              description={t("settings.clipboardMonitor.description")}
            >
              {toggle("clipboardMonitoring")}
            </SettingRow>
            <SettingRow searchId="settings.browserIdentity.title"
              title={t("settings.browserIdentity.title")}
              description={t("settings.browserIdentity.description")}
            >
              {toggle("identifyAsDownbound")}
            </SettingRow>
            <SettingRow searchId="settings.certificateTrust.title"
              title={t("settings.certificateTrust.title")}
              description={t("settings.certificateTrust.description")}
            >
              {toggle("trustSystemCertificates")}
            </SettingRow>
            <SettingRow searchId="settings.maxDownloads.title"
              title={t("settings.maxDownloads.title")}
              description={t("settings.maxDownloads.description")}
            >
              {number(
                "maxConcurrentDownloads",
                t("settings.maxDownloads.title"),
                1,
                12,
              )}
            </SettingRow>
            <SettingRow searchId="settings.connections.title"
              title={t("settings.connections.title")}
              description={t("settings.connections.description")}
            >
              <Select
                aria-label={t("settings.connections.title")}
                value={settings.maxConnectionsPerDownload}
                disabled={!!saving}
                onChange={(event) =>
                  persist(
                    "maxConnectionsPerDownload",
                    Number(event.target.value),
                  )
                }
              >
                {[1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 64].map((value) => (
                  <option key={value} value={value}>
                    {value === 1
                      ? t("settings.connections.one")
                      : t("settings.connections.many", { count: value })}
                  </option>
                ))}
              </Select>
            </SettingRow>
            <SettingRow searchId="settings.torrentTransport.title"
              title={t("settings.torrentTransport.title")}
              description={t("settings.torrentTransport.description")}
            >
              <Select
                aria-label={t("settings.torrentTransport.title")}
                value={settings.torrentTransport || "tcp"}
                disabled={!!saving}
                onChange={(event) => persist("torrentTransport", event.target.value)}
              >
                <option value="tcp">{t("settings.torrentTransport.tcp")}</option>
                <option value="utp">{t("settings.torrentTransport.utp")}</option>
              </Select>
            </SettingRow>
            <SettingRow searchId="settings.resume.title"
              title={t("settings.resume.title")}
              description={t("settings.resume.description")}
            >
              {toggle("resumeOnStartup")}
            </SettingRow>
          </section>
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("settings.schedule.title")}</h2>
              <p>{t("settings.schedule.description")}</p>
            </div>
            <SettingRow searchId="settings.schedule.only.title"
              title={t("settings.schedule.only.title")}
              description={t("settings.schedule.only.description")}
            >
              {toggle("scheduleEnabled")}
            </SettingRow>
            {capabilities?.scheduledWake && (
              <SettingRow searchId="settings.schedule.wake.title"
                title={t("settings.schedule.wake.title")}
                description={t("settings.schedule.wake.description")}
              >
                {toggle(
                  "scheduleWakeEnabled",
                  !settings.scheduleEnabled,
                  t("settings.schedule.wake.title"),
                )}
              </SettingRow>
            )}
            <SettingRow searchId="settings.startTime.title"
              title={t("settings.startTime.title")}
              description={t("settings.startTime.description")}
            >
              <ScheduleTime
                label={t("settings.startTime.label")}
                value={settings.scheduleStartMinute}
                disabled={!!saving || !settings.scheduleEnabled}
                onChange={(value) => persist("scheduleStartMinute", value)}
              />
            </SettingRow>
            <SettingRow searchId="settings.endTime.title"
              title={t("settings.endTime.title")}
              description={t("settings.endTime.description")}
            >
              <ScheduleTime
                label={t("settings.endTime.label")}
                value={settings.scheduleEndMinute}
                disabled={!!saving || !settings.scheduleEnabled}
                onChange={(value) => persist("scheduleEndMinute", value)}
              />
            </SettingRow>
          </section>
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("settings.bandwidth.title")}</h2>
              <p>{t("settings.bandwidth.description")}</p>
            </div>
            <SettingRow searchId="settings.speed.title"
              title={t("settings.speed.title")}
              description={t("settings.speed.description")}
            >
              <NumberControl
                label={t("settings.speed.title")}
                min={0}
                max={1048576}
                suffix="KB/s"
                value={Math.round((settings.speedLimit || 0) / 1024)}
                disabled={!!saving}
                onChange={(value) => persist("speedLimit", value * 1024)}
              />
            </SettingRow>
            <SettingRow searchId="settings.timeout.title"
              title={t("settings.timeout.title")}
              description={t("settings.timeout.description")}
            >
              {number(
                "requestTimeoutSeconds",
                t("settings.timeout.title"),
                5,
                300,
                "sec",
              )}
            </SettingRow>
            <SettingRow searchId="settings.adaptive.title"
              title={t("settings.adaptive.title")}
              description={t("settings.adaptive.description")}
            >
              {toggle("adaptiveSpeedLimit")}
            </SettingRow>
            {settings.adaptiveSpeedLimit && (
              <>
                <SettingRow searchId="settings.adaptive.active"
                  title={t("settings.adaptive.active")}
                  description={t("settings.adaptive.unlimited")}
                >
                  {speed("activeSpeedLimit", t("settings.adaptive.active"))}
                </SettingRow>
                <SettingRow searchId="settings.adaptive.idle"
                  title={t("settings.adaptive.idle")}
                  description={t("settings.adaptive.unlimited")}
                >
                  {speed("idleSpeedLimit", t("settings.adaptive.idle"))}
                </SettingRow>
                <SettingRow searchId="settings.adaptive.threshold"
                  title={t("settings.adaptive.threshold")}
                  description={t("settings.adaptive.thresholdNote")}
                >
                  {number(
                    "idleAfterSeconds",
                    t("settings.adaptive.threshold"),
                    15,
                    3600,
                    t("settings.seconds"),
                  )}
                </SettingRow>
              </>
            )}
            <SettingRow searchId="settings.retries.title"
              title={t("settings.retries.title")}
              description={t("settings.retries.description")}
            >
              {number(
                "retryAttempts",
                t("settings.retries.title"),
                0,
                5,
                t("settings.tries"),
              )}
            </SettingRow>
            <SettingRow searchId="settings.retryDelay.title"
              title={t("settings.retryDelay.title")}
              description={t("settings.retryDelay.description")}
            >
              {number(
                "retryDelaySeconds",
                t("settings.retryDelay.title"),
                1,
                120,
                t("settings.seconds"),
              )}
            </SettingRow>
          </section>
          <TorrentFeedsCard />
        </>
      )}
      {section === "network" && (
        <>
          <DnsSettingsCard servers={settings.customDnsServers} disabled={!!saving} onSave={value=>persist("customDnsServers",value)} />
          <VpnKillSwitchCard />
        </>
      )}
      {section === "storage" && (
        <section className="settings-panel">
          <div className="settings-section-heading">
            <h2>{t("settings.storage.title")}</h2>
            <p>{t("settings.storage.description")}</p>
          </div>
          <SettingRow searchId="settings.folder.title"
            title={t("settings.folder.title")}
            description={
              settings.defaultDownloadPath || t("settings.folder.choose")
            }
          >
            <Button
              icon={LuFolderOpen}
              disabled={!capabilities.dialogs}
              busy={saving === "defaultDownloadPath"}
              onClick={async () => {
                try {
                  const folder = await api.invoke("dialog:select-folder");
                  if (folder) persist("defaultDownloadPath", folder);
                } catch (error) {
                  setError(errorMessage(error));
                }
              }}
            >
              {t("settings.chooseFolder")}
            </Button>
          </SettingRow>
          {!capabilities.dialogs && (
            <div className="setting-preview-path">
              <label htmlFor="preview-path">{t("settings.sandboxPath")}</label>
              <input
                id="preview-path"
                key={settings.defaultDownloadPath}
                defaultValue={settings.defaultDownloadPath}
                onBlur={(event) => {
                  if (event.target.value !== settings.defaultDownloadPath)
                    persist("defaultDownloadPath", event.target.value);
                }}
              />
              <small>{t("settings.sandboxNote")}</small>
            </div>
          )}
          <SettingRow searchId="settings.organize.title"
            title={t("settings.organize.title")}
            description={t("settings.organize.description")}
          >
            {toggle("organizeByType")}
          </SettingRow>
          <SettingRow searchId="settings.temp.title"
            title={t("settings.temp.title")}
            description={cleanupStatus || t("settings.temp.description")}
          >
            <Button
              disabled={!api.desktop || !!saving}
              busy={saving === "clearTemp"}
              onClick={async () => {
                setSaving("clearTemp");
                setCleanupStatus("");
                setError("");
                try {
                  const result = await api.invoke("storage:clear-temp");
                  const count =
                    result.workFolders +
                    result.publishingFiles +
                    result.metadataFolders;
                  setCleanupStatus(
                    t(count ? "settings.temp.removed" : "settings.temp.empty", {
                      count,
                    }),
                  );
                } catch (error) {
                  setError(errorMessage(error));
                } finally {
                  setSaving("");
                }
              }}
            >
              {t("settings.temp.clear")}
            </Button>
          </SettingRow>
          <SettingRow searchId="settings.data.title"
            title={t("settings.data.title")}
            description={t("settings.data.description")}
          >
            <Button
              icon={LuExternalLink}
              disabled={!api.desktop}
              onClick={() =>
                api
                  .invoke("app:open-data-folder")
                  .catch((error) => setError(errorMessage(error)))
              }
            >
              {t("settings.openData")}
            </Button>
          </SettingRow>
          <div className="settings-note">
            <LuCircleHelp />
            <span>{t("settings.storageNote")}</span>
          </div>
        </section>
      )}
      {section === "browser" && (
        <section className="settings-panel">
          <div className="settings-section-heading">
            <h2>{t("settings.browser.title")}</h2>
          </div>
          <SettingRow searchId="settings.browserIntegration.title"
            title={t("settings.browserIntegration.title")}
            description={t("settings.browserIntegration.description")}
          >
            {toggle("browserIntegrationEnabled")}
          </SettingRow>
          <SettingRow searchId="settings.manageBrowsers.title"
            title={t("settings.manageBrowsers.title")}
            description={t("settings.manageBrowsers.description")}
          >
            <Button
              icon={LuGlobe}
              onClick={() => useUIStore.getState().setActiveTab("browser")}
            >
              {t("settings.browserSetup")}
            </Button>
          </SettingRow>
        </section>
      )}
      {section === "media" && (
        <>
          <MediaToolsCard onInstalled={onToolsChanged} />
          <MediaProvidersCard />
          <DebridCard />
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("settings.mediaIntegration.title")}</h2>
              <p>{t("settings.mediaIntegration.description")}</p>
            </div>
            <SettingRow searchId="settings.mediaIntegration.title"
              title={t("settings.mediaIntegration.title")}
              description={t("settings.mediaIntegration.description")}
            >
              {toggle("mediaIntegration")}
            </SettingRow>
          </section>
        </>
      )}
      {section === "application" && (
        <>
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("settings.appearance.title")}</h2>
              <p>{t("settings.appearance.description")}</p>
            </div>
            <SettingRow searchId="settings.theme.title"
              title={t("settings.theme.title")}
              description={t("settings.theme.description")}
            >
              <Button
                icon={LuPalette}
                onClick={() => useUIStore.getState().setActiveTab("themes")}
              >
                {t("settings.openThemes")}
              </Button>
            </SettingRow>
            <SettingRow searchId="interface.title"
              title={t("interface.title")}
              description={t("interface.description")}
            >
              <Select
                aria-label={t("interface.title")}
                value={settings.interfaceSize || "classic"}
                disabled={!!saving}
                onChange={(event) =>
                  persist("interfaceSize", event.target.value)
                }
              >
                <option value="minimal">{t("interface.minimal")}</option>
                <option value="dense">{t("interface.dense")}</option>
                <option value="compact">{t("interface.compact")}</option>
                <option value="classic">{t("interface.classic")}</option>
                <option value="comfortable">
                  {t("interface.comfortable")}
                </option>
              </Select>
            </SettingRow>
            <SettingRow
              title="Typeface"
              description="Choose the font used throughout Downbound."
            >
              <Select
                aria-label="Interface typeface"
                value={settings.interfaceFont || "inter"}
                disabled={!!saving}
                onChange={(event) =>
                  persist("interfaceFont", event.target.value)
                }
              >
                <option value="inter">Inter · Clean modern</option>
                <option value="system">System · Native</option>
                <option value="segoe">Segoe UI · Windows</option>
              </Select>
            </SettingRow>
            <SettingRow searchId="settings.compact.title"
              title={t("settings.compact.title")}
              description={t("settings.compact.description")}
            >
              {toggle("compactList")}
            </SettingRow>
            <SettingRow searchId="settings.animations.title"
              title={t("settings.animations.title")}
              description={t("settings.animations.description")}
            >
              <Select
                aria-label={t("settings.animations.title")}
                value={settings.animationMode || "standard"}
                disabled={!!saving}
                onChange={(event) =>
                  persist("animationMode", event.target.value)
                }
              >
                <option value="standard">
                  {t("settings.animations.standard")}
                </option>
                <option value="expressive">
                  {t("settings.animations.expressive")}
                </option>
                <option value="reduced">
                  {t("settings.animations.reduced")}
                </option>
                <option value="disabled">
                  {t("settings.animations.disabled")}
                </option>
              </Select>
            </SettingRow>
          </section>
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("settings.startup.title")}</h2>
              <p>{t("settings.startup.description")}</p>
            </div>
            {capabilities.updates && (
              <SettingRow searchId="updates.settingsTitle"
                title={t("updates.settingsTitle")}
                description={t("updates.settingsDescription")}
              >
                <div className="update-check-control">
                  <Button
                    icon={LuRefreshCw}
                    busy={updateStatus === "checking"}
                    onClick={checkUpdates}
                  >
                    {t("updates.checkButton")}
                  </Button>
                  {updateStatus !== "idle" && updateStatus !== "checking" && (
                    <span className="update-check-result" role="status">
                      {updateStatus === "current"
                        ? t("updates.current")
                        : updateStatus === "available"
                          ? t("updates.availableSetting")
                          : t("updates.unavailable")}
                    </span>
                  )}
                </div>
              </SettingRow>
            )}
            <SettingRow searchId="settings.tray.title"
              title={t("settings.tray.title")} description={t("settings.tray.description")}>
              {toggle("closeToTray")}
            </SettingRow>
          </section>
          <section className="settings-panel">
            <div className="settings-section-heading">
              <h2>{t("notifications.title")}</h2>
              <p>{t("notifications.description")}</p>
            </div>
            <SettingRow searchId="settings.completionSound.title"
              title={t("settings.completionSound.title")}
              description={t("settings.completionSound.description")}
            >
              {toggle("completionSound")}
            </SettingRow>
            <SettingRow searchId="settings.completionSound.style"
              title={t("settings.completionSound.style")}
              description={t("settings.completionSound.styleDescription")}
              disabled={!!saving}
            >
              <Select
                aria-label={t("settings.completionSound.style")}
                value={settings.completionSoundStyle || "classic"}
                disabled={!!saving}
                onChange={(event) =>
                  persist("completionSoundStyle", event.target.value)
                }
              >
                {["classic", "gentle", "bright", "double"].map((style) => (
                  <option key={style} value={style}>
                    {t(`settings.completionSound.style.${style}`)}
                  </option>
                ))}
              </Select>
            </SettingRow>
            <SettingRow searchId="settings.completionSound.volume"
              title={t("settings.completionSound.volume")}
              description={t("settings.completionSound.volumeDescription")}
            >
              <VolumeControl
                label={t("settings.completionSound.volume")}
                value={settings.completionSoundVolume}
                disabled={!!saving}
                onCommit={(value) => persist("completionSoundVolume", value)}
              />
            </SettingRow>
            <SettingRow searchId="settings.completionSound.preview"
              title={t("settings.completionSound.preview")}
              description={t("settings.completionSound.previewDescription")}
            >
              <Button
                onClick={() => {
                  try {
                    playCompletionSound(
                      settings.completionSoundStyle || "classic",
                      settings.completionSoundVolume,
                    );
                  } catch {
                    /* optional preview */
                  }
                }}
              >
                {t("settings.completionSound.play")}
              </Button>
            </SettingRow>
            <SettingRow searchId="settings.notifications.title"
              title={t("settings.notifications.title")}
              description={t("settings.notifications.description")}
            >
              {toggle("notifications")}
            </SettingRow>
          </section>
          <section className="settings-panel">
            <div className="settings-section-heading"><h2>{t("settings.launch.title")}</h2><p>{t("settings.launch.description")}</p></div>
            <SettingRow searchId="settings.launch.title"
              title={t("settings.launch.title")}
              description={
                capabilities.login
                  ? t("settings.launch.description")
                  : t("settings.launch.installed")
              }
              disabled={!capabilities.login}
            >
              <Switch
                label={t("settings.launch.title")}
                checked={!!settings.launchAtLogin}
                disabled={!capabilities.login || !!saving}
                onChange={(value) => persist("launchAtLogin", value)}
              />
            </SettingRow>
            <SettingRow searchId="settings.minimized.title"
              title={t("settings.minimized.title")}
              description={t("settings.minimized.description")}
            >
              {toggle("startMinimized")}
            </SettingRow>
          </section>
        </>
      )}
      {section === "storage" && (
        <WorkspaceTools key="folders" section="storage" />
      )}
      {section === "application" && (
        <>
          <ExperienceSettings />
          <PhonePairingCard />
          <WorkspaceTools key="preferences" section="application" />
        </>
      )}
      {section === "support" && <SupportSettings />}
      <div className="settings-bottom">
        <div className="about-app">
          <div className="about-brand">
            <span className="brand-mark" aria-hidden="true" />
            <span
              className="brand-wordmark"
              role="img"
              aria-label="Downbound"
            />
            <span className="about-version">{version}</span>
          </div>
          <small>{t("settings.tagline")}</small>
        </div>
        <Button
          variant="ghost"
          icon={LuRotateCcw}
          onClick={() => setReset(true)}
        >
          {t("settings.reset")}
        </Button>
      </div>
      </div>
      </div>
      {reset && (
        <ConfirmDialog
          title={t("settings.resetTitle")}
          description={t("settings.resetDescription")}
          label={t("settings.reset")}
          onClose={() => setReset(false)}
          onConfirm={async () => {
            const values = await api.invoke("settings:reset");
            useSettingsStore.getState().setSettings(values);
            setSaved(true);
          }}
        />
      )}
    </div>
  );
}
