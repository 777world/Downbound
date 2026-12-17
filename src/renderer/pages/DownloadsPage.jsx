import { createPreviewCache } from "../utils/preview-cache.mjs";
import TransferStage from "../components/TransferStage";
import DownloadTagsDialog from "../components/DownloadTagsDialog";
import DownloadQueuesDialog from "../components/DownloadQueuesDialog";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  FaFacebookF,
  FaInstagram,
  FaLinkedinIn,
  FaPinterestP,
  FaRedditAlien,
  FaTiktok,
  FaTwitch,
  FaVimeoV,
  FaXTwitter,
  FaYoutube,
} from "react-icons/fa6";
import {
  LuSearch,
  LuPause,
  LuPlay,
  LuRotateCcw,
  LuEllipsis,
  LuFolderOpen,
  LuArrowUpRight,
  LuTrash2,
  LuX,
  LuInfo,
  LuCopy,
  LuFileArchive,
  LuFileText,
  LuFile,
  LuMusic2,
  LuFilm,
  LuPackage,
  LuImage,
  LuCheck,
  LuClock3,
  LuCircleAlert,
  LuMagnet,
  LuSquareCheck,
  LuMinus,
  LuClipboardPaste,
  LuActivity,
  LuTags,
  LuListChecks,
  LuSlidersHorizontal,
  LuGripVertical,
} from "react-icons/lu";
import { api, errorMessage } from "../api";
import {
  Button,
  IconButton,
  isSelectPickerOpen,
  ConfirmDialog,
  Select,
} from "../components/ui";
import useDownloadStore from "../stores/useDownloadStore";
import { mergeLiveProgress } from "../stores/download-snapshot.mjs";
import { stageLabel, stageElapsedSeconds, processingStageProgress } from "../utils/transfer-stage.mjs";
import useDownloadQueueStore from "../stores/useDownloadQueueStore";
import useUIStore from "../stores/useUIStore";
import useSettingsStore from "../stores/useSettingsStore";
import { shortcutAction } from "../utils/shortcuts.mjs";
import { active, bytes, duration, percent, shortHost } from "../utils/format";
import { useI18n } from "../i18n/useI18n";
import VirtualList from "../components/VirtualList";
import { addRange } from "../utils/download-selection.mjs";
import { useDownloadMarquee } from "../hooks/useDownloadMarquee";
import {
  isCompletedTorrentFile,
  openCompletedTorrent,
} from "../utils/torrent-file-action.mjs";
const icons = {
  Archives: LuFileArchive,
  Documents: LuFileText,
  Audio: LuMusic2,
  Video: LuFilm,
  Applications: LuPackage,
  Images: LuImage,
};
const sourcePlatforms = [
  {
    name: "YouTube",
    Icon: FaYoutube,
    hosts: ["youtube.com", "youtu.be", "youtube-nocookie.com"],
    color: "#ff4f5e",
  },
  { name: "TikTok", Icon: FaTiktok, hosts: ["tiktok.com"], color: "#d8e7e3" },
  {
    name: "Facebook",
    Icon: FaFacebookF,
    hosts: ["facebook.com", "fb.watch"],
    color: "#6c9cff",
  },
  {
    name: "Instagram",
    Icon: FaInstagram,
    hosts: ["instagram.com"],
    color: "#e78fbd",
  },
  {
    name: "X",
    Icon: FaXTwitter,
    hosts: ["x.com", "twitter.com"],
    color: "#d8e7e3",
  },
  {
    name: "Reddit",
    Icon: FaRedditAlien,
    hosts: ["reddit.com", "redd.it"],
    color: "#ff8058",
  },
  { name: "Vimeo", Icon: FaVimeoV, hosts: ["vimeo.com"], color: "#72c5d8" },
  { name: "Twitch", Icon: FaTwitch, hosts: ["twitch.tv"], color: "#ad91ff" },
  {
    name: "Pinterest",
    Icon: FaPinterestP,
    hosts: ["pinterest.com", "pin.it"],
    color: "#ff6572",
  },
  {
    name: "LinkedIn",
    Icon: FaLinkedinIn,
    hosts: ["linkedin.com"],
    color: "#6ca8ff",
  },
];
function SourcePlatformMark({ item }) {
  if (item.kind === "torrent")
    return (
      <span
        className="source-platform-mark torrent"
        role="img"
        title="Torrent"
        aria-label="Torrent download"
      >
        <LuMagnet aria-hidden="true" />
      </span>
    );
  if (!(
    item.kind === "media" ||
    /\.(?:mp4|m4v|mov|mkv|webm|avi)(?:$|[?#])/i.test(item.filename || "")
  ))
    return null;
  for (const source of [item.sourcePage, item.browserPage, item.url]) {
    try {
      const host = new URL(source).hostname.toLowerCase().replace(/^www\./, "");
      const match = sourcePlatforms.find(({ hosts }) =>
        hosts.some((domain) => host === domain || host.endsWith(`.${domain}`)),
      );
      if (match) {
        const { Icon } = match;
        return (
          <span
            className="source-platform-mark"
            role="img"
            title={match.name}
            aria-label={`${match.name} source`}
            style={{ "--platform-mark-color": "currentColor" }}
          >
            <Icon aria-hidden="true" />
          </span>
        );
      }
    } catch {
      /* this source is not a page URL */
    }
  }
  return null;
}
const titleKeys = {
  all: "downloads.all.title",
  active: "downloads.active.title",
  completed: "downloads.completed.title",
  paused: "downloads.paused.title",
  failed: "downloads.failed.title",
  torrent: "downloads.torrent.title",
};
function ContextMenu({ position, actions, onClose, label }) {
  const ref = useRef();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const root = ref.current;
    const opener = position.opener;
    root.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
    const close = (event) => {
      if (!root.contains(event.target)) closeRef.current();
    };
    const key = (event) => {
      if (!root.contains(document.activeElement)) return;
      const buttons = [...root.querySelectorAll("button:not(:disabled)")];
      const index = buttons.indexOf(document.activeElement);
      if (event.key === "Escape" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        opener?.focus({ preventScroll: true });
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        if (!buttons.length) return;
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
          (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key, true);
    };
  }, [position]);
  React.useLayoutEffect(() => {
    const place = () => {
      const root = ref.current;
      if (!root) return;
      root.style.maxHeight = Math.max(0, window.innerHeight - 16) + "px";
      const box = root.getBoundingClientRect();
      const top = Math.max(8, Math.min(position.y, window.innerHeight - box.height - 8));
      const x = position.alignEnd ? position.x - box.width : position.x;
      root.style.top = top + "px";
      root.style.left = Math.max(8, Math.min(x, window.innerWidth - box.width - 8)) + "px";
    };
    place();
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    observer.observe(ref.current);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [position, actions.length]);
  return createPortal(
    <div
      role="menu"
      aria-label={label}
      className="context-menu"
      ref={ref}
      onClick={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
      style={{
        top: Math.max(
          8,
          Math.min(position.y, innerHeight - actions.length * 38 - 20),
        ),
        left: Math.max(
          8,
          Math.min(position.x, innerWidth - Math.min(280, innerWidth - 16) - 8),
        ),
        maxWidth: "calc(100vw - 16px)",
        maxHeight: "calc(100vh - 16px)",
        overflowY: "auto",
      }}
    >
      {actions.map((action, index) => (
        <button
          role="menuitem"
          disabled={action.disabled}
          className={action.danger ? "danger-text" : ""}
          key={index}
          onClick={() => {
            action.run();
            onClose();
          }}
        >
          <action.icon aria-hidden="true" />
          <span>{action.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
const previewCache = createPreviewCache();
function DownloadPreview({ item, Icon }) {
  const supported = [
    "Images",
    "Video",
    "Audio",
    "Documents",
    "Applications",
  ].includes(item.category);
  const [url, setUrl] = useState(
    () => previewCache.get(item.id) || item.posterUrl || null,
  );
  useEffect(() => {
    if (item.posterUrl && !previewCache.has(item.id)) setUrl(item.posterUrl);
  }, [item.id, item.posterUrl]);
  const ref = useRef();
  useEffect(() => {
    if (
      item.status !== "completed" ||
      !supported ||
      previewCache.has(item.id)
    ) {
      if (previewCache.has(item.id)) setUrl(previewCache.get(item.id));
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const result = await api.invoke("download:preview", item.id);
        const value = result?.url || null;
        if (!cancelled) {
          previewCache.set(item.id, value);
          setUrl(value);
        }
      } catch {
        if (!cancelled) setUrl(null);
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load();
      },
      { rootMargin: "120px" },
    );
    if (ref.current) observer.observe(ref.current);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [item.id, item.status, supported]);
  return (
    <div
      ref={ref}
      className={`file-icon ${item.category?.toLowerCase()} ${url ? "has-preview" : ""}`}
    >
      <Icon aria-hidden="true" />
      {url && (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
    </div>
  );
}
function DownloadRow({
  item,
  tagNamesById,
  queueNamesById,
  onConfirm,
  index,
  selected,
  selectionMode,
  focused,
  onSelect,
  onFocusRow,
  onNavigation,
  onMountFocus,
}) {
  const highlighted = useUIStore(
    (state) => state.highlightedDownload === item.id,
  );
  const progress = useDownloadStore((state) => state.progressById[item.id]);
  item = mergeLiveProgress(item, progress);
  const { t, language } = useI18n();
  const queueName = item.queueId && item.queueId !== "default"
    ? queueNamesById.get(item.queueId)?.name
    : null;
  const [busy, setBusy] = useState(false),
    [menu, setMenu] = useState(null);
  const pressTimer = useRef(null),
    pressOrigin = useRef(null),
    suppressClick = useRef(false);
  const row = useRef(null);
  useLayoutEffect(() => {
    if (focused && row.current) onMountFocus(item.id, row.current);
  }, [focused, item.id, onMountFocus]);
  const clearPress = () => {
    clearTimeout(pressTimer.current);
    pressTimer.current = null;
    pressOrigin.current = null;
  };
  const activate = (event) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    // Buttons inside the row keep their own behaviour.
    if (event.target.closest("button, a, input, select, textarea")) return;
    if (event.ctrlKey || event.metaKey) {
      onSelect(index, { toggle: true });
    } else if (event.shiftKey) {
      onSelect(index, { range: true });
    } else if (selectionMode) {
      onSelect(index, { toggle: true });
    } else {
      useUIStore.getState().setDetails(item.id);
    }
  };
  const Icon =
    item.kind === "torrent" ? LuMagnet : icons[item.category] || LuFile;
  const statusText = t(`status.${item.status}`);
  const browserRecovery = item.kind === "file" && item.status === "paused" &&
    (item.awaitingBrowserConfirmation || (item.sessionRequired && item.error));
  const processing = item.status === "processing";
  const stagePct = processingStageProgress(item);
  const stageText = processing ? stageLabel(t, item) : "";
  const knownSize = item.totalSize > 0 || item.status === "completed";
  const pct =
    item.totalSize > 0
      ? Math.min(
          item.kind === "torrent" && item.status === "downloading" ? 99.9 : 100,
          (item.downloadedSize / item.totalSize) * 100,
        )
      : item.status === "completed"
        ? 100
        : 0;
  // Processing reports measured FFmpeg progress when available and an
  // indeterminate track otherwise. Never reuse the finished download's
  // percentage as the merge/verify percentage.
  const barPct = processing ? (stagePct ?? 0) : knownSize ? pct : 0;
  const barKnown = processing ? stagePct !== null : knownSize;
  const showBarIndeterminate = active(item) && !barKnown;
  const act = async (action) => {
    setBusy(true);
    try {
      const result = await api.invoke(action==="pause"&&api.desktop?"download:pause-undoable":`download:${action}`, item.id);
      if(action==="pause"&&result?.token)useUIStore.getState().notify(t("status.paused"),"success",result.token);
      if (result === false || result?.paused === false)
        useUIStore.getState().notify(t("downloads.actionUnavailable"), "error");
      else if (action === "browser-fallback")
        useUIStore.getState().notify(t("workflow.browserManaged"));
    } catch (error) {
      useUIStore.getState().notify(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  };
  const torrentFileReady = isCompletedTorrentFile(item);
  const originalPage =
    !item.privateSession &&
    (item.sourcePage ||
      item.browserPage ||
      (item.kind === "media" ? item.url : null));
  const canOpenOriginalPage =
    typeof originalPage === "string" && /^https?:\/\//i.test(originalPage);
  const torrentSaved = item.kind === "torrent" && item.stage === "seeding" && !!item.filePath;
  const sendToTorrents = () => {
    if (!openCompletedTorrent(item, useUIStore.getState()))
      useUIStore
        .getState()
        .notify(t("downloads.torrentFileUnavailable"), "error");
  };
  const openMenu = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    setMenu({ x: box.right, y: box.bottom + 5, alignEnd: true, opener: event.currentTarget });
  };
  const actions = [
    ...(torrentFileReady
      ? [
          {
            label: t("downloads.action.sendToTorrents"),
            icon: LuMagnet,
            run: sendToTorrents,
          },
        ]
      : []),
    ...(item.status === "completed" || torrentSaved
      ? [
          {
            label: t("downloads.action.openFile"),
            icon: LuArrowUpRight,
            disabled: !api.desktop,
            run: () => act("open-file"),
          },
        ]
      : []),
    {
      label: t("downloads.action.showInFolder"),
      icon: LuFolderOpen,
      disabled: !api.desktop,
      run: () => act("open-folder"),
    },
    ...(canOpenOriginalPage
      ? [
          {
            label: t("details.openOriginalPage"),
            icon: LuArrowUpRight,
            disabled: !api.desktop,
            run: () => act("open-origin"),
          },
        ]
      : []),
    ...(!canOpenOriginalPage || originalPage !== item.url ? [{
      label: t("downloads.action.openSource"),
      icon: LuArrowUpRight,
      disabled: !api.desktop || !/^https?:\/\//i.test(item.url || ""),
      run: () =>
        api
          .invoke("app:open-external", item.url)
          .catch((error) =>
            useUIStore.getState().notify(errorMessage(error), "error"),
          ),
    }] : []),
    {
      label: t("downloads.action.copySource"),
      icon: LuCopy,
      run: () =>
        navigator.clipboard.writeText(item.url).then(
          () => useUIStore.getState().notify(t("downloads.sourceCopied")),
          () =>
            useUIStore
              .getState()
              .notify(t("downloads.clipboardDenied"), "error"),
        ),
    },
    {
      label: t("experience.inspector"),
      icon: LuInfo,
      run: () => useUIStore.getState().setInspector(item.id),
    },
    ...(item.status === "completed" && ["Images","Video","Audio"].includes(item.category) ? [{ label: t("enhance.preview"), icon: LuInfo, run: () => useUIStore.getState().setQuickLook(item.id) }] : []),
    {
      label: t("downloads.action.details"),
      icon: LuInfo,
      run: () => useUIStore.getState().setDetails(item.id),
    },
    ...(!["completed", "cancelled"].includes(item.status)
      ? [
          {
            label: t("downloads.action.cancelTransfer"),
            icon: LuX,
            run: () =>
              onConfirm({
                title: t("downloads.cancelTitle"),
                description: item.filename,
                label: t("downloads.cancelConfirm"),
                onConfirm: () => api.invoke("download:cancel", item.id),
              }),
          },
        ]
      : []),
    {
      label: t("downloads.action.removeHistory"),
      icon: LuTrash2,
      run: () =>
        onConfirm({
          title: t("downloads.removeHistoryTitle"),
          description: t("downloads.removeHistoryDescription", {
            name: item.filename,
          }),
          label: t("downloads.removeHistoryConfirm"),
          onConfirm: () => api.invoke("download:remove", { id: item.id }),
        }),
    },
    ...(item.status === "completed" && item.kind !== "torrent"
      ? [
          {
            label: t("downloads.action.deleteFile"),
            icon: LuTrash2,
            danger: true,
            run: () =>
              onConfirm({
                title: t("downloads.deleteFileTitle"),
                description: item.filePath || item.filename,
                label: t("downloads.deleteFileConfirm"),
                destructive: true,
                onConfirm: () =>
                  api.invoke("download:remove", {
                    id: item.id,
                    deleteFile: true,
                  }),
              }),
          },
        ]
      : []),
  ];
  return (
    <article
      ref={row}
      data-download-row={item.id}
      className={`download-row status-${item.status} ${highlighted ? "handoff-highlight" : ""} ${selected ? "selected" : ""} ${selectionMode ? "selecting" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-downbound-queue")) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("application/x-downbound-queue"))
          return;
        e.preventDefault();
        e.stopPropagation();
        const id = e.dataTransfer.getData("application/x-downbound-queue");
        const all = useDownloadStore.getState().downloads;
        const source = all.find((row) => row.id === id);
        if (source && (source.priority || 0) !== (item.priority || 0)) {
          useUIStore.getState().notify(t("workflow.samePriority"));
          return;
        }
        if (
          source?.status !== "queued" ||
          item.status !== "queued" ||
          id === item.id
        )
          return;
        const queued = all
          .filter((row) => row.status === "queued")
          .sort(
            (a, b) =>
              (b.priority || 0) - (a.priority || 0) ||
              (a.queueOrder || 0) - (b.queueOrder || 0),
          )
          .map((row) => row.id)
          .filter((value) => value !== id);
        queued.splice(queued.indexOf(item.id), 0, id);
        api
          .invoke("download:reorder", queued)
          .catch((error) =>
            useUIStore.getState().notify(errorMessage(error), "error"),
          );
      }}
      role="listitem"
      aria-label={t("downloads.rowLabel", {
        name: item.filename,
        status: statusText,
      })}
      tabIndex={focused ? 0 : -1}
      onClick={activate}
      onFocus={(event) => {
        if (event.currentTarget === event.target) onFocusRow(item.id);
      }}
      onKeyDown={(event) => {
        if (event.currentTarget === event.target && event.key === " " && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && item.status === "completed" && ["Images","Video","Audio"].includes(item.category)) { event.preventDefault(); useUIStore.getState().setQuickLook(item.id); return; }
        if (event.currentTarget !== event.target || onNavigation(event, index))
          return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate(event);
        }
      }}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch" || event.target.closest("button"))
          return;
        clearPress();
        pressOrigin.current = { x: event.clientX, y: event.clientY };
        pressTimer.current = setTimeout(() => {
          suppressClick.current = true;
          onSelect(index, { toggle: true });
        }, 500);
      }}
      onPointerMove={(event) => {
        const origin = pressOrigin.current;
        if (
          origin &&
          Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 10
        )
          clearPress();
      }}
      onPointerUp={clearPress}
      onPointerCancel={clearPress}
      onContextMenu={(event) => {
        event.preventDefault();
        if (suppressClick.current) return;
        const box = event.currentTarget.getBoundingClientRect();
        const keyboard = event.clientX === 0 && event.clientY === 0;
        setMenu({ x: keyboard ? box.left : event.clientX, y: keyboard ? box.bottom : event.clientY, opener: row.current });
      }}
    >
      <button
        type="button"
        className={`row-select ${selected ? "selected" : ""}`}
        role="checkbox"
        aria-checked={!!selected}
        aria-label={t("downloads.selectOne", { name: item.filename })}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(index, { toggle: true });
        }}
      >
        <LuCheck />
      </button>
      <DownloadPreview item={item} Icon={Icon} />
      <div className="file-info">
        <button
          className="filename"
          onClick={() => useUIStore.getState().setDetails(item.id)}
          title={item.filename}
        >
          <bdi>{item.filename}</bdi>
        </button>
        <SourcePlatformMark item={item} />
        {(item.downloadTagIds || []).some((id) => tagNamesById.has(id)) && (
          <div className="download-tag-chips" aria-label={t("downloads.tags.rowLabel")}>
            {(item.downloadTagIds || []).map((id) => tagNamesById.get(id)).filter(Boolean).map((tag) => (
              <span className="download-tag-chip" key={tag.id}>{tag.name}</span>
            ))}
          </div>
        )}
        {queueName && <span className="download-queue-chip">{queueName}</span>}
        <div className="file-source">
          {item.status === "completed" ? (
            <>
              <span>
                {item.filename.match(/\.([^.]+)$/)?.[1]?.toUpperCase() ||
                  item.kind.toUpperCase()}
              </span>
              <span>&middot;</span>
              <span>
                {new Date(
                  item.completedAt || item.updatedAt || item.createdAt,
                ).toLocaleString(language, {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </>
          ) : (
            <>
              {shortHost(item.url)}
              <span>&middot;</span>
              {new Date(item.createdAt).toLocaleDateString(language, {
                month: "short",
                day: "numeric",
              })}
              {item.kind === "media" && (
                <>
                  <span>&middot;</span>
                  {item.media?.quality}
                </>
              )}
              {item.status === "downloading" &&
                item.eta != null &&
                item.totalSize > 0 && (
                  <span className="file-eta">
                    {t("downloads.timeLeft", { time: duration(item.eta) })}
                  </span>
                )}
            </>
          )}
        </div>
        {item.status === "completed" && (
          <div
            className="completed-location"
            title={item.filePath || item.savePath}
          >
            <LuFolderOpen />
            {item.filePath || item.savePath}
          </div>
        )}
        {item.error && (
          <div className="row-error" title={item.error}>
            {language === "ar"
              ? t(
                  item.errorCode === "SITE_BLOCKED"
                    ? "workflow.siteBlocked"
                    : item.errorCode === "SOURCE_PAGE"
                      ? "workflow.sourcePage"
                      : "workflow.errorSummary",
                )
              : item.error}
          </div>
        )}
      </div>
      <div className="transfer-progress">
        <div className="transfer-numbers">
          {processing ? (
            <>
              <span>{stageText || t("workflow.stage.processing")}</span>
              <span className="transfer-percent">
                {stagePct !== null ? percent(stagePct) : "\u2014"}
              </span>
            </>
          ) : (
            <>
              <span>
                {bytes(item.downloadedSize)}
                {knownSize ? (
                  <span className="muted">
                    {" "}
                    / {item.approximateSize ? "\u2248 " : ""}
                    {bytes(item.totalSize)}
                  </span>
                ) : (
                  <span className="muted"> / {t("downloads.unknown")}</span>
                )}
              </span>
              <span className="transfer-percent">
                {knownSize
                  ? `${item.approximateSize ? "\u2248 " : ""}${percent(pct)}`
                  : "\u2014"}
              </span>
            </>
          )}
        </div>
        <div
          className={`progress-track ${showBarIndeterminate ? "indeterminate" : ""}`}
          role="progressbar"
          aria-label={t("downloads.progressLabel", { name: item.filename })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={
            barKnown && Number.isFinite(barPct) ? Math.floor(barPct) : undefined
          }
          aria-valuetext={
            processing
              ? stagePct !== null
                ? `${stageText} ${Math.floor(stagePct)}%`
                : stageText
              : knownSize
                ? `${item.approximateSize ? `${t("downloads.approximate")} ` : ""}${Math.floor(pct)}%`
                : t("downloads.transferredUnknown", {
                    size: bytes(item.downloadedSize),
                  })
          }
        >
          <span style={{ width: `${barPct}%` }} />
        </div>
        <TransferStage item={item} />
        <div className="transfer-caption">
          {item.status === "downloading" ? (
            <>
              {!(item.kind === "torrent" && !(item.peers > 0)) && <span>
                {item.kind === "torrent" &&
                String(item.phase || "").startsWith("Waiting for peers")
                  ? item.phase
                  : item.speed > 0
                    ? `${bytes(item.speed)}/s`
                    : t("downloads.waitingData")}
              </span>}
              {item.liveRecordingSeconds && <button type="button" className="torrent-details-link" onClick={()=>useUIStore.getState().setDetails(item.id)}>{t("media.recordingProgress",{seconds:item.recordedSeconds||0,limit:item.liveRecordingSeconds})}</button>}
              {item.kind === "torrent" && item.peers > 0 && (
                <button
                  type="button"
                  className="torrent-details-link"
                  onClick={() => useUIStore.getState().setDetails(item.id)}
                >
                  {t("workflow.technical")}
                </button>
              )}
            </>
          ) : item.status === "processing" ? (
            item.phase || (item.kind === "torrent" && item.stage === "seeding") ? (
              <span className="processing-summary">
                {item.phase}
                {item.kind === "torrent" && item.stage === "seeding" && (
                  <button
                    type="button"
                    className="torrent-save-now"
                    title={t("enhance.stopSharing")}
                    onClick={() =>
                      api
                        .invoke("torrent:finish-seeding", item.id)
                        .catch((error) =>
                          useUIStore
                            .getState()
                            .notify(errorMessage(error), "error"),
                        )
                    }
                  >
                    {t("enhance.stopSharing")}
                  </button>
                )}
              </span>
            ) : null
          ) : item.status === "retrying" ? (
            <span>
              {t("downloads.retryWaiting", { attempt: item.attempt })}
            </span>
          ) : (
            item.status === "queued" ? <span>{t("downloads.waitingSlot")}</span> : null
          )}
        </div>
      </div>
      <div className={`status-badge ${item.status}`}>
        {item.status === "completed" ? (
          <LuCheck />
        ) : item.status === "failed" ? (
          <LuCircleAlert />
        ) : item.status === "paused" ? (
          <LuPause />
        ) : active(item) ? (
          <span className="status-dot" />
        ) : (
          <LuClock3 />
        )}
        <span className="row-status-text">{statusText}</span>
      </div>
      <div className="row-actions">
        {torrentFileReady && (
          <button
            type="button"
            className="torrent-send-button"
            title={t("downloads.action.sendToTorrents")}
            aria-label={t("downloads.action.sendToTorrents")}
            onClick={sendToTorrents}
          >
            <LuMagnet />
            <span>{t("downloads.action.sendToTorrents")}</span>
          </button>
        )}
        {item.status === "queued" && (
          <button
            type="button"
            className="queue-drag"
            draggable
            aria-label={t("workflow.drag")}
            title={t("workflow.drag")}
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.setData("application/x-downbound-queue", item.id);
              e.dataTransfer.effectAllowed = "move";
            }}
          >
            <LuGripVertical aria-hidden />
          </button>
        )}
        {active(item) || ["queued", "retrying"].includes(item.status) ? (
          <IconButton
            label={t("downloads.pauseLabel", { name: item.filename })}
            busy={busy}
            onClick={() => act("pause")}
          >
            <LuPause />
          </IconButton>
        ) : browserRecovery ? (
          <IconButton label={t("workflow.browserFallback")} busy={busy} onClick={() => act("browser-fallback")}>
            <LuArrowUpRight />
          </IconButton>
        ) : item.returnedToBrowser ? null : ["paused", "failed", "cancelled"].includes(item.status) ? (
          <IconButton
            label={t(
              item.status === "paused"
                ? "downloads.resumeLabel"
                : "downloads.retryLabel",
              { name: item.filename },
            )}
            busy={busy}
            onClick={() => act(item.status === "paused" ? "resume" : "retry")}
          >
            {item.status === "paused" ? <LuPlay /> : <LuRotateCcw />}
          </IconButton>
        ) : (item.status === "completed" || torrentSaved) && item.filePath ? (
          <>
            {item.status === "completed" && ["Images", "Video", "Audio"].includes(item.category) && (
              <IconButton label={t("enhance.preview")} disabled={busy} onClick={() => useUIStore.getState().setQuickLook(item.id)}><LuInfo /></IconButton>
            )}
            <IconButton label={t("downloads.action.showInFolder")} disabled={!api.desktop || busy} onClick={() => act("open-folder")}><LuFolderOpen /></IconButton>
            <IconButton label={t("downloads.action.openFile")} disabled={!api.desktop || busy} onClick={() => act("open-file")}>
              {/.(?:mp4|m4v|mov|mkv|webm|avi|wmv|mp3|m4a|wav|flac|ogg|aac|opus)$/i.test(item.filename || "") ? <LuPlay /> : <LuArrowUpRight />}
            </IconButton>
          </>
        ) : null}
        <IconButton
          label={t("downloads.actionsLabel", { name: item.filename })}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={openMenu}
        >
          <LuEllipsis />
        </IconButton>
      </div>
      {menu && (
        <ContextMenu
          position={menu}
          actions={actions}
          label={t("downloads.actionsMenu")}
          onClose={() => setMenu(null)}
        />
      )}
    </article>
  );
}
const MemoDownloadRow = React.memo(DownloadRow);
function TransferTotal({ rows }) {
  const { t } = useI18n();
  const base = useMemo(() => rows.reduce((sum, item) => sum + (Number(item.downloadedSize) || 0), 0), [rows]);
  const inProgress = useMemo(() => rows.filter(active), [rows]);
  const total = useDownloadStore((state) => inProgress.reduce((sum, item) => {
    const current = state.progressById[item.id]?.downloadedSize;
    return current == null ? sum : sum + current - (Number(item.downloadedSize) || 0);
  }, base));
  return <span>{rows.length ? t("downloads.transferred", { size: bytes(total) }) : t("downloads.localOnly")}</span>;
}
// Keep the tab state mounted, but do not retain or process the download
// library in inactive tabs. On activation the selector reads live metadata.
const INACTIVE_DOWNLOADS = Object.freeze([]);
export default function DownloadsPage({ filter, active: visible = true }) {
  const { t } = useI18n();
  const downloads = useDownloadStore((state) => visible ? state.downloads : INACTIVE_DOWNLOADS);
  const queues = useDownloadQueueStore((state) => state.queues);
  const loadQueues = useDownloadQueueStore((state) => state.load);
  const [search, setSearch] = useState(""),
    [category, setCategory] = useState("All files"),
    [sort, setSort] = useState("latest"),
    [tagFilter, setTagFilter] = useState("all"),
    [queueFilter, setQueueFilter] = useState("all"),
    [downloadTags, setDownloadTags] = useState([]),
    [tagsDialogOpen, setTagsDialogOpen] = useState(false),
    [queuesDialogOpen, setQueuesDialogOpen] = useState(false),
    [confirm, setConfirm] = useState(null),
    [bulkBusy, setBulkBusy] = useState(false),
    [selected, setSelected] = useState(() => new Set());
  useEffect(() => {
    loadQueues().catch(() => {});
  }, [loadQueues]);
  useEffect(() => {
    let current = true;
    api.invoke("download-tags:list").then((tags) => {
      if (current) setDownloadTags(Array.isArray(tags) ? tags : []);
    }).catch(() => {});
    return () => { current = false; };
  }, []);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterPanel = useRef(null);
  const filterTrigger = useRef(null);
  useEffect(() => {
    if (!visible) setFiltersOpen(false);
  }, [visible]);
  useEffect(() => {
    if (!filtersOpen) return;
    const outside = (event) => { if (!filterPanel.current?.contains(event.target)) setFiltersOpen(false); };
    const escape = (event) => { if (event.key === "Escape" && !isSelectPickerOpen()) { event.stopPropagation(); setFiltersOpen(false); filterTrigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape, true); };
  }, [filtersOpen]);
  const anchor = useRef(null);
  const pendingFocus = useRef(null);
  const virtual = useRef(null);
  const [focusedId, setFocusedId] = useState(null);
  const selectionMode = selected.size > 0;
  const showActiveShortcut = ["completed", "paused", "failed"].includes(filter) && downloads.some((item) => active(item) || ["queued", "retrying"].includes(item.status));
  const showPausedShortcut = filter === "all" && downloads.some((item) => item.status === "paused");
  const title = t(titleKeys[filter] || titleKeys.all);
  const tagNamesById = useMemo(() => new Map(downloadTags.map((tag) => [tag.id, tag])), [downloadTags]);
  const queueNamesById = useMemo(() => new Map(queues.map((queue) => [queue.id, queue])), [queues]);
  useEffect(() => {
    if (queueFilter !== "all" && queues.length && !queues.some((queue) => queue.id === queueFilter))
      setQueueFilter("all");
  }, [queues, queueFilter]);
  const base = useMemo(
    () =>
      downloads.filter(
        (item) =>
          (filter === "all" && item.status !== "paused") ||
          (filter === "active" &&
            (active(item) || ["queued", "retrying"].includes(item.status))) ||
          (filter === "torrent" && item.kind === "torrent" && item.status !== "paused") ||
          filter === item.status,
      ),
    [downloads, filter],
  );
  const rows = useMemo(
    () =>
      base
        .filter((item) => {
          const itemTags = (item.downloadTagIds || [])
            .map((id) => tagNamesById.get(id)?.name)
            .filter(Boolean)
            .join(" ");
          return (
            (!search || `${item.filename} ${item.url} ${itemTags}`.toLowerCase().includes(search.toLowerCase())) &&
            (tagFilter === "all" || item.downloadTagIds?.includes(tagFilter)) &&
            (queueFilter === "all" || (item.queueId || "default") === queueFilter) &&
            (category === "All files" || item.category === category)
          );
        })
        .sort((a, b) =>
          sort === "queue"
            ? (b.priority || 0) - (a.priority || 0) ||
              (a.queueOrder || 0) - (b.queueOrder || 0)
            : sort === "name"
              ? a.filename.localeCompare(b.filename)
              : sort === "size"
                ? b.totalSize - a.totalSize
                : b.createdAt.localeCompare(a.createdAt),
        ),
    [base, search, category, sort, tagFilter, queueFilter, tagNamesById],
  );
  const emptyTitleKey =
    search || category !== "All files" || tagFilter !== "all" || queueFilter !== "all"
      ? "downloads.emptySearchTitle"
      : {
          active: "downloads.emptyActiveTitle",
          completed: "downloads.emptyCompletedTitle",
          paused: "downloads.emptyPausedTitle",
          failed: "downloads.emptyFailedTitle",
          torrent: "downloads.emptyTorrentTitle",
        }[filter] || "downloads.emptyTitle";
  const emptyDescriptionKey =
    search || category !== "All files" || tagFilter !== "all" || queueFilter !== "all"
      ? "downloads.emptySearchDescription"
      : {
          active: "downloads.emptyActiveDescription",
          completed: "downloads.emptyCompletedDescription",
          paused: "downloads.emptyPausedDescription",
          failed: "downloads.emptyFailedDescription",
          torrent: "downloads.emptyTorrentDescription",
        }[filter] || "downloads.emptyDescription";
  const indices = useMemo(
    () => new Map(rows.map((item, index) => [item.id, index])),
    [rows],
  );
  const focusId = indices.has(focusedId) ? focusedId : rows[0]?.id;
  const marquee = useDownloadMarquee({
    rows,
    selected,
    setSelected,
    virtual,
    visible,
  });
  const onMountFocus = useCallback((id, element) => {
    if (pendingFocus.current !== id) return;
    pendingFocus.current = null;
    element.focus({ preventScroll: true });
    if (!virtual.current) element.scrollIntoView({ block: "nearest" });
  }, []);
  // Stable callbacks keep every memoized row from re-rendering whenever a
  // progress tick changes the list.
  const select = useCallback(
    (index, { toggle, range }) => {
      const item = rows[index];
      if (!item) return;
      // Shift-click without a previous anchor still selects the clicked row so
      // the gesture never becomes a no-op.
      const from = indices.get(anchor.current);
      if (range && from !== undefined) {
        setSelected((previous) => addRange(rows, from, index, previous));
        return;
      }
      if (toggle || range) {
        anchor.current = item.id;
        setSelected((previous) => {
          const next = new Set(previous);
          if (next.has(item.id)) next.delete(item.id);
          else next.add(item.id);
          return next;
        });
      }
    },
    [rows, indices],
  );
  const onNavigation = useCallback(
    (event, index) => {
      const command = event.ctrlKey || event.metaKey;
      const bindings = useSettingsStore.getState().settings.shortcuts;
      const action =
        shortcutAction(event, bindings, "downloadsPanel") ||
        (command &&
          event.shiftKey &&
          shortcutAction(
            {
              key: event.key,
              shiftKey: true,
            },
            bindings,
            "downloadsPanel",
          ));
      if (action === "toggleRow") {
        event.preventDefault();
        select(index, { toggle: true });
        return true;
      }
      if (action === "allRows") {
        event.preventDefault();
        event.stopPropagation();
        setSelected((previous) => addRange(rows, 0, rows.length - 1, previous));
        return true;
      }
      const destinations = {
        rowUp: index - 1,
        selectPrevious: index - 1,
        rowDown: index + 1,
        selectNext: index + 1,
        rowFirst: 0,
        selectToFirst: 0,
        rowLast: rows.length - 1,
        selectToLast: rows.length - 1,
      };
      if (!Object.hasOwn(destinations, action)) return false;
      event.preventDefault();
      const to = Math.max(0, Math.min(rows.length - 1, destinations[action]));
      if (action.startsWith("select")) {
        if (!indices.has(anchor.current)) anchor.current = rows[index].id;
        const from = indices.get(anchor.current);
        setSelected((previous) =>
          addRange(rows, from, to, command ? previous : []),
        );
      } else anchor.current = rows[to].id;
      if (to !== index) {
        pendingFocus.current = rows[to].id;
        virtual.current?.scrollToIndex(to);
        setFocusedId(rows[to].id);
      }
      return true;
    },
    [rows, indices, select],
  );
  const selectAll = useCallback(() => {
    setSelected((previous) => {
      const allVisible =
        rows.length > 0 && rows.every((item) => previous.has(item.id));
      const next = new Set(previous);
      for (const item of rows)
        if (allVisible) next.delete(item.id);
        else next.add(item.id);
      return next;
    });
    anchor.current = null;
  }, [rows]);
  const exitSelection = useCallback(() => {
    setSelected(new Set());
    anchor.current = null;
  }, []);
  const selectState =
    !rows.length || !selected.size
      ? "none"
      : rows.every((item) => selected.has(item.id))
        ? "all"
        : "some";
  useEffect(() => {
    if (!visible) return;
    // Rows can disappear after a transfer is removed; stale ids must not keep
    // the toolbar open or act on unrelated future items.
    setSelected((previous) => {
      if (!previous.size) return previous;
      const live = new Set(downloads.map((item) => item.id));
      const next = new Set([...previous].filter((id) => live.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [downloads, visible]);
  useEffect(() => {
    if (!visible || !selectionMode) return;
    const key = (event) => {
      if (event.defaultPrevented || isSelectPickerOpen()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        exitSelection();
      }
      if (
        shortcutAction(
          event,
          useSettingsStore.getState().settings.shortcuts,
          "downloadsPanel",
        ) === "allRows" &&
        !event.target.closest?.("input, textarea, select")
      ) {
        event.preventDefault();
        setSelected((previous) => addRange(rows, 0, rows.length - 1, previous));
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [visible, selectionMode, rows, exitSelection]);
  const historical = (item) =>
    ["completed", "failed", "cancelled"].includes(item.status);
  // Current-view scope deliberately ignores search and category filters.
  const historicalRows = base.filter(historical);
  const canPause = base.some((item) => active(item) || ["queued", "retrying"].includes(item.status));
  const resumableRows = filter === "paused"
    ? base.filter((item) => !item.awaitingBrowserConfirmation && !item.returnedToBrowser)
    : [];
  const clearHistoryView = () => {
    const ids = historicalRows.map((item) => item.id);
    setConfirm({
      title: t("downloads.history.title"),
      description: t("downloads.history.scopeDescription", {
        count: ids.length,
        scope: title,
      }),
      note: t("downloads.history.filesNote"),
      label: t(filter === "completed" ? "downloads.history.confirmCompleted" : filter === "failed" ? "downloads.history.confirmFailed" : "downloads.history.confirmAll"),
      destructive: true,
      onConfirm: async () => {
        const removed = await api.invoke("download:clear-history", {
          scope: "selected",
          ids,
        });
        exitSelection();
        useUIStore
          .getState()
          .notify(t("downloads.history.removed", { count: removed }));
      },
    });
  };
  const removeSelected = () => {
    setConfirm({
      title: t("downloads.removeSelectedTitle"),
      description: t("downloads.removeSelectedDescription", {
        count: selected.size,
      }),
      label: t("downloads.removeSelectedConfirm", { count: selected.size }),
      destructive: true,
      onConfirm: async () => {
        const removed = await api.invoke("download:clear-history", {
          scope: "selected",
          ids: [...selected],
          stopUnfinished: true,
        });
        exitSelection();
        useUIStore
          .getState()
          .notify(t("downloads.history.removed", { count: removed }));
      },
    });
  };
  const batch = async (action) => {
    setBulkBusy(true);
    try {
      const result = await api.invoke(`download:${action}-all`, {
        ids: (action === "resume" ? resumableRows : base).map((item) => item.id),
        kind: filter === "torrent" ? "torrent" : "all",
      });
      useUIStore.getState().notify(
        t(result.failed ? "downloads.bulkPartial" : "downloads.bulkUpdated", {
          count: result.count,
          total: result.total,
        }),
        result.failed ? "error" : "success",
      );
    } catch (error) {
      useUIStore.getState().notify(errorMessage(error), "error");
    } finally {
      setBulkBusy(false);
    }
  };
  // Inactive tabs stay mounted so their filters and selection survive, but
  // their rows are not reconciled on every progress tick.
  if (!visible) return <div className="page downloads-page" hidden />;
  return (
    <div className={`page downloads-page${rows.length ? "" : " is-empty-workspace"}`}>
      <h1 className="visually-hidden">{title}</h1>
      {selectionMode && marquee.showToolbar ? (
          <div className="selection-bar" role="status">
            <LuSquareCheck />
            <strong>
              {t("downloads.selectedCount", { count: selected.size })}
            </strong>
            <Button variant="ghost" icon={LuListChecks} onClick={() => setQueuesDialogOpen(true)}>
              {t("queues.moveSelected")}
            </Button>
            {api.desktop && <Button variant="ghost" icon={LuTags} onClick={() => setTagsDialogOpen(true)}>{t("downloads.tags.manageSelected", { count: selected.size })}</Button>}
            <Button variant="ghost" icon={LuTrash2} onClick={removeSelected}>
              {t("downloads.removeSelected")}
            </Button>
            <Button variant="ghost" icon={LuX} onClick={exitSelection}>
              {t("downloads.cancelSelection")}
            </Button>
          </div>
      ) : (
      <div className="library-minimal-toolbar">
            <div className="search-input">
              <LuSearch />
              <input
                aria-label={t("downloads.searchLabel")}
                placeholder={t("downloads.searchPlaceholder")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <IconButton
                  label={t("downloads.clearSearch")}
                  onClick={() => setSearch("")}
                >
                  <LuX />
                </IconButton>
              )}
            </div>
        <div className="library-primary-controls">
              <Select
                value={queueFilter}
                onChange={(event) => setQueueFilter(event.target.value)}
                aria-label={t("queues.select")}
              >
                <option value="all">{t("queues.all")}</option>
                {queues.map((queue) => (
                  <option key={queue.id} value={queue.id}>
                    {queue.id === "default" ? t("queues.default") : queue.name}
                  </option>
                ))}
              </Select>
              <Select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)} aria-label={t("downloads.tags.filter")}>
                  <option value="all">{t("downloads.tags.all")}</option>
                  {downloadTags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
                </Select>

              <Select
                value={sort}
                onChange={(event) => setSort(event.target.value)}
                aria-label={t("downloads.sortLabel")}
              >
                <option value="queue">{t("workflow.queueOrder")}</option>
                <option value="latest">{t("downloads.sort.latest")}</option>
                <option value="name">{t("downloads.sort.name")}</option>
                <option value="size">{t("downloads.sort.size")}</option>
              </Select>

        </div>
        <div className="library-filter-anchor" ref={filterPanel}>
          <button ref={filterTrigger} type="button" className="button secondary library-filter-trigger" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(value => !value)}>
            <LuSlidersHorizontal aria-hidden="true" />
            <span>{t("downloads.filters")}</span>
            {(category !== "All files") && <span className="library-filter-dot" aria-hidden="true" />}
          </button>
          {filtersOpen && (
            <div className="library-filter-popover" role="group" aria-label={t("downloads.filters")}>
              <label className="library-filter-field"><span>{t("downloads.filterType")}</span>
                <Select value={category} onChange={event => setCategory(event.target.value)} aria-label={t("downloads.filterType")}>
              {[
                ["All files", "downloads.allFiles"],
                ["Video", "downloads.category.video"],
                ["Audio", "downloads.category.audio"],
                ["Archives", "downloads.category.archives"],
                ["Documents", "downloads.category.documents"],
                ["Applications", "downloads.category.applications"],
                ["Images", "downloads.category.images"],
                ["Other", "downloads.category.other"],
              ]
                .map(([name, key]) => <option key={name} value={name}>{t(key)}</option>)}
                </Select>
              </label>
              <div className="library-filter-divider" />
              <Button variant="ghost" icon={LuListChecks} onClick={() => { setFiltersOpen(false); setQueuesDialogOpen(true); }}>{t("queues.manage")}</Button>
              {api.desktop && <Button variant="ghost" icon={LuTags} onClick={() => { setFiltersOpen(false); setTagsDialogOpen(true); }}>{t(selectionMode ? "downloads.tags.manageSelected" : "downloads.tags.manage", selectionMode ? { count: selected.size } : undefined)}</Button>}
        {filter === "torrent" && api.desktop && (
          <Button
            className="torrent-add-action"
            variant="ghost"
            icon={LuFolderOpen}
            onClick={async () => {
              setFiltersOpen(false);
              try {
                const file = await api.invoke("dialog:select-torrent");
                if (file)
                  useUIStore.getState().setAddModal({
                    torrent: true,
                    torrentUrl: file,
                    autoInspectTorrent: true,
                  });
              } catch (error) {
                useUIStore.getState().notify(errorMessage(error), "error");
              }
            }}
          >
            {t("add.chooseFile")}
          </Button>
        )}

              <div className="library-filter-divider" />
              <Button variant="ghost" icon={LuRotateCcw} onClick={() => { setCategory("All files"); setQueueFilter("all"); setTagFilter("all"); setSort("latest"); }}>{t("downloads.resetFilters")}</Button>
            </div>
          )}
        </div>
        {(canPause || resumableRows.length > 0 || historicalRows.length > 0) && (
          <div className="library-visible-actions" role="group" aria-label={t("downloads.bulkScopeHint", { scope: title })}>
            {canPause && <IconButton label={t("downloads.pauseAll")} busy={bulkBusy} onClick={() => batch("pause")}><LuPause /></IconButton>}
            {resumableRows.length > 0 && <IconButton label={t("downloads.resumeAll")} busy={bulkBusy} onClick={() => batch("resume")}><LuPlay /></IconButton>}
            {historicalRows.length > 0 && <Button className="library-clear-history" variant="ghost" icon={LuTrash2} disabled={bulkBusy} onClick={clearHistoryView}>{t(filter === "completed" ? "downloads.history.confirmCompleted" : filter === "failed" ? "downloads.history.confirmFailed" : "downloads.clearHistory")}</Button>}
          </div>
        )}
      </div>
      )}
      <div className="precision-library-layout">
        <div className="precision-library-main">
      <div className={`library-panel ${rows.length ? "" : "is-empty"}`}>
        {rows.length > 0 && (
          <div className="list-heading">
            <button
              type="button"
              className={`select-all-check ${selectState === "all" ? "selected" : ""}`}
              role="checkbox"
              aria-checked={
                selectState === "some" ? "mixed" : selectState === "all"
              }
              aria-label={t("downloads.selectAll")}
              disabled={!rows.length}
              onClick={selectAll}
            >
              {selectState === "some" ? (
                <LuMinus />
              ) : selectState === "all" ? (
                <LuCheck />
              ) : null}
            </button>
            <span className="heading-name">{t("downloads.fileName")}</span>
            <span className="heading-transfer">{t("downloads.transfer")}</span>
            <span className="heading-status">{t("downloads.status")}</span>
          </div>
        )}
        <div
          role={rows.length ? "list" : undefined}
          aria-label={rows.length ? title : undefined}
          className={`download-list ${rows.length > 150 ? "virtualized" : ""}`}
          onPointerDown={marquee.start}
          onClickCapture={marquee.captureClick}
        >
          {marquee.band && (
            <div
              className="download-selection-band"
              style={marquee.band}
              aria-hidden="true"
            />
          )}
          {rows.length ? (
            rows.length > 150 ? (
              <VirtualList
                items={rows}
                navigationRef={virtual}
                pinnedIndex={indices.get(focusId)}
                getKey={(item) => item.id}
                estimate={112}
                className="download-window"
                renderItem={(item, index) => (
                  <MemoDownloadRow
                    item={item}
                    tagNamesById={tagNamesById}
                    queueNamesById={queueNamesById}
                    index={index}
                    selected={selected.has(item.id)}
                    selectionMode={selectionMode}
                    onSelect={select}
                    focused={item.id === focusId}
                    onFocusRow={setFocusedId}
                    onMountFocus={onMountFocus}
                    onNavigation={onNavigation}
                    onConfirm={setConfirm}
                  />
                )}
              />
            ) : (
              rows.map((item, index) => (
                <MemoDownloadRow
                  key={item.id}
                  item={item}
                  tagNamesById={tagNamesById}
                  queueNamesById={queueNamesById}
                  index={index}
                  selected={selected.has(item.id)}
                  selectionMode={selectionMode}
                  onSelect={select}
                  focused={item.id === focusId}
                  onFocusRow={setFocusedId}
                  onMountFocus={onMountFocus}
                  onNavigation={onNavigation}
                  onConfirm={setConfirm}
                />
              ))
            )
          ) : (
            <div className="empty-state">
              <div className="empty-icon">
                {filter === "torrent" ? (
                  <LuMagnet />
                ) : filter === "completed" ? (
                  <LuCheck />
                ) : filter === "failed" ? (
                  <LuCircleAlert />
                ) : filter === "paused" ? (
                  <LuPause />
                ) : (
                  <svg className="empty-download-mark" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M7 25v7a3 3 0 0 0 3 3h20a3 3 0 0 0 3-3v-7M7 25h7l3 4h6l3-4h7" />
                    <path d="M20 5v17m-6-6 6 6 6-6" />
                  </svg>
                )}
              </div>
              <h2>{t(emptyTitleKey)}</h2>
              <p>{t(emptyDescriptionKey)}</p>
              {!search && category === "All files" && (showPausedShortcut ? (
                <Button icon={LuPause} onClick={() => useUIStore.getState().setActiveTab("paused")}>
                  {t("nav.paused")}
                </Button>
              ) : showActiveShortcut ? (
                <Button icon={LuActivity} onClick={() => useUIStore.getState().setActiveTab("active")}>
                  {t("shell.openActive")}
                </Button>
              ) : null)}
              {(filter === "all" || filter === "torrent") && !search && category === "All files" && tagFilter === "all" && queueFilter === "all" && !showActiveShortcut && !showPausedShortcut && (
                <Button
                  className="clipboard-empty-action"
                  variant="ghost"
                  icon={LuClipboardPaste}
                  onClick={() =>
                    window.dispatchEvent(new Event("downbound:paste-clipboard"))
                  }
                >
                  {t("downloads.pasteClipboard")}
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="list-footer">
          <span>
            {t("downloads.count", {
              shown: rows.length,
              total: base.length,
            })}
          </span>
          <TransferTotal rows={rows} />
        </div>
      </div>
        </div>
      </div>
      {filter === "torrent" && base.length > 0 && (
        <p className="page-footnote">
          <LuInfo />
          {t("downloads.torrentNote")}
        </p>
      )}
      <DownloadQueuesDialog
        open={queuesDialogOpen}
        downloadIds={[...selected]}
        onClose={() => setQueuesDialogOpen(false)}
      />
      <DownloadTagsDialog
        open={tagsDialogOpen}
        downloadIds={[...selected]}
        onClose={() => setTagsDialogOpen(false)}
        onTagsChanged={setDownloadTags}
      />
      {confirm && (
        <ConfirmDialog {...confirm} onClose={() => setConfirm(null)} />
      )}
    </div>
  );
}
