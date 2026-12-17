import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  LuArrowRight,
  LuCheck,
  LuCircleCheck,
  LuCopy,
  LuExternalLink,
  LuFolderOpen,
  LuGlobe,
  LuKeyRound,
  LuRefreshCw,
  LuShieldCheck,
  LuCircleHelp,
  LuChevronRight,
  LuMonitor,
  LuPlug,
  LuSearch,
} from "react-icons/lu";
import { FaChrome, FaFirefoxBrowser, FaOpera, FaEdge, FaYoutube } from "react-icons/fa6";
import { SiBrave, SiVivaldi } from "react-icons/si";
import { HeliumIcon, CometIcon } from "../components/BrowserBrandIcons";
import { api, errorMessage } from "../api";
import {
  Button,
  Dialog,
  ErrorBanner,
  IconButton,
  Select,
} from "../components/ui";
import useUIStore from "../stores/useUIStore";
import useSettingsStore from "../stores/useSettingsStore";
import { useI18n } from "../i18n/useI18n";
const browserIcons = {
  chrome: FaChrome,
  chromium: FaChrome,
  brave: SiBrave,
  firefox: FaFirefoxBrowser,
  vivaldi: SiVivaldi,
  opera: FaOpera,
  edge: FaEdge,
  helium: HeliumIcon,
  comet: CometIcon,
};
export default function BrowserPage({ active = true }) {
  const { t, languages } = useI18n();
  const settings = useSettingsStore((state) => state.settings),
    save = useSettingsStore((state) => state.save);
  const [info, setInfo] = useState(null),
    [selected, setSelected] = useState(null),
    [busy, setBusy] = useState(false),
    [refreshing, setRefreshing] = useState(false),
    [error, setError] = useState(""),
    [prepared, setPrepared] = useState(null),
    [pairing, setPairing] = useState(""),
    [showInstallGuide, setShowInstallGuide] = useState(false);
  const request = useRef(0);
  const manualSelection = useRef(false);
  const refresh = useCallback(async (rescan = false) => {
    const current = ++request.current;
    if (rescan) setRefreshing(true);
    try {
      const status = await api.invoke("browser:status", { rescan, includeNative: false });
      if (current === request.current) setInfo(status);
    } catch (error) {
      if (current === request.current) setError(errorMessage(error));
    } finally {
      if (rescan) setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    let activePage = true;
    api.invoke("browser:status", { overview: true, includeNative: false })
      .then((status) => {
        if (activePage) setInfo((current) => current ?? status);
      })
      .catch(() => { /* The full refresh reports errors. */ });
    const refreshVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refreshVisible();
    const timer = setInterval(refreshVisible, 30000);
    document.addEventListener("visibilitychange", refreshVisible);
    const cleanup = api.on("browser:changed", refreshVisible);
    return () => {
      activePage = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
      cleanup();
    };
  }, [active, refresh]);
  const available = Array.isArray(info?.browsers) ? info.browsers : [];
  const orderedBrowsers = [...available].sort((a, b) => Number(!!b.connected) - Number(!!a.connected) || Number(!!b.installed) - Number(!!a.installed));
  useEffect(() => {
    if (manualSelection.current || !available.length || available.some(item => item.detection === "checking")) return;
    const preferred = available.find(item => item.id === settings.preferredBrowser && (item.installed || item.connected));
    const next = preferred || orderedBrowsers.find(item => item.connected || item.installed) || orderedBrowsers[0];
    setSelected(next?.id || null);
  }, [info, settings.preferredBrowser]);
  const browser = Array.isArray(info?.browsers)
    ? info.browsers.find((item) => item.id === selected)
    : undefined;
  const bridge = info?.websocket || {};
  const Icon = browserIcons[selected] || LuGlobe;
  const packageReady =
    prepared?.browserId === selected || browser?.prepared === true;
  const run = async (action) => {
    setBusy(true);
    setError("");
    try {
      const value = await action();
      await refresh();
      return value === undefined ? true : value;
    } catch (error) {
      setError(errorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const prepare = () =>
    run(async () => {
      const result = await api.invoke("browser:prepare", selected);
      setPrepared(result);
      await save("preferredBrowser", selected);
      useUIStore.getState().notify(t("browser.prepareNotice"));
    });
  const installInBrowser = () =>
    run(async () => {
      const result = await api.invoke("browser:prepare", selected);
      setPrepared(result);
      await save("preferredBrowser", selected);
      const navigation = await api.invoke("browser:open-extensions", selected);
      if (navigation?.navigationConfirmed === false || navigation?.opened === false) {
        setShowInstallGuide(true);
        useUIStore.getState().notify(t("browser.manualExtensionPage", { page: navigation.page || browser?.extensionsPage }));
      }
      useUIStore
        .getState()
        .notify(t("browser.installNextStep", { path: result.path }));
    });
  const openFirefoxAddon = () =>
    run(() => api.invoke("browser:open-store", selected));
  const openHelpVideo = (url) =>
    run(() => api.invoke("app:open-external", url));
  const copy = (text) =>
    navigator.clipboard.writeText(text).then(
      () => useUIStore.getState().notify(t("browser.copied")),
      () => useUIStore.getState().notify(t("browser.clipboardDenied"), "error"),
    );
  const packagePath =
    prepared?.browserId === selected
      ? prepared.path
      : browser?.packagePath || null;
  const openDownloads = () => run(async () => {
    if (!settings.firstRunCompleted) await save("firstRunCompleted", true);
    useUIStore.getState().setActiveTab("all");
  });
  return (
    <div className="page browser-page">
      <h1 className="visually-hidden">{t("browser.title")}</h1>
      <div className="browser-utility-bar">
      <details className="browser-guides" open={!settings.firstRunCompleted}>
        <summary>{t("browser.videoTitle")}</summary>
        <p className="browser-guide-note">{t("browser.videoText")}</p>
        <div className="extension-video-actions">
          <Button variant="ghost" className="youtube-setup" icon={FaYoutube} onClick={() => openHelpVideo("https://www.youtube.com/watch?v=jrJ0kYSQAlk")}>
            {t("browser.videoInstall")}
          </Button>
          <Button variant="ghost" className="youtube-download" icon={FaYoutube} onClick={() => openHelpVideo("https://www.youtube.com/watch?v=lzJW8I6n3Yw&t=26s")}>
            {t("browser.videoDownload")}
          </Button>
        </div>
      </details>
      <div className="workspace-contextbar">
        {!settings.firstRunCompleted && <label className="browser-setup-language">
          <LuGlobe aria-hidden="true" />
          <Select aria-label={t("enhance.language")} value={settings.language || "en"}
            disabled={busy} onChange={event => run(() => save("language", event.target.value))}>
            {languages.map(language => <option key={language.code} value={language.code}>{language.nativeName || language.name}</option>)}
          </Select>
        </label>}
        <Button
          icon={LuRefreshCw}
          busy={refreshing}
          onClick={() => refresh(true)}
        >
          {t("browser.refresh")}
        </Button>
      </div>
      </div>
      {!api.desktop && (
        <div className="notice">
          <LuMonitor />
          <span>{t("browser.previewNotice")}</span>
        </div>
      )}
      {!settings.browserIntegrationEnabled && (
        <div className="notice warning">
          <LuCircleHelp />
          <span>{t("browser.disabledNotice")}</span>
          <Button
            variant="ghost"
            onClick={() => useUIStore.getState().setActiveTab("settings")}
          >
            {t("browser.openSettings")}
          </Button>
        </div>
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {bridge.error && (
        <ErrorBanner>{bridge.error}</ErrorBanner>
      )}
      <div className="browser-workspace">
        <section className="browser-picker">
          <div className="panel-heading">
            <h2>{t("browser.browsers")}</h2>
          </div>
          {info ? (
            orderedBrowsers.map((item) => {
              const BrowserIcon = browserIcons[item.id] || LuGlobe;
              return (
                <button
                  key={item.id}
                  className={`browser-option ${selected === item.id ? "selected" : ""}`}
                  aria-pressed={selected === item.id}
                  disabled={busy}
                  onClick={() => {
                    manualSelection.current = true;
                    setSelected(item.id);
                    setError("");
                    setPrepared(null);
                    setPairing("");
                  }}
                >
                  <span className={`browser-logo ${item.id}`} aria-hidden="true">
                    <BrowserIcon />
                  </span>
                  <div>
                    <strong>{item.name}</strong>
                    <small>
                      {item.connected
                        ? t("browser.connectionVerified")
                        : item.installed
                          ? t("browser.browserDetected")
                          : item.detection === "checking"
                            ? t("browser.checking")
                            : t("browser.notDetected")}
                    </small>
                  </div>
                  {item.connected ? (
                    <LuCircleCheck className="success-text" />
                  ) : selected === item.id ? (
                    <LuChevronRight />
                  ) : null}
                </button>
              );
            })
          ) : (
            <div className="skeleton-stack" aria-label={t("browser.detecting")}>
              {[1, 2, 3, 4, 5, 6, 7].map((key) => (
                <div className="skeleton" key={key} />
              ))}
            </div>
          )}
        </section>
        <section className="browser-setup">
          <div className="browser-setup-heading">
            <span className={`browser-logo large ${selected}`} aria-hidden="true">
              <Icon />
            </span>
            <div>
              <h2>
                {browser?.connected ? browser.name : t("browser.connectTitle", {
                  name: browser?.name || t("browser.connectFallback"),
                })}
              </h2>
              {browser?.connected && <p>{t("browser.connectedVerified")}</p>}
            </div>
          </div>
          {browser?.connected && (
            <Button className="connected-browser-action" icon={LuArrowRight} variant="primary" onClick={openDownloads}>
              {t(settings.firstRunCompleted ? "browser.openDownloads" : "browser.startDownloading")}
            </Button>
          )}
          <details key={selected + String(!!browser?.connected)} className="browser-setup-steps" open={!browser?.connected}>
          <summary>{t("settings.browserSetup")}</summary>
          <div
            className={`setup-step ${browser?.prepared && browser?.directProvisioned ? "done" : ""}`}
          >
            <span className="step-number">
              {browser?.prepared && browser?.directProvisioned ? (
                <LuCheck />
              ) : (
                "1"
              )}
            </span>
            <div className="step-content">
              <h3>{t("browser.step1Title")}</h3>
              <p>{t("browser.step1Text")}</p>
              <div className="step-actions">
                <Button
                  variant={!browser?.installed && !browser?.directProvisioned ? "primary" : "ghost"}
                  icon={LuPlug}
                  busy={busy}
                  disabled={!api.desktop || !settings.browserIntegrationEnabled}
                  onClick={prepare}
                >
                  {browser?.prepared && browser?.directProvisioned
                    ? t("browser.refreshSetup")
                    : t("browser.setupBrowser", {
                        name: browser?.name || t("browser.title"),
                      })}
                </Button>
                <span className="step-result">
                  {browser?.directProvisioned ? (
                    <>
                      <LuCheck />
                      {t("browser.directProvisioned")}
                    </>
                  ) : (
                    t("browser.noAdmin")
                  )}
                </span>
              </div>
              {packagePath && (
                <div className="path-box extension-folder-actions">
                  <code>{packagePath}</code>
                  <IconButton
                    label={t("browser.copyFolder")}
                    onClick={() => copy(packagePath)}
                  >
                    <LuCopy />
                  </IconButton>
                  <IconButton
                    label={t("browser.openFolder")}
                    disabled={!api.desktop || !packageReady}
                    onClick={() =>
                      run(() => api.invoke("browser:open-package", selected))
                    }
                  >
                    <LuFolderOpen />
                  </IconButton>
                  {selected !== "firefox" && (
                    <Button
                      icon={LuCircleHelp}
                      className="install-guide-button"
                      onClick={() => setShowInstallGuide(true)}
                    >
                      {t("browser.installGuide")}
                    </Button>
                  )}
                </div>
              )}
              {prepared?.browserId === selected && prepared.nativeError && (
                <div className="notice warning">
                  <LuCircleHelp />
                  <span>
                    {t("browser.nativeFallbackWarning", {
                      error: prepared.nativeError,
                    })}
                  </span>
                </div>
              )}
            </div>
          </div>
          <div className={`setup-step ${browser?.connected ? "done" : ""}`}>
            <span className="step-number">
              {browser?.connected ? <LuCheck /> : "2"}
            </span>
            <div className="step-content">
              <h3>{t("browser.step2Title")}</h3>
              {selected === "firefox" ? (
                <p>{t("browser.firefoxText")}</p>
              ) : (
                <p>
                  {t("browser.chromiumText", {
                    page: browser?.extensionsPage || "chrome://extensions",
                  })}
                </p>
              )}
              <div className="step-actions">
                <Button
                  variant="ghost"
                  icon={LuCopy}
                  disabled={!browser?.extensionsPage}
                  onClick={() => copy(browser.extensionsPage)}
                >
                  {t("browser.copyExtensionPage")}
                </Button>
                {selected === "firefox" ? (
                  <Button
                    variant="primary"
                    icon={FaFirefoxBrowser}
                    busy={busy}
                    disabled={
                      !api.desktop ||
                      !settings.browserIntegrationEnabled ||
                      !browser?.installed
                    }
                    onClick={openFirefoxAddon}
                  >
                    {t("browser.installFromStore")}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    icon={LuExternalLink}
                    busy={busy}
                    disabled={
                      !api.desktop ||
                      !settings.browserIntegrationEnabled ||
                      !browser?.installed
                    }
                    onClick={installInBrowser}
                  >
                    {t("browser.installExtension")}
                  </Button>
                )}
                {api.desktop && !browser?.installed && (
                  <Button
                    variant="ghost"
                    icon={LuSearch}
                    onClick={() =>
                      run(() => api.invoke("browser:locate", selected))
                    }
                  >
                    {t("browser.locate")}
                  </Button>
                )}
              </div>
            </div>
          </div>
          <div
            className={`setup-step last ${browser?.connected ? "done" : ""}`}
          >
            <span className="step-number">
              {browser?.connected ? <LuCheck /> : "3"}
            </span>
            <div className="step-content">
              <h3>{t("browser.step3Title")}</h3>
              <p>{t("browser.step3Text")}</p>
              <div
                className={`verification ${browser?.connected ? "verified" : ""}`}
              >
                <LuShieldCheck />
                <div>
                  <strong>
                    {browser?.connected
                      ? t("browser.connectedVerified")
                      : t("browser.waitingHandshake")}
                  </strong>
                  <small>
                    {browser?.connected
                      ? t("browser.readySend")
                      : browser?.lastSeen
                        ? t("browser.lastVerified", {
                            date: new Date(browser.lastSeen).toLocaleString(),
                          })
                        : t("browser.unknownState")}
                    {browser?.extensionVersion && ` · v${browser.extensionVersion}`}
                  </small>
                </div>
              </div>
            </div>
          </div>
          </details>
        </section>
      </div>
      <details className="pairing-panel">
        <summary>
          <LuKeyRound />
          <span>{t("browser.altTitle")}</span>
          <LuChevronRight />
        </summary>
        <div>
          <p>{t("browser.detectionNote")}</p>
          <p className="mono">127.0.0.1:{bridge.port ?? "—"}</p>
          <p>{t("browser.altText")}</p>
          {pairing ? (
            <div className="path-box">
              <code className="pairing-secret">{pairing}</code>
              <Button icon={LuCopy} onClick={() => copy(pairing)}>
                {t("browser.copyKey")}
              </Button>
            </div>
          ) : (
            <Button
              icon={LuKeyRound}
              onClick={() =>
                run(async () =>
                  setPairing(await api.invoke("browser:pairing-key", selected)),
                )
              }
            >
              {t("browser.revealKey")}
            </Button>
          )}
          <p className="muted">{t("browser.altNote")}</p>
        </div>
      </details>
      {showInstallGuide && (
        <Dialog
          title={t("browser.installGuide")}
          description={t("browser.installGuideDescription", {
            name: browser?.name || t("browser.connectFallback"),
          })}
          onClose={() => setShowInstallGuide(false)}
        >
          <div className="dialog-body install-guide-body">
            <ol className="install-guide-list">
              <li>
                {t("browser.installStep1", {
                  page: browser?.extensionsPage || "chrome://extensions",
                })}
              </li>
              <li>{t("browser.installStep2")}</li>
              <li>{t("browser.installStep3")}</li>
              <li>{t("browser.installStep4")}</li>
              <li>
                {t("browser.installStep5", { name: browser?.name || selected })}
              </li>
              <li>{t("browser.installStep6")}</li>
              <li>{t("browser.installStep7")}</li>
            </ol>
            <div className="install-guide-notes">
              <p>
                <strong>{t("browser.copyFolder")}</strong>{" "}
                {t("browser.copyFolderHelp")}
              </p>
              <p>
                <strong>{t("browser.openFolder")}</strong>{" "}
                {t("browser.openFolderHelp")}
              </p>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
