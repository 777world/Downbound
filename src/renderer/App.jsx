import ShortcutsDialog from "./components/ShortcutsDialog";
import { binding, shortcutAction } from "./utils/shortcuts.mjs";
import QueueActionBar from "./components/QueueActionBar";
import WelcomeSetup from "./components/WelcomeSetup";
import useSmartPaste from "./hooks/useSmartPaste";
import React, { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  LuArrowDownToLine,
  LuArrowDown,
  LuArrowUp,
  LuActivity,
  LuCircleCheck,
  LuPause,
  LuCircleAlert,
  LuFilm,
  LuMagnet,
  LuGlobe,
  LuSettings2,
  LuPalette,
  LuMinus,
  LuSquare,
  LuCopy,
  LuX,
  LuPlus,
  LuFolderOpen,
  LuChevronRight,
  LuLink,
  LuPanelLeftClose,
  LuPanelLeftOpen,
  LuMonitor,
  LuWifiOff,
  LuLoaderCircle,
  LuRefreshCw,
  LuZap,
} from "react-icons/lu";
import { api, errorMessage } from "./api";
import { useIPC } from "./hooks/useIPC";
import useDownloadStore from "./stores/useDownloadStore";
import { mergeLiveProgress } from "./stores/download-snapshot.mjs";
import useSettingsStore from "./stores/useSettingsStore";
import useUIStore from "./stores/useUIStore";
import DownloadsPage from "./pages/DownloadsPage";




import ThemeSwitcher from "./components/ThemeSwitcher";
import LanguageSwitcher from "./components/LanguageSwitcher";
import InterfaceSizeSwitcher from "./components/InterfaceSizeSwitcher";
import { useI18n } from "./i18n/useI18n";
import { ensureLocale } from "./i18n";
import {
  SiBrave,
  SiFirefoxbrowser,
  SiGooglechrome,
  SiOpera,
  SiVivaldi,
} from "react-icons/si";
import { FaEdge } from "react-icons/fa";
import { HeliumIcon, CometIcon } from "./components/BrowserBrandIcons";
import chromiumLogo from "./assets/browser-icons/chromium.png";
import { applyTheme } from "./utils/theme";
import AddDownloadDialog from "./components/AddDownloadDialog";
import BatchAddDialog from "./components/BatchAddDialog";
import { BATCH_LIMIT, classifyLink, intakeLines, openLinkIntake } from "./utils/link-intake.mjs";
import DownloadDetails from "./components/DownloadDetails";
import { TransferInspector, PulseController, QuickLook, togglePulse } from "./components/ExperiencePanels";
import { Button, IconButton, Toasts } from "./components/ui";
import { active, bytes } from "./utils/format";
import { isTorrentAddress } from "./utils/torrent-file-action.mjs";
import { startupTab, shellBootstrap } from "./utils/startup-route.mjs";
import ErrorBoundary from "./components/ErrorBoundary";
const MediaPage = React.lazy(() => import("./pages/MediaPage"));
const BrowserPage = React.lazy(() => import("./pages/BrowserPage"));
const SettingsPage = React.lazy(() => import("./pages/SettingsPage"));
const ThemesPage = React.lazy(() => import("./pages/ThemesPage"));
const LocalCommandDialog = React.lazy(() => import("./components/LocalCommandDialog"));
function DeferredPage({ children }) {
  const { t } = useI18n();
  return <ErrorBoundary><React.Suspense fallback={<div className="deferred-page" role="status"><LuLoaderCircle className="spin" aria-hidden />{t("shell.opening")}</div>}>{children}</React.Suspense></ErrorBoundary>;
}
const navigation = [
  ["all", LuArrowDownToLine, "nav.all"],
  ["active", LuActivity, "nav.active"],
  ["completed", LuCircleCheck, "nav.completed"],
  ["paused", LuPause, "nav.paused"],
  ["failed", LuCircleAlert, "nav.failed"],
];
const downloadTabs = navigation.map(([id]) => id);
const Nav = React.memo(function Nav({
  id,
  icon: Icon,
  label,
  count: amount,
  live = false,
}) {
  const tab = useUIStore((state) => state.activeTab);
  const setTab = useUIStore((state) => state.setActiveTab);
  return (
    <button
      className={`nav-item ${tab === id ? "selected" : ""} ${live ? "has-live-transfer" : ""}`}
      aria-current={tab === id ? "page" : undefined}

      title={label}
      onClick={() => setTab(id)}
    >
      <Icon aria-hidden />
      <span>{label}</span>
      {amount > 0 && <b>{amount}</b>}
    </button>
  );
});
function useSidebarLayout() {
  const [compactWindow, setCompactWindow] = useState(
    () => window.matchMedia("(max-width: 860px)").matches,
  );
  const [preference, setPreference] = useState(() => {
    try {
      const saved = localStorage.getItem("downbound.sidebar");
      if (saved === "collapsed" || saved === "expanded") return saved;
    } catch { /* Use the window size when storage is unavailable. */ }
    return null;
  });
  useEffect(() => {
    const query = window.matchMedia("(max-width: 860px)");
    const update = () => setCompactWindow(query.matches);
    query.addEventListener("change", update);
    update();
    return () => query.removeEventListener("change", update);
  }, []);
  const collapsed = preference ? preference === "collapsed" : compactWindow;
  const toggleSidebar = () => {
    const value = collapsed ? "expanded" : "collapsed";
    setPreference(value);
    try {
      localStorage.setItem("downbound.sidebar", value);
    } catch { /* The toggle still works for this window. */ }
  };
  return { collapsed, toggleSidebar };
}
function Sidebar({ version, platform, collapsed }) {
  const { t } = useI18n();
  const downloads = useDownloadStore((state) => state.downloads);
  const shortcuts = useSettingsStore((state) => state.settings.shortcuts);
  const newDownloadLabel = t("shell.newDownload");
  const newDownloadShortcut = binding(shortcuts, "global", "new").replace(
    "Mod",
    platform === "darwin" ? "âŒ˜" : "Ctrl",
  );
  const downloadPath = useSettingsStore((state) => state.settings.defaultDownloadPath);
  const counts = useMemo(() => {
    const result = { all: 0 };
    for (const item of downloads) {
      if (item.status !== "paused") result.all++;
      result[item.status] = (result[item.status] || 0) + 1;
      if (!active(item)) continue;
      result.live = (result.live || 0) + 1;
      if (item.kind === "torrent") result.torrents = (result.torrents || 0) + 1;
    }
    result.active = (result.live || 0) + (result.queued || 0) + (result.retrying || 0);
    return result;
  }, [downloads]);
  return (
    <aside className="sidebar" data-collapsed={collapsed}>
      <div className="sidebar-top">
        <Button
          icon={LuPlus}
          variant="primary"
          className="sidebar-add"
          aria-label={newDownloadLabel}
          title={newDownloadShortcut ? `${newDownloadLabel} (${newDownloadShortcut})` : newDownloadLabel}
          onClick={() => useUIStore.getState().setAddModal({})}
        >
          <span>{newDownloadLabel}</span>
        </Button>
      </div>
      <nav id="main-navigation" aria-label="Main navigation">
        <section className="nav-group" aria-label={t("nav.library")}>
          <div className="nav-group-marker" title={t("nav.library")} aria-hidden>
            <span>{t("nav.library")}</span>
          </div>
          {navigation.map(([id, Icon, key]) => (
            <Nav
              key={id}
              id={id}
              icon={Icon}
              label={t(key)}
              count={counts[id] || 0}
              live={Boolean(counts.live && (id === "all" || id === "active"))}
            />
          ))}
        </section>
        <section className="nav-group" aria-label={t("nav.tools")}>
          <div className="nav-group-marker" title={t("nav.tools")} aria-hidden>
            <span>{t("nav.tools")}</span>
          </div>
          <Nav id="media" icon={LuFilm} label={t("nav.media")} />
          <Nav
            id="torrent"
            icon={LuMagnet}
            label={t("nav.torrents")}
            count={counts.torrents || 0}
            live={Boolean(counts.torrents)}
          />
        </section>
      </nav>
      <div className="sidebar-bottom">
        <button
          className="save-location"
          aria-label={collapsed ? t("shell.defaultLocation") : undefined}
          onClick={async () => {
            try {
              const folder = await api.invoke("dialog:select-folder");
              if (folder)
                await useSettingsStore
                  .getState()
                  .save("defaultDownloadPath", folder);
            } catch (error) {
              useUIStore.getState().notify(errorMessage(error), "error");
            }
          }}
          title={downloadPath}
        >
          <LuFolderOpen />
          <div>
            <small>{t("shell.defaultLocation")}</small>
            <span>
              {downloadPath
                ?.split(/[\\/]/)
                .filter(Boolean)
                .at(-1) || "Downloads"}
            </span>
          </div>
          <LuChevronRight />
        </button>
        <Nav id="browser" icon={LuGlobe} label={t("nav.browser")} />
        <Nav id="themes" icon={LuPalette} label={t("nav.themes")} />
        <Nav id="settings" icon={LuSettings2} label={t("nav.settings")} />
        <div className="sidebar-version" title={version ? `Downbound ${version}` : undefined}>
          {version ? `v${version}` : "Downbound"}
        </div>
      </div>
    </aside>
  );
}
const browserIcons = {
  helium: HeliumIcon,
  comet: CometIcon,
  chrome: SiGooglechrome,
  chromium: SiGooglechrome,
  brave: SiBrave,
  firefox: SiFirefoxbrowser,
  vivaldi: SiVivaldi,
  opera: SiOpera,
  edge: FaEdge,
};
const browserLabels = {
  helium: "Helium",
  comet: "Comet",
  chrome: "Google Chrome",
  chromium: "Chromium",
  brave: "Brave",
  firefox: "Mozilla Firefox",
  vivaldi: "Vivaldi",
  opera: "Opera",
  edge: "Microsoft Edge",
};
function BrowserPulse({ bridge }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = React.useRef(null);
  const sessions = bridge.sessions || [];
  useEffect(() => {
    if (!open) return;
    const dismiss = (event) => {
      if (event.type === "keydown" && event.key === "Escape") setOpen(false);
      if (event.type === "pointerdown" && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, [open]);
  const count = Number.isFinite(bridge.clients) ? bridge.clients : sessions.length;
  const connected = count > 0;
  const ready = bridge.running && bridge.enabled;
  return (
    <div className="browser-pulse-wrap" ref={root}>
      <button
        className={`browser-pulse ${connected ? "connected" : ""}`}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        title={t("browser.connectionDetails")}
      >
        {connected ? <LuGlobe aria-hidden="true" /> : <LuWifiOff aria-hidden="true" />}
        <span className={`browser-pulse-dot ${connected ? "active" : ""}`} />
        <span>
          {connected
            ? t(count === 1 ? "shell.browserConnected" : "shell.browsersConnected", { count })
            : ready ? t("shell.noBrowser") : t("shell.bridgeOffline")}
        </span>
        <LuChevronRight aria-hidden="true" />
      </button>
      {open && (
        <div
          className="browser-pulse-popover"
          role="dialog"
          aria-label={t("browser.connectionDetails")}
        >
          <strong>{t("browser.connectionDetails")}</strong>
          {sessions.length ? (
            sessions.map((session, index) => {
              const Icon = browserIcons[session.browserId];
              const name =
                browserLabels[session.browserId] || t("browser.unknownBrowser");
              return (
                <div
                  className="browser-pulse-session"
                  key={`${session.browserId}-${index}`}
                >
                  {session.browserId === "chromium" ? (
                    <img src={chromiumLogo} alt="" />
                  ) : Icon ? (
                    <Icon aria-hidden="true" />
                  ) : (
                    <LuGlobe aria-hidden="true" />
                  )}
                  <span>{name}</span>
                  <small>{t("browser.connected")}</small>
                </div>
              );
            })
          ) : (
            <div className="browser-pulse-empty">
              {t("browser.noConnections")}
            </div>
          )}
          <button
            type="button"
            className="browser-pulse-manage"
            onClick={() => {
              setOpen(false);
              useUIStore.getState().setActiveTab("browser");
            }}
          >
            {t("nav.browser")}
            <LuChevronRight aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
function StatusBar({ version, bridge }) {
  const { t } = useI18n();
  const downloads = useDownloadStore((state) => state.downloads);
  const totals = useMemo(() => {
    const transferring = [];
    let completed = 0;
    let queued = 0;
    for (const item of downloads) {
      if (active(item)) transferring.push(item);
      else if (item.status === "completed") completed++;
      else if (item.status === "queued" || item.status === "retrying") queued++;
    }
    return { transferring, completed, queued };
  }, [downloads]);
  const { speed, uploadSpeed } = useDownloadStore(
    useShallow(({ progressById }) => {
      let speed = 0;
      let uploadSpeed = 0;
      for (const item of totals.transferring) {
        const live = progressById[item.id];
        const liveSpeed =
          live && (!live.stage || !item.stage || live.stage === item.stage)
            ? live.speed
            : undefined;
        if (item.status === "downloading")
          speed += liveSpeed ?? item.speed ?? 0;
        if (item.kind === "torrent") uploadSpeed += live?.uploadSpeed ?? item.uploadSpeed ?? 0;
      }
      return { speed, uploadSpeed };
    }),
  );
  const { transferring, completed, queued } = totals;
  const transferCount = t(transferring.length === 1 ? "shell.activeTransfer" : "shell.activeTransfers", { count: transferring.length });
  return (
    <footer className="statusbar">
      <div className="statusbar-start">
        <span className={`live-dot ${transferring.length ? "live" : ""}`} />
        {transferring.length
          ? transferCount
          : t("shell.ready")}
        {queued > 0 && <>
          <span className="status-separator">/</span>
          <span>{t("shell.queued", { count: queued })}</span>
        </>}
      </div>
      <div className="statusbar-end">
        <BrowserPulse bridge={bridge} />
        <button
          type="button"
          className="status-speed"
          title={t("shell.openActive")}
          aria-label={`${t("shell.openActive")} · ${bytes(speed)}/s`}
          onClick={() => useUIStore.getState().setActiveTab("active")}
        >
          <LuArrowDown />
          {speed > 0 ? `${bytes(speed)}/s` : "0 B/s"}
          {uploadSpeed > 0 && (
            <>
              <span className="status-separator">/</span>
              <LuArrowUp />
              {bytes(uploadSpeed)}/s
            </>
          )}
        </button>
        {completed > 0 && <span className="statusbar-completed">
          <LuCircleCheck />
          {completed} {t("downloads.completedCount")}
        </span>}
        <span className="statusbar-local">
          {t("shell.storedLocally")}
        </span>
      </div>
    </footer>
  );
}
// The detail sheet owns its subscription so progress ticks do not re-render
// the whole shell for a single transfer.
function DetailSheet() {
  const detailId = useUIStore((state) => state.details);
  const metadata = useDownloadStore((state) =>
    detailId ? state.downloadsById.get(detailId) : null,
  );
  const progress = useDownloadStore((state) =>
    detailId ? state.progressById[detailId] : null,
  );
  const item = mergeLiveProgress(metadata, progress);
  if (!item) return null;
  return (
    <DownloadDetails
      item={item}
      onClose={() => useUIStore.getState().setDetails(null)}
    />
  );
}
export default function App() {
  useEffect(() => {
    let timer;
    const sleep = () => {
      document.documentElement.dataset.uiIdle = "true";
    };
    const wake = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "visible") {
        sleep();
        return;
      }
      document.documentElement.dataset.uiIdle = "false";
      timer = setTimeout(sleep, 60000);
    };
    const visible = () => {
      wake();
      if (document.visibilityState !== "visible")
        document.querySelectorAll("video").forEach((video) => video.pause());
    };
    // Pointer movement alone does not repeatedly reset a timer on every pixel.
    let lastWake = 0;
    const pointer = () => {
      if (Date.now() - lastWake > 1000) {
        lastWake = Date.now();
        wake();
      }
    };
    const wakeEvents = ["download:added", "browser:request"].map((channel) =>
      api.on(channel, wake),
    );
    window.addEventListener("focus", visible);
    document.addEventListener("pointermove", pointer, { passive: true });
    document.addEventListener("pointerdown", wake, { passive: true });
    document.addEventListener("keydown", wake);
    document.addEventListener("visibilitychange", visible);
    wake();
    return () => {
      wakeEvents.forEach((unsubscribe) => unsubscribe());
      window.removeEventListener("focus", visible);
      clearTimeout(timer);
      document.removeEventListener("pointermove", pointer);
      document.removeEventListener("pointerdown", wake);
      document.removeEventListener("keydown", wake);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const focusMode = useUIStore(state => state.focusMode);
  useEffect(() => {
    const key = (event) => {
      if (event.defaultPrevented || event.target.closest?.('[role="dialog"]'))
        return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        if (!useUIStore.getState().details && !useUIStore.getState().quickLook && !useUIStore.getState().addModal) { event.preventDefault(); setCommandsOpen(true); }
        return;
      }
      const action = shortcutAction(
        event,
        useSettingsStore.getState().settings.shortcuts,
        "global",
      );
      if (!action) return;
      if (
        action !== "help" &&
        event.target.closest?.('input,textarea,select,[contenteditable="true"]')
      )
        return;
      event.preventDefault();
      const ui = useUIStore.getState();
      if (action === "help") setShortcutsOpen(true);
      else if (action === "new") ui.setAddModal({});
      else if (action === "settings") ui.setActiveTab("settings");
      else if (action === "active") ui.setActiveTab("active");
      else if (action === "search") {
        const input = [
          ...document.querySelectorAll(
            'main .search-input input, main input[type="search"]',
          ),
        ].find((element) => element.getClientRects().length);
        input?.focus();
      }
    };
    document.addEventListener("keydown", key);
    const unsubscribe = api.on("menu:shortcuts", () => setShortcutsOpen(true));
    return () => {
      document.removeEventListener("keydown", key);
      unsubscribe();
    };
  }, []);
  useIPC();
  useSmartPaste();
  const logoLive = useDownloadStore((s) =>
    s.downloads.some((i) =>
      ["connecting", "downloading", "processing"].includes(i.status),
    ),
  );
  const hasDownloads = useDownloadStore((s) => s.downloads.length > 0);
  const { t, language, rtl } = useI18n();
  const { collapsed, toggleSidebar } = useSidebarLayout();
  const [boot, setBoot] = useState(null),
    [error, setError] = useState(""),
    [bridge, setBridge] = useState({
      running: false,
      enabled: true,
      clients: 0,
    }),
    [maximized, setMaximized] = useState(false);
  const [update, setUpdate] = useState({ status: "idle" });
  const [dismissedUpdate, setDismissedUpdate] = useState(() => {
    try {
      return localStorage.getItem("downbound.dismissed-update") || "";
    } catch {
      return "";
    }
  });
  const tab = useUIStore((state) => state.activeTab),
    addModal = useUIStore((state) => state.addModal),
    setAddModal = useUIStore((state) => state.setAddModal),
    detailId = useUIStore((state) => state.details),
    requests = useUIStore((state) => state.browserRequests);
  const settings = useSettingsStore((state) => state.settings);
  useEffect(() => {
    if (addModal || detailId || shortcutsOpen) setCommandsOpen(false);
  }, [addModal, detailId, shortcutsOpen]);
  const [dropActive, setDropActive] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState(null);
  const dragDepth = React.useRef(0);
  const [visited, setVisited] = useState(() => new Set(["all"]));
  useEffect(() => {
    setVisited((previous) =>
      previous.has(tab) ? previous : new Set(previous).add(tab),
    );
  }, [tab]);
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = rtl ? "rtl" : "ltr";
  }, [language, rtl]);
  const load = async () => {
    setError("");
    try {
      const data = await api.invoke("app:bootstrap");
      await ensureLocale(data.settings.language).catch(() => {});
      useDownloadStore.getState().setDownloads(data.downloads);
      useSettingsStore.getState().setSettings(data.settings);
      setBridge(data.bridge);
      const initialUpdate = data.update || { status: "idle" };
      setUpdate(initialUpdate);
      setBoot(shellBootstrap(data));
      for (const request of data.pendingRequests)
        useUIStore.getState().addRequest(request);
      // Setup is only a first-launch destination. A browser that is already
      // paired means the user finished installing the extension, so remember
      // that and open the download library directly on later launches.
      const connected = data.bridge?.clients > 0;
      if (data.installMediaToolsOnLaunch)
        setVisited((previous) => new Set(previous).add("media"));
      const initialTab = startupTab({
        installMediaToolsOnLaunch: data.installMediaToolsOnLaunch,
        firstRunCompleted: data.settings.firstRunCompleted,
        connected,
      });
      if (initialTab) useUIStore.getState().setActiveTab(initialTab);
      if (!data.settings.firstRunCompleted && connected)
        useSettingsStore
          .getState()
          .save("firstRunCompleted", true)
          .catch(() => {});
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  useEffect(() => {
    load();
    const cleanup = api.on("window:state", (value) =>
      setMaximized(!!value.maximized),
    );
    const stopUpdates = api.on("update:status", (nextUpdate) => {
      setUpdate(nextUpdate);
    });
    return () => {
      cleanup();
      stopUpdates();
    };
  }, []);
  const updateAction = async (action) => {
    try {
      await api.invoke(`updates:${action}`);
    } catch (error) {
      useUIStore.getState().notify(t("updates.failed"), "error");
    }
  };
  useEffect(() => {
    if (!boot) return;
    const poll = () =>
      api
        .invoke("browser:bridge-status")
        .then(setBridge)
        .catch(() =>
          setBridge((old) => ({ ...old, running: false, clients: 0 })),
        );
    // Connection events are primary; this lightweight visible-window fallback
    // expires stale sessions without repeatedly scanning browser installations.
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") poll();
    }, 30000);
    const cleanup = api.on("browser:changed", setBridge);
    return () => {
      clearInterval(timer);
      cleanup();
    };
  }, [!!boot]);
  // Completing setup from the extension side (first successful handshake) is
  // enough of a signal; the welcome panel should not return on the next launch.
  useEffect(() => {
    if (!boot || settings.firstRunCompleted || !(bridge.clients > 0)) return;
    useSettingsStore
      .getState()
      .save("firstRunCompleted", true)
      .catch(() => {});
  }, [boot, bridge.clients, settings.firstRunCompleted]);
  useEffect(() => {
    applyTheme(settings.theme || "contrast");
    const system = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => {
      if ((settings.theme || "contrast") === "system") applyTheme("system");
    };
    system.addEventListener("change", update);
    return () => system.removeEventListener("change", update);
  }, [settings.theme]);
  useEffect(() => {
    document.documentElement.dataset.interfaceSize =
      settings.interfaceSize || "classic";
    document.documentElement.dataset.interfaceFont = settings.interfaceFont || "inter";
    document.documentElement.dataset.motion =
      settings.animationMode || "standard";
    document.documentElement.dataset.density = settings.compactList
      ? "compact"
      : "comfortable";
  }, [settings.animationMode, settings.compactList, settings.interfaceSize, settings.interfaceFont]);
  const routeCapture = (value) => openLinkIntake(value, useUIStore.getState());
  useEffect(() => {
    let previous = "";
    let timer;
    let dismissTimer;
    let reading = false;
    if (settings.clipboardMonitoring && api.desktop) {
      timer = setInterval(async () => {
        if (
          reading ||
          document.visibilityState !== "visible" ||
          document.documentElement.dataset.uiIdle === "true"
        )
          return;
        reading = true;
        try {
          const current = (await api.invoke("clipboard:read-text")).trim();
          if (
            current &&
            current !== previous &&
            intakeLines(current).slice(0, BATCH_LIMIT).some(classifyLink)
          ) {
            previous = current;
            setClipboardNotice(current);
            clearTimeout(dismissTimer);
            dismissTimer = setTimeout(() => setClipboardNotice(null), 5000);
          }
          previous = current;
        } catch {
          /* clipboard access is optional and must not interrupt the app */
        } finally {
          reading = false;
        }
      }, 1000);
    }
    return () => {
      clearInterval(timer);
      clearTimeout(dismissTimer);
    };
  }, [settings.clipboardMonitoring]);
  useEffect(() => {
    const handleDragEnter = (event) => {
      if (event.dataTransfer?.types?.includes("application/x-downbound-queue"))
        return;
      if (!event.dataTransfer?.types?.length) return;
      event.preventDefault();
      dragDepth.current++;
      setDropActive(true);
    };
    const handleDragOver = (event) => event.preventDefault();
    const handleDragLeave = (event) => {
      event.preventDefault();
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDropActive(false);
    };
    const handleDrop = async (event) => {
      if (event.dataTransfer?.types?.includes("application/x-downbound-queue"))
        return;
      dragDepth.current = 0;
      setDropActive(false);
      if (event.target.closest?.("#batch-links")) return;
      event.preventDefault();
      if (useUIStore.getState().addModal?.browserRequestId || useUIStore.getState().addModal?.batch) return;
      const file = event.dataTransfer?.files?.[0];
      if (file && /\.torrent$/i.test(file.name)) {
        let torrentPath;
        try {
          torrentPath =
            api.getDroppedFilePath?.(file) ||
            file.path ||
            (api.desktop ? "" : file.name);
        } catch {
          torrentPath = file.path || "";
        }
        if (!torrentPath) {
          useUIStore
            .getState()
            .notify(t("shell.dropTorrentPathUnavailable"), "error");
          return;
        }
        useUIStore.getState().setActiveTab("torrent");
        useUIStore.getState().setAddModal({
          torrent: true,
          torrentUrl: torrentPath,
        });
        return;
      }
      const text =
        event.dataTransfer?.getData("text/uri-list") ||
        event.dataTransfer?.getData("text/plain") ||
        event.dataTransfer?.getData("text");
      if (!routeCapture(text))
        useUIStore.getState().notify(t("shell.dropUnsupported"), "error");
    };
    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    };
  }, [t]);
  useEffect(() => {
    const pasteFromClipboard = async () => {
      try {
        const value = api.desktop
          ? await api.invoke("clipboard:read-text")
          : await navigator.clipboard.readText();
        if (!routeCapture(value))
          useUIStore
            .getState()
            .notify(t("shell.clipboardUnsupported"), "error");
      } catch {
        useUIStore.getState().notify(t("downloads.clipboardDenied"), "error");
      }
    };
    window.addEventListener("downbound:paste-clipboard", pasteFromClipboard);
    return () =>
      window.removeEventListener("downbound:paste-clipboard", pasteFromClipboard);
  }, [t]);
  // File handoffs are queued automatically by the desktop bridge, so the only
  // request that still needs attention is a media page awaiting a format.
  const review = (request) => {
    useUIStore.getState().openMedia(request.url);
    useUIStore.getState().removeRequest(request.id);
    api
      .invoke("browser:ack-request", request.id)
      .catch((error) =>
        useUIStore.getState().notify(errorMessage(error), "error"),
      );
  };
  const closeAdd = (submitted = false) => {
    const requestId = addModal?.browserRequestId;
    setAddModal(null);
    if (
      !submitted &&
      requestId &&
      useUIStore
        .getState()
        .browserRequests.some((request) => request.id === requestId)
    ) {
      useUIStore.getState().removeRequest(requestId);
      api
        .invoke("browser:ack-request", requestId)
        .catch((error) =>
          useUIStore.getState().notify(errorMessage(error), "error"),
        );
    }
  };
  useEffect(() => {
    const request = requests[0];
    if (!boot || !request || addModal || detailId) return;
    if (isTorrentAddress(request.url, request.filename)) {
      useUIStore.getState().setActiveTab("all");
      return;
    }
    if (request.kind === "media") review(request);
  }, [!!boot, requests[0]?.id, requests[0]?.kind, requests[0]?.url, requests[0]?.filename, !!addModal, detailId]);
  return (
    <div className={"app-shell" + (focusMode ? " experience-focus-mode" : "")}>
      {boot && !settings.welcomeCompleted && !hasDownloads && <WelcomeSetup />}
      {dropActive && (
        <div className="drop-overlay" aria-live="polite">
          <div className="experience-drop-card"><LuArrowDownToLine aria-hidden="true"/><strong>{t("shell.dropToAdd")}</strong><p>{t("experience.dropHint")}</p></div>
        </div>
      )}
      <header className="titlebar">
        <div className="titlebar-left">
          {boot && !focusMode && (
            <IconButton
              className="icon-button sidebar-toggle"
              label={t(collapsed ? "nav.expandSidebar" : "nav.collapseSidebar")}
              aria-expanded={!collapsed}
              aria-controls="main-navigation"
              onClick={toggleSidebar}
            >
              <span className="sidebar-toggle-icon">
                {collapsed ? <LuPanelLeftOpen aria-hidden /> : <LuPanelLeftClose aria-hidden />}
              </span>
            </IconButton>
          )}
          <div className={`app-brand ${logoLive ? "brand-live" : ""}`}>
            <span className="brand-mark" aria-hidden="true" />
            <span className="brand-wordmark" role="img" aria-label="Downbound" />
          </div>
          {!focusMode && <><ThemeSwitcher /><LanguageSwitcher /><InterfaceSizeSwitcher /></>}
          {boot && focusMode && <Button variant="ghost" onClick={()=>useUIStore.getState().toggleFocusMode()}>{t("experience.exitFocus")}</Button>}
          {boot && <IconButton label={t("commands.title")} className="experience-title-control" onClick={()=>setCommandsOpen(true)}><LuZap /></IconButton>}
          {boot && <IconButton label={t("experience.pulse")} className="experience-title-control" onClick={togglePulse}><LuActivity /></IconButton>}
        </div>
        <div className="titlebar-right">
          {!api.desktop && (
            <span className="preview-label">
              <LuMonitor />
              {t("shell.livePreview")}
            </span>
          )}
          {api.desktop && boot?.platform !== "darwin" && (
            <div className="window-controls">
              <button
                aria-label="Minimize window"
                onClick={() => api.window.minimize()}
              >
                <LuMinus />
              </button>
              <button
                aria-label={maximized ? "Restore window" : "Maximize window"}
                onClick={() => api.window.maximize()}
              >
                {maximized ? <LuCopy /> : <LuSquare />}
              </button>
              <button
                aria-label="Close window"
                className="window-close"
                onClick={() => api.window.close()}
              >
                <LuX />
              </button>
            </div>
          )}
        </div>
      </header>
      {boot ? (
        <>
          <div className="app-body">
            {!focusMode && <Sidebar
              version={boot.version}
              platform={boot.platform}
              collapsed={collapsed}
            />}
            <main className="main-content" id="main-content">
              <QueueActionBar banner />
              {boot.capabilities.updates &&
                ["available", "downloading", "downloaded"].includes(
                  update.status,
                ) &&
                update.version !== dismissedUpdate && (
                  <div className="update-banner" role="status">
                    <div>
                      <strong>
                        {update.status === "available"
                          ? t("updates.available", { version: update.version })
                          : update.status === "downloading"
                            ? t("updates.downloading", {
                                percent: update.percent,
                              })
                            : update.status === "downloaded"
                              ? t("updates.downloaded", {
                                  version: update.version,
                                })
                              : t("updates.checking")}
                      </strong>
                      <span>{t("updates.githubChannel")}</span>
                    </div>
                    {update.status === "available" && (
                      <Button
                        variant="primary"
                        onClick={() => updateAction("download")}
                      >
                        {t(update.manual ? "updates.openRelease" : "updates.downloadButton")}
                      </Button>
                    )}
                    {update.status === "downloaded" && (
                      <Button
                        variant="primary"
                        onClick={() => updateAction("install")}
                      >
                        {t("updates.restartButton")}
                      </Button>
                    )}
                    <IconButton
                      label={t("common.closeDialog")}
                      onClick={() => {
                        const version = update.version || "";
                        setDismissedUpdate(version);
                        try {
                          localStorage.setItem(
                            "downbound.dismissed-update",
                            version,
                          );
                        } catch {
                          // The notification still stays dismissed for this session.
                        }
                      }}
                    >
                      <LuX />
                    </IconButton>
                  </div>
                )}
              {!api.desktop && (
                <div className="preview-strip">
                  <LuMonitor />
                  {t("shell.sandbox")}
                </div>
              )}
              {requests.length > 0 && (
                <div className="browser-request">
                  <LuLink />
                  <div>
                    <strong>
                      {t("shell.mediaReceived", {
                        source: requests[0].source,
                      })}
                    </strong>
                    <span>{requests[0].url}</span>
                  </div>
                  <Button variant="primary" onClick={() => review(requests[0])}>
                    {t("shell.analyzePage")}
                  </Button>
                  <IconButton
                    label={t("shell.dismissRequest")}
                    onClick={() => {
                      const request = requests[0];
                      useUIStore.getState().removeRequest(request.id);
                      api
                        .invoke("browser:ack-request", request.id)
                        .catch(() => {});
                    }}
                  >
                    <LuX />
                  </IconButton>
                </div>
              )}
              {downloadTabs.map(
                (id) =>
                  (visited.has(id) || tab === id) && (
                    <div
                      className="page-slot"
                      hidden={tab !== id}
                      key={id}
                      aria-hidden={tab !== id}
                    >
                      <ErrorBoundary>
                        <DownloadsPage
                          filter={id}
                          active={tab === id}
                          platform={boot.platform}
                        />
                      </ErrorBoundary>
                    </div>
                  ),
              )}
              {(visited.has("torrent") || tab === "torrent") && (
                <div
                  className="page-slot"
                  hidden={tab !== "torrent"}
                  aria-hidden={tab !== "torrent"}
                >
                  <ErrorBoundary>
                    <DownloadsPage
                      filter="torrent"
                      active={tab === "torrent"}
                      platform={boot.platform}
                    />
                  </ErrorBoundary>
                </div>
              )}
              {(visited.has("media") || tab === "media") && (
                <div className="page-slot" hidden={tab !== "media"}>
                  <DeferredPage>
                    <MediaPage
                      tools={boot.tools}
                      autoInstall={boot.installMediaToolsOnLaunch}
                      onToolsChanged={(tools) => setBoot((current) => ({ ...current, tools }))}
                    />
                  </DeferredPage>
                </div>
              )}
              {(visited.has("browser") || tab === "browser") && (
                <div className="page-slot" hidden={tab !== "browser"}>
                  <DeferredPage>
                    <BrowserPage active={tab === "browser"} />
                  </DeferredPage>
                </div>
              )}
              {(visited.has("themes") || tab === "themes") && (
                <div className="page-slot" hidden={tab !== "themes"}>
                  <DeferredPage>
                    <ThemesPage />
                  </DeferredPage>
                </div>
              )}
              {(visited.has("settings") || tab === "settings") && (
                <div className="page-slot" hidden={tab !== "settings"}>
                  <DeferredPage>
                    <SettingsPage
                      capabilities={boot.capabilities}
                      version={boot.version}
                      onToolsChanged={(status) => setBoot((current) => ({ ...current, tools: { ...current.tools, ytdlp: status.available === true } }))}
                    />
                  </DeferredPage>
                </div>
              )}
            </main>
            <TransferInspector />
          </div>
          <StatusBar version={boot.version} bridge={bridge} />
        </>
      ) : (
        <div className="startup-screen">
          <div className="startup-brand">
            <span className="brand-mark" aria-hidden="true" />
            <span className="brand-wordmark" role="img" aria-label="Downbound" />
          </div>
          <h1 className="visually-hidden">Downbound</h1>
          {error ? (
            <>
              <p className="error-text">{error}</p>
              <Button icon={LuRefreshCw} onClick={load}>
                {t("shell.tryAgain")}
              </Button>
            </>
          ) : (
            <>
              <LuLoaderCircle className="spin" />
              <p>{t("shell.opening")}</p>
            </>
          )}
        </div>
      )}
      {addModal?.batch ? (
        <BatchAddDialog
          initialText={addModal.text}
          initialQueueId={addModal.queueId}
          onClose={closeAdd}
        />
      ) : addModal && (
        <AddDownloadDialog
          key={`${addModal.torrent ? "torrent" : "file"}:${addModal.torrentUrl || addModal.url || addModal.browserRequestId || "new"}`}
          initial={addModal}
          onClose={closeAdd}
        />
      )}
      <DetailSheet />
      <QuickLook />
      {boot && <PulseController />}
      {clipboardNotice && (
        <button
          className="clipboard-toast"
          onClick={() => {
            routeCapture(clipboardNotice);
            setClipboardNotice(null);
          }}
        >
          {t("shell.clipboardDetected")}
        </button>
      )}
      {commandsOpen && !addModal && !detailId && !shortcutsOpen && (
        <ErrorBoundary><React.Suspense fallback={null}>
          <LocalCommandDialog onClose={() => setCommandsOpen(false)} />
        </React.Suspense></ErrorBoundary>
      )}
      {shortcutsOpen && (
        <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />
      )}
      <Toasts />
    </div>
  );
}
