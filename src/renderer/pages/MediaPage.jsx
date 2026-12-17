import MediaComparison from "../components/MediaComparison";
import VideoPreview from "../components/VideoPreview";
import ExportOptions from "../components/ExportOptions";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LuAudioLines,
  LuFilm,
  LuSearch,
  LuArrowDownToLine,
  LuCheck,
  LuLink,
  LuInfo,
  LuExternalLink,
  LuSparkles,
  LuImage,
  LuFileText,
  LuTags,
  LuCaptions,
  LuX,
} from "react-icons/lu";
import { api, errorMessage } from "../api";
import {
  Button,
  ErrorBanner,
  Field,
  FolderField,
  IconButton,
  Select,
} from "../components/ui";
import MediaMetadata from "../components/MediaMetadata";
import MediaArtwork from "../components/MediaArtwork";
import { navigateTabs } from "../utils/navigate-tabs.mjs";
import DownloadQueueSelect from "../components/DownloadQueueSelect";
import MediaToolsCard from "../components/MediaToolsCard";
import VideoSegmentSelector from "../components/VideoSegmentSelector";
import VirtualList from "../components/VirtualList";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { bytes, duration } from "../utils/format";
import { choosePlaylistFormat } from "../utils/playlist-formats.mjs";
import { applyPlaylistSelection, filterPlaylistEntries, normalizePlaylistQuality, selectedPlaylistEntries, playlistQualities } from "../features/media/playlist-selection.mts";
import { mediaRecoveryFor } from "../utils/media-recovery.mjs";
import { captureForPost } from "../utils/playback-capture.mjs";
import { isArchiveItem, isPeerTubeItem, commonsFileTitle, redditManifestIdentity } from "../utils/link-intake.mjs";
import {
  chooseMediaPreset,
  choosePreferredAudioFormat,
  choosePreferredMediaFormat,
  choosePreferredSubtitle,
  mediaAudioTrackLabel,
  mediaLanguageName,
} from "../utils/choose-media-format.mjs";
import { useI18n } from "../i18n/useI18n";
export default function MediaPage({
  tools,
  autoInstall = false,
  onToolsChanged,
}) {
  const { t, language } = useI18n();
  const [mediaToolsBusy, setMediaToolsBusy] = useState(false);
  const url = useUIStore((state) => state.mediaUrl),
    setUrl = useUIStore((state) => state.setMediaUrl),
    mediaRequest = useUIStore((state) => state.mediaRequest),
    mediaQueueId = useUIStore((state) => state.mediaQueueId),
    setMediaQueueId = useUIStore((state) => state.setMediaQueueId);
  const settings = useSettingsStore((state) => state.settings);
  const audioPreferences = {
    language: settings.mediaPreferences?.audioLanguage,
    interfaceLanguage: language,
  };
  const [showVariants, setShowVariants] = useState(false);
  const [preset, setPreset] = useState("");
  const [liveRecordingSeconds, setLiveRecordingSeconds] = useState(300);
  const [result, setResult] = useState(null),
    [selected, setSelected] = useState(null),
    [group, setGroup] = useState("video"),
    [folderOverride, setFolder] = useState(null),
    [error, setError] = useState(""),
    [mediaRecovery, setMediaRecovery] = useState(null),
    [busy, setBusy] = useState(false),
    [analysisElapsed, setAnalysisElapsed] = useState(0),
    [preview, setPreview] = useState(null),
    [observedCapture, setCaptured] = useState(null),
    [capturedBusy, setCapturedBusy] = useState(false),
    [adding, setAdding] = useState(false),
    [section, setSection] = useState("media"),
    [withSubtitles, setWithSubtitles] = useState(false),
    [allowWithoutCaptions, setAllowWithoutCaptions] = useState(false),
    [subtitleLanguage, setSubtitleLanguage] = useState(""),
    [subtitleFormat, setSubtitleFormat] = useState("vtt"),
    [segment, setSegment] = useState(null);
  const folder = folderOverride ?? settings.defaultDownloadPath ?? "";
  const [clips, setClips] = useState([]);
  useEffect(() => setClips([]), [result?.analysisId, group]);
  const [playlist, setPlaylist] = useState(null),
    [playlistSelection, setPlaylistSelection] = useState(() => new Set()),
    [playlistQuality, setPlaylistQuality] = useState(() =>
      normalizePlaylistQuality(settings.mediaPreferences?.height),
    ),
    [playlistFormat, setPlaylistFormat] = useState("video"),
    [playlistBusy, setPlaylistBusy] = useState(false),
    [playlistProgress, setPlaylistProgress] = useState(null),
    [playlistFailures, setPlaylistFailures] = useState([]);
  const playlistRequest = useRef(null);
  const captured = captureForPost(observedCapture, url);
  const playlistQueuing = playlistProgress?.phase === "queuing";
  useEffect(
    () =>
      api.on("media:playlist-progress", ({ requestId, count }) => {
        if (playlistRequest.current === requestId)
          setPlaylistProgress({ phase: "extracting", count });
      }),
    [],
  );
  const [playlistQuery, setPlaylistQuery] = useState("");
  useEffect(() => setPlaylistQuery(""), [playlist]);
  const playlistRows = useMemo(() => filterPlaylistEntries(playlist?.entries ?? [], playlistQuery), [playlist, playlistQuery]);
  const playlistGetKey = useCallback((item) => item.index, []);
  const playlistFiltered = Boolean(playlistQuery.trim());
  const updatePlaylistSelection = (action) => setPlaylistSelection(old => applyPlaylistSelection(old, playlistRows, action));
  const renderPlaylistEntry = useCallback(
    (entry) => (
      <label className={"playlist-row" + (playlistSelection.has(entry.index) ? " is-selected" : "")}>
        <input
          type="checkbox"
          checked={playlistSelection.has(entry.index)}
          disabled={playlistBusy}
          onChange={() =>
            setPlaylistSelection(old => applyPlaylistSelection(old, [entry], "invert"))
          }
        />
        <span title={entry.title}>{entry.title}</span>
        <small>{entry.duration ? duration(entry.duration) : ""}</small>
      </label>
    ),
    [playlistSelection, playlistBusy],
  );
  useEffect(
    () =>
      api.on("media:captured", (capture) => {
        if (captureForPost(capture, useUIStore.getState().mediaUrl)) {
          analysisCaptureReady.current = true;
          setCaptured(capture);
          // Let the user queue the stream already playing in their browser without
          // waiting for the full quality picker to finish its separate analysis.
          setBusy(false);
        }
      }),
    [],
  );
  const generation = useRef(0),
    lastAuto = useRef(0),
    analysisRequest = useRef(null),
    analysisCaptureReady = useRef(false);
  const analysisStartedAt = useRef(0);
  useEffect(() => {
    if (!busy) return undefined;
    const tick = () =>
      setAnalysisElapsed(
        Math.floor((Date.now() - analysisStartedAt.current) / 1000),
      );
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const cancelAnalysis = () => {
    generation.current++;
    if (analysisRequest.current) {
      api
        .invoke("media:cancel-analysis", analysisRequest.current)
        .catch(() => {});
      analysisRequest.current = null;
    }
    lastAuto.current = 0;
    setBusy(false);
  };
  const cancelPlaylist = () => {
    if (!playlistRequest.current) return;
    api
      .invoke("media:cancel-analysis", playlistRequest.current)
      .catch(() => {});
    playlistRequest.current = null;
    setPlaylistBusy(false);
    setPlaylistProgress(null);
  };
  const resetMedia = () => {
    analysisCaptureReady.current = false;
    setResult(null);
    setPreview(null);
    setCaptured(null);
    setMediaRecovery(null);
    setSelected(null);
    setSegment(null);
    setError("");
    setSection("media");
    setWithSubtitles(false);
    setAllowWithoutCaptions(false);
    setPreset("");
  };
  const editLink = (nextUrl) => {
    cancelAnalysis();
    cancelPlaylist();
    resetMedia();
    setPlaylist(null);
    setPlaylistSelection(new Set());
    setPlaylistFailures([]);
    setUrl(nextUrl);
  };
  const clearLink = () => {
    editLink("");
    document.getElementById("media-url")?.focus();
  };
  const analyze = async (event) => {
    event?.preventDefault();
    cancelPlaylist();
    if (!playlistQueuing) {
      setPlaylist(null);
      setPlaylistSelection(new Set());
      setPlaylistFailures([]);
    }
    const current = ++generation.current;
    if (analysisRequest.current)
      api
        .invoke("media:cancel-analysis", analysisRequest.current)
        .catch(() => {});
    const requestId = crypto.randomUUID();
    analysisRequest.current = requestId;
    resetMedia();
    analysisStartedAt.current = Date.now();
    setAnalysisElapsed(0);
    setBusy(true);
    try {
      if (!/^https?:\/\//i.test(url.trim()))
        throw new Error(t("media.invalidUrl"));
      const mediaUrl = url.trim();
      const source = new URL(mediaUrl);
      if (
        /^(?:www\.|m\.)?youtube\.com$/i.test(source.hostname) &&
        source.pathname === "/"
      )
        throw new Error(t("media.youtubeHome"));
      // Run quick public TikTok preview alongside extraction, not ahead of it.
      // The generation guard keeps stale requests from repainting the page.
      const formatsPromise = api.invoke(
        "media:get-formats",
        mediaUrl,
        requestId,
      );
      // Already observed browser streams do not need another webpage parse.
      // Show the direct option immediately; full qualities load separately.
      api
        .invoke("media:captured", mediaUrl)
        .then((data) => {
          if (
            current === generation.current &&
            !analysisCaptureReady.current &&
            captureForPost(data, useUIStore.getState().mediaUrl)
          ) {
            analysisCaptureReady.current = true;
            setCaptured(data);
            setBusy(false);
          }
        })
        .catch(() => {});
      if (/^https:\/\/(?:www\.|m\.)?tiktok\.com\//i.test(mediaUrl))
        api
          .invoke("media:preview", mediaUrl)
          .then((data) => {
            if (current === generation.current && data) setPreview(data);
          })
          .catch(() => {});
      const info = await formatsPromise;
      if (current !== generation.current) return;
      setResult(info);
      const preferredAudio = choosePreferredAudioFormat(
        info.formats,
        audioPreferences,
      );
      const sourceAudio = info.formats.find(
        (item) => item.originalAudio && item.language,
      );
      setAudioFormatId(preferredAudio?.formatId || "");
      setSubtitleLanguage(
        choosePreferredSubtitle(
          info.subtitles,
          settings.mediaPreferences?.subtitleLanguage,
          sourceAudio?.language,
          language,
        )?.id || "",
      );
      const preferred = choosePreferredMediaFormat(
        info.formats,
        { ...settings.mediaPreferences, interfaceLanguage: language },
        info.tools,
      );
      setGroup(preferred?.group || "video");
      setSelected(preferred?.formatId || null);
      if (!info.formats.length) setError(t("media.noFormats"));
    } catch (error) {
      if (current === generation.current && !analysisCaptureReady.current) {
        if (error?.code === "MEGA_SHARE_NOT_MEDIA") {
          useUIStore.getState().setAddModal({
            url: url.trim(),
            queueId: mediaQueueId,
          });
          return;
        }
        setError(errorMessage(error));
        setMediaRecovery(mediaRecoveryFor(error?.code));
      }
    } finally {
      if (analysisRequest.current === requestId) analysisRequest.current = null;
      if (current === generation.current) setBusy(false);
    }
  };
  const loadPlaylist = async () => {
    cancelAnalysis();
    cancelPlaylist();
    resetMedia();
    const requestId = crypto.randomUUID();
    playlistRequest.current = requestId;
    setPlaylistBusy(true);
    setPlaylistProgress({ phase: "extracting", count: 0 });
    setPlaylistFailures([]);
    setError("");
    try {
      const result = await api.invoke(
        "media:get-playlist",
        url.trim(),
        requestId,
      );
      if (playlistRequest.current !== requestId) return;
      setPlaylist(result);
      setPlaylistSelection(new Set(result.entries.map((_, index) => index)));
    } catch (error) {
      if (playlistRequest.current === requestId) setError(errorMessage(error));
    } finally {
      if (playlistRequest.current === requestId) {
        playlistRequest.current = null;
        setPlaylistBusy(false);
        setPlaylistProgress(null);
      }
    }
  };
  const queuePlaylist = async () => {
    if (!playlistSelection.size) return;
    setPlaylistBusy(true);
    setPlaylistFailures([]);
    setError("");
    const selectedEntries = selectedPlaylistEntries(playlist.entries, playlistSelection);
    const total = selectedEntries.length;
    setPlaylistProgress({ phase: "queuing", count: 0, total });
    let queued = 0;
    let skipped = 0;
    const failures = [];
    for (const [index, entry] of selectedEntries.entries()) {
      try {
        const info = await api.invoke("media:get-formats", entry.url);
        const cap =
          playlistQuality === "highest" ? Infinity : Number(playlistQuality);
        const format = choosePlaylistFormat(
          info.formats,
          playlistFormat,
          cap,
          audioPreferences,
        );
        if (!format) throw new Error(t("media.playlistNoFormat"));
        await api.invoke("media:download", {
          queueId: mediaQueueId,
          analysisId: info.analysisId,
          formatId: format.formatId,
          ...(format.mergeAudio
            ? {
                audioFormatId: choosePreferredAudioFormat(
                  info.formats,
                  audioPreferences,
                )?.formatId,
              }
            : {}),
          ...(folderOverride !== null && folderOverride !== ""
            ? { savePath: folder }
            : {}),
        });
        queued++;
      } catch (error) {
        skipped++;
        if (failures.length < 10)
          failures.push({ title: entry.title, reason: errorMessage(error) });
      }
      setPlaylistProgress({ phase: "queuing", count: index + 1, total });
    }
    setPlaylistFailures(failures);
    setPlaylistProgress(null);
    setPlaylistBusy(false);
    useUIStore
      .getState()
      .notify(
        t("media.playlistQueued", { count: queued }) +
          (skipped ? ` ${t("media.playlistSkipped", { count: skipped })}` : ""),
      );
    if (!skipped) useUIStore.getState().setActiveTab("all");
  };
  useEffect(() => {
    if (mediaRequest && lastAuto.current !== mediaRequest && url) {
      lastAuto.current = mediaRequest;
      analyze();
    }
  }, [mediaRequest]);
  useEffect(
    () => () => {
      generation.current++;
      lastAuto.current = 0;
      if (analysisRequest.current)
        api
          .invoke("media:cancel-analysis", analysisRequest.current)
          .catch(() => {});
      analysisRequest.current = null;
      if (playlistRequest.current)
        api
          .invoke("media:cancel-analysis", playlistRequest.current)
          .catch(() => {});
      playlistRequest.current = null;
    },
    [],
  );
  const format = result?.formats.find((item) => item.formatId === selected);
  const formatsInGroup = (result?.formats || []).filter(
    (item) => item.group === group,
  );
  const variantKey = (item) =>
    item.group === "video" ? item.height : `${item.ext}/${item.language}`;
  const hasVariants =
    new Set(formatsInGroup.map(variantKey)).size < formatsInGroup.length;
  const [exportOptions, setExportOptions] = useState({
    mode: "precise",
    container: "mkv",
    quality: "high",
    audio: "all",
    subtitles: false,
  });
  const [audioFormatId, setAudioFormatId] = useState("");
  const [showEditor, setShowEditor] = useState(false);
  useEffect(() => setShowEditor(false), [result?.analysisId]);
  const canTrim =
    group === "video" &&
    result?.duration > 0 &&
    !result.live &&
    !result.directDownloadOnly && result.tools.ffmpeg;
  const editorOpen = showEditor && canTrim && section === "media";
  const editor = useRef(null);
  const formatList = useRef(null);
  const returnToTrim = useRef(false);
  useEffect(() => {
    if (editorOpen) {
      editor.current?.focus({ preventScroll: true });
      editor.current?.scrollIntoView({ block: "start" });
    } else if (returnToTrim.current) {
      returnToTrim.current = false;
      document.getElementById("open-media-trim")?.focus();
    }
  }, [editorOpen]);
  useEffect(() => {
    const list = formatList.current;
    const selectedRow = list?.querySelector(".format-option.selected");
    if (!selectedRow) return;
    const bounds = list.getBoundingClientRect();
    const row = selectedRow.getBoundingClientRect();
    if (row.top < bounds.top || row.bottom > bounds.bottom)
      list.scrollTop += row.top - bounds.top;
  }, [selected, result?.analysisId, section, showVariants, editorOpen]);
  const partialSegment = group === "video" && !!segment;
  const useCompanion = group === "video" && withSubtitles;
  const selectedAudio = format?.mergeAudio
    ? result.formats.find((item) => item.formatId === audioFormatId)
    : format?.hasAudio
      ? format
      : null;
  const audioLabel = (item) =>
    [
      mediaLanguageName(item?.language, language),
      item?.originalAudio && t("media.originalAudio"),
    ]
      .filter(Boolean)
      .join(" Â· ");
  const presets =
    result?.formats.length > 1 && group === "video" && !partialSegment
      ? ["best", "compatible", "small"]
          .map((name) => ({
            name,
            choice: chooseMediaPreset(
              result.formats,
              name,
              result.tools,
              audioPreferences,
            ),
          }))
          .filter(({ choice }) => choice)
      : [];
  const addCaptured = async () => {
    if (!captureForPost(captured, useUIStore.getState().mediaUrl)) return;
    const current = generation.current;
    setCapturedBusy(true);
    setError("");
    try {
      await api.invoke("media:download-captured", {
        queueId: mediaQueueId,
        pageUrl: captured.postUrl,
        captureId: captured.id,
        posterUrl: preview?.thumbnail || null,
        ...(folderOverride !== null && folderOverride !== ""
          ? { savePath: folder }
          : {}),
      });
      useUIStore.getState().notify("Browser playback queued for download.");
      if (
        current === generation.current &&
        captureForPost(captured, useUIStore.getState().mediaUrl)
      )
        useUIStore.getState().setActiveTab("all");
    } catch (cause) {
      if (
        current !== generation.current ||
        !captureForPost(captured, useUIStore.getState().mediaUrl)
      )
        return;
      setError(errorMessage(cause));
      // Keep the regular format picker available after a stream expires.
      setCaptured(null);
    } finally {
      setCapturedBusy(false);
    }
  };
  const add = async () => {
    setAdding(true);
    setError("");
    try {
      const receipt = await api.invoke("media:download", {
        queueId: mediaQueueId,
        analysisId: result.analysisId,
        formatId: format.formatId,
        ...(format.liveRecording?{liveRecordingSeconds}:{}),
        audioFormatId: format.mergeAudio ? audioFormatId : undefined,
        ...(segment && group === "video"
          ? {
              segment,
              exportOptions,
              audioFormatId: format.mergeAudio ? audioFormatId : undefined,
            }
          : {}),
        ...(useCompanion && subtitleLanguage
          ? {
              subtitle: {
                languageId: subtitleLanguage,
                format: subtitleFormat,
                allowWithoutCaptions,
              },
            }
          : {}),
        ...(folderOverride !== null && folderOverride !== ""
          ? { savePath: folder }
          : {}),
      });
      if (receipt?.subtitleQueued === false) {
        setSection("subtitles");
        setError(t("media.companionNotQueued"));
        return;
      }
      useUIStore
        .getState()
        .notify(
          partialSegment
            ? t("media.segment.queued")
            : useCompanion
              ? t("media.addedWithSubtitles")
              : t("media.added"),
        );
      useUIStore.getState().setActiveTab("all");
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setAdding(false);
    }
  };
  const queueClips = async () => {
    if (!clips.length || adding || !format || !folder) return;
    const current = generation.current;
    setAdding(true);
    setError("");
    try {
      const results = await api.invoke("media:download-clips", {
        analysisId: result.analysisId, formatId: format.formatId,
        audioFormatId: format.mergeAudio ? audioFormatId : undefined,
        segments: clips, exportOptions, queueId: mediaQueueId,
        ...(folderOverride !== null && folderOverride !== "" ? { savePath: folder } : {}),
        ...(useCompanion && subtitleLanguage ? { subtitle: {
          languageId: subtitleLanguage, format: subtitleFormat, allowWithoutCaptions,
        }} : {}),
      });
      if (generation.current !== current) return;
      const failed = results.filter(item => !item.ok);
      setClips(failed.map(item => clips[item.index]));
      useUIStore.getState().notify(t("trim.clipsQueued", { count: results.length - failed.length, total: results.length }));
      if (failed.length) setError(failed.map(item => (item.index + 1) + ": " + item.error).join("; "));
    } catch (cause) { if (generation.current === current) setError(errorMessage(cause)); }
    finally { setAdding(false); }
  };
  const downloadButton = (
    <Button
      variant="primary"
      icon={LuArrowDownToLine}
      busy={adding}
      disabled={
        !format ||
        !folder ||
        (useCompanion && !subtitleLanguage) ||
        (format.mergeAudio && !result.tools.ffmpeg)
      }
      onClick={add}
    >
      {t(
        partialSegment
          ? "media.segment.download"
          : group === "audio"
            ? "media.downloadAudio"
            : "media.downloadVideo",
      )}
    </Button>
  );
  const destinationField = (
    <div className="media-destination-options">
      <FolderField value={folder} onChange={setFolder} id="media-folder" />
      <DownloadQueueSelect
        id="media-download-queue"
        value={mediaQueueId}
        onChange={setMediaQueueId}
        disabled={busy || adding || capturedBusy || playlistBusy}
      />
    </div>
  );
  const audioTrackName = (item) =>
    mediaAudioTrackLabel(item, language, t("media.originalAudio"));
  const audioTrackField = format?.mergeAudio && (
    <label className="media-audio-track">
      {t("trim.audioTrack")}
      <Select
        value={audioFormatId}
        title={selectedAudio ? audioTrackName(selectedAudio) : undefined}
        onChange={(event) => {
          setAudioFormatId(event.target.value);
          setPreset("");
        }}
      >
        <option value="">{t("trim.autoAudio")}</option>
        {result.formats
          .filter((item) => item.group === "audio")
          .map((item) => (
            <option value={item.formatId} key={item.formatId}>
              {audioTrackName(item)}
            </option>
          ))}
      </Select>
    </label>
  );
  const subtitleOptions = group === "video" && result?.subtitles.length > 0 && (
    <div className="subtitle-companion">
      <label>
        <input
          type="checkbox"
          checked={withSubtitles}
          onChange={(event) => setWithSubtitles(event.target.checked)}
        />
        {partialSegment
          ? t("trim.includeCaptions")
          : t("media.includeSubtitles")}
      </label>
      {withSubtitles && (
        <div>
          <Select
            aria-label={t("media.subtitleLanguage")}
            value={subtitleLanguage}
            onChange={(event) => setSubtitleLanguage(event.target.value)}
          >
            <option value="">{t("media.chooseSubtitle")}</option>
            {result.subtitles.map((subtitle) => (
              <option key={subtitle.id} value={subtitle.id}>
                {subtitle.name}
                {subtitle.automatic ? t("media.autoSuffix") : ""}
              </option>
            ))}
          </Select>
          <Select
            aria-label={t("media.subtitleFormat")}
            value={subtitleFormat}
            onChange={(event) => setSubtitleFormat(event.target.value)}
          >
            <option value="vtt">VTT</option>
            <option value="srt">SRT</option>
          </Select>
        </div>
      )}
      {withSubtitles && partialSegment && (
        <label>
          <input
            type="checkbox"
            checked={allowWithoutCaptions}
            onChange={(event) => setAllowWithoutCaptions(event.target.checked)}
          />
          {t("media.allowWithoutCaptions")}
        </label>
      )}
    </div>
  );
  return (
    <div className="page media-page">
      <h1 className="visually-hidden">{t("media.title")}</h1>
      <form className="media-search-panel" onSubmit={analyze}>
        <div className="field">
          <div className="media-intake-heading">
            <label htmlFor="media-url">{t("media.pageLabel")}</label>
        <span className={`engine-label ${tools.ytdlp ? "ready" : "optional"}`} role="status">
          <span className="status-dot" />
          {tools.ytdlp
            ? t("media.engineReady")
            : mediaToolsBusy
              ? t("media.toolsCard.preparing")
              : t("media.engineMissing")}
        </span>
          </div>
          <div className="media-search">
            <LuLink />
            <div className="media-field">
              <input
                id="media-url"
                type="url"
                required
                dir="ltr"
                placeholder={t("media.urlPlaceholder")}
                value={url}
                onChange={(event) => editLink(event.target.value)}
                disabled={playlistQueuing}
                spellCheck="false"
                autoComplete="off"
              />
              {url && (
                <button
                  type="button"
                  className="clear-link"
                  title={t("media.clearLink")}
                  aria-label={t("media.clearLink")}
                  onClick={clearLink}
                  disabled={playlistQueuing}
                >
                  <LuX />
                </button>
              )}
            </div>
            <Button
              type="submit"
              icon={LuSearch}
              variant="primary"
              busy={busy}
              disabled={!url.trim() || (!tools.ytdlp && !isArchiveItem(url.trim()) && !isPeerTubeItem(url.trim()) && !commonsFileTitle(url.trim()) && !redditManifestIdentity(url.trim())) || playlistQueuing}
            >
              {t("media.analyze")}
            </Button>
            <Button
              type="button"
              icon={LuFilm}
              busy={playlistBusy}
              disabled={!url.trim() || !tools.ytdlp || isArchiveItem(url.trim()) || isPeerTubeItem(url.trim()) || Boolean(commonsFileTitle(url.trim())) || Boolean(redditManifestIdentity(url.trim()))}
              onClick={loadPlaylist}
            >
              {t("media.loadPlaylist")}
            </Button>
          </div>
        </div>
        <div className="media-search-note">
          <span>{t("media.disclaimer")}</span>
        </div>
      </form>
      {!tools.ytdlp && (
        <>
          <MediaToolsCard
            autoInstall={autoInstall}
            onBusyChange={setMediaToolsBusy}
            onInstalled={(status) =>
              onToolsChanged?.({ ...tools, ytdlp: status.available === true })
            }
          />

        </>
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {error && mediaRecovery && (
        <section className="media-recovery" role="status" aria-live="polite">
          <div>
            <strong>{t("media.recovery.title")}</strong>
            <p>{t(mediaRecovery.messageKey)}</p>
          </div>
          {mediaRecovery.retryable && (
            <Button busy={busy} onClick={() => analyze()}>
              {t("media.recovery.retry")}
            </Button>
          )}
        </section>
      )}
      {playlistProgress && (
        <div className="playlist-progress" role="status">
          <span>
            {t(
              playlistProgress.phase === "extracting"
                ? "media.playlistExtracting"
                : "media.playlistQueuing",
              playlistProgress,
            )}
          </span>
          <progress
            aria-label={t("media.playlistProgress")}
            {...(playlistProgress.total
              ? { max: playlistProgress.total, value: playlistProgress.count }
              : {})}
          />
        </div>
      )}
      {playlist && (
        <section className="playlist-panel">
          <div className="playlist-heading">
            <div>
              <h2>{playlist.title}</h2>
              <p>
                {t("media.playlistCount", { count: playlist.entries.length })}
              </p>
            </div>
            <Button
              variant="primary"
              busy={playlistBusy}
              disabled={!playlistSelection.size}
              onClick={queuePlaylist}
            >
              {t("media.queueSelected", { count: playlistSelection.size })}
            </Button>
          </div>
          <div className="playlist-toolbar">
            <div className="playlist-selection-controls">
            <Button
              variant="ghost"
              disabled={playlistBusy || !playlistRows.length}
              onClick={() => updatePlaylistSelection("select")}
            >
              {t(playlistFiltered ? "media.selectResults" : "media.selectAll")}
            </Button>
            <Button
              variant="ghost"
              disabled={playlistBusy || !playlistRows.length}
              onClick={() => updatePlaylistSelection("deselect")}
            >
              {t(playlistFiltered ? "media.deselectResults" : "media.deselectAll")}
            </Button>
            <Button
              variant="ghost"
              disabled={playlistBusy || !playlistRows.length}
              onClick={() => updatePlaylistSelection("invert")}
            >
              {t(playlistFiltered ? "media.invertResults" : "media.invertSelection")}
            </Button>
            </div>
            <div className="playlist-format-controls">
            <label>
              {t("media.playlistFormat")}
              <Select
                disabled={playlistBusy}
                value={playlistFormat}
                onChange={(event) => setPlaylistFormat(event.target.value)}
              >
                <option value="video">{t("media.playlistBestVideo")}</option>
                <option value="mp4">MP4</option>
                <option value="webm">WebM</option>
                <option value="audio">{t("media.playlistBestAudio")}</option>
                <option value="m4a">M4A</option>
                <option value="opus">Opus</option>
              </Select>
            </label>
            <label>
              {t("media.applyQuality")}{" "}
              <Select
                disabled={playlistBusy || ["audio", "m4a", "opus"].includes(playlistFormat)}
                value={playlistQuality}
                onChange={(event) => setPlaylistQuality(event.target.value)}
              >
                {playlistQualities.map(quality => (
                  <option key={quality} value={quality}>
                    {quality === "highest" ? t("media.playlistHighest") : quality + "p"}
                  </option>
                ))}
              </Select>
            </label>
            </div>
          </div>
          {!!playlistFailures.length && (
            <ul className="playlist-errors">
              {playlistFailures.map((entry, index) => (
                <li key={index}>
                  <strong>{entry.title}</strong> <span>{entry.reason}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="playlist-list-tools">
            <div className="playlist-search"><LuSearch aria-hidden="true" /><input type="search" aria-label={t("media.searchPlaylist")} placeholder={t("media.searchPlaylist")} value={playlistQuery} onChange={event => setPlaylistQuery(event.target.value)} /></div>
            {playlistFiltered && <span role="status">{t("media.playlistVisible", { shown: playlistRows.length, total: playlist.entries.length })}</span>}
          </div>
          {playlistRows.length ? <VirtualList
            key={playlistQuery}
            items={playlistRows}
            getKey={playlistGetKey}
            estimate={54}
            className="playlist-list"
            renderItem={renderPlaylistEntry}
          /> : <p className="playlist-no-results">{t("media.playlistNoMatches")}</p>}
        </section>
      )}
      {captured && (
        <section
          className="media-capture-option"
          aria-label="Detected TikTok playback"
        >
          <div className="media-capture-description">
            <span className="eyebrow">FAST PLAYBACK CAPTURE</span>
            <strong>Ready from your browser</strong>
            <span>
              Download the stream TikTok is currently playing without waiting
              for full format analysis.
            </span>
            <small>
              Current playback quality only Â· Other qualities load separately Â·
              The stream may expire.
            </small>
          </div>
          <Button
            variant="primary"
            icon={LuArrowDownToLine}
            busy={capturedBusy}
            onClick={addCaptured}
          >
            Download now
          </Button>
        </section>
      )}
      {busy && (
        <div className="analysis-loading" role="status" aria-live="polite">
          {preview && (
            <div className="quick-media-preview">
              <img
                src={preview.thumbnail}
                alt={t("media.previewAlt")}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={(event) => {
                  event.currentTarget.hidden = true;
                }}
              />
              <div>
                <span className="eyebrow">TikTok</span>
                <strong>
                  {preview.title || preview.author || "TikTok video"}
                </strong>
                {preview.author && <small>{preview.author}</small>}
              </div>
            </div>
          )}
          <div className="loader-ring" />
          <h2>
            {captured
              ? "More quality options loading"
              : t("media.loadingTitle")}
          </h2>
          <p>
            {captured
              ? "Your browser playback is ready to download above. Additional formats are loading in the background."
              : t("media.loadingText")}
          </p>
          <span>
            {t("media.loadingNote")} Â· {analysisElapsed}s
          </span>
          <Button variant="ghost" onClick={cancelAnalysis}>
            {t("media.cancelAnalysis")}
          </Button>
        </div>
      )}
      {!busy && result && (
        <section className="media-result">
          <div className="media-result-header">
            <MediaArtwork key={result.thumbnail || "no-artwork"} src={result.thumbnail} alt={t("media.previewAlt")} className="media-thumbnail" />
            <div>
              <span className="eyebrow">
                {result.extractor || t("media.source")}{" "}
                {result.duration ? `Â· ${duration(result.duration)}` : ""}
              </span>
              <h2>{result.title}</h2>
            </div>
          </div>
          <div
            className="media-section-tabs"
            role="tablist"
            aria-label={t("media.toolsLabel")}
            onKeyDown={navigateTabs}
          >
            {[
              ["media", LuFilm, "media.tab.media", result.formats.length],
              [
                "thumbnails",
                LuImage,
                "media.tab.thumbnails",
                result.thumbnails.length,
              ],
              [
                "description",
                LuFileText,
                "media.tab.description",
                result.description ? null : 0,
              ],
              ["tags", LuTags, "media.tab.tags", result.tags.length],
              [
                "subtitles",
                LuCaptions,
                "media.tab.subtitles",
                result.subtitles.length,
              ],
            ]
              .filter(([id, , , count]) => id === "media" || count !== 0)
              .map(([id, Icon, labelKey, count]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={section === id}
                  id={"media-tab-" + id}
                  aria-controls={"media-panel-" + id}
                  tabIndex={section === id ? 0 : -1}
                  onClick={() => setSection(id)}
                >
                  <Icon />
                  {t(labelKey)}
                  {count != null && <span>{count}</span>}
                </button>
              ))}
          </div>
          {["media","thumbnails","description","tags","subtitles"].filter(id => id !== section).map(id => <div key={id} id={"media-panel-" + id} hidden />)}
          <div id={"media-panel-" + section} role="tabpanel" aria-labelledby={"media-tab-" + section} tabIndex={0}>
          {section === "media" && !editorOpen && (
            <div className="media-result-body">
              <div className="format-panel">
                {new Set(result.formats.map((item) => item.group)).size > 1 && (
                  <div
                    className="format-tabs"
                    role="group"
                    aria-label={t("media.formatTypeLabel")}
                  >
                    {[
                      ["video", LuFilm, "media.video"],
                      ["audio", LuAudioLines, "media.audioOnly"],
                    ].map(([key, Icon, labelKey]) => (
                      <button
                        aria-pressed={group === key}
                        key={key}
                        onClick={() => {
                          if (group === key) return;
                          setGroup(key);
                          setPreset("");
                          if (key !== "video") setSegment(null);
                          const first =
                            key === "audio"
                              ? choosePreferredAudioFormat(
                                  result.formats,
                                  audioPreferences,
                                )
                              : choosePreferredMediaFormat(
                                  result.formats.filter(
                                    (item) => item.group === key,
                                  ),
                                  settings.mediaPreferences,
                                  result.tools,
                                );
                          setSelected(first?.formatId || null);
                        }}
                      >
                        <Icon />
                        {t(labelKey)}
                        <span>
                          {
                            result.formats.filter((item) => item.group === key)
                              .length
                          }
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {(presets.length > 0 || hasVariants) && (
                  <div className="format-variants">
                    {presets.length > 0 && (
                      <Select
                        aria-label={t("media.presetLabel")}
                        value={preset}
                        onChange={(event) => {
                          const choice = presets.find(
                            ({ name }) => name === event.target.value,
                          );
                          setPreset(choice?.name || "");
                          if (choice?.choice) {
                            setSelected(choice.choice.format.formatId);
                            setAudioFormatId(
                              choice.choice.audio?.formatId || "",
                            );
                          }
                        }}
                      >
                        <option value="">{t("media.presetLabel")}</option>
                        {presets.map(({ name }) => (
                          <option key={name} value={name}>
                            {t("media.preset." + name)}
                          </option>
                        ))}
                      </Select>
                    )}
                    {hasVariants && (
                      <Button
                        title={
                          group === "video" ? t("enhance.codecNote") : undefined
                        }
                        onClick={() => setShowVariants((v) => !v)}
                      >
                        {t(
                          showVariants
                            ? "enhance.hideVariants"
                            : "enhance.showVariants",
                        )}
                      </Button>
                    )}
                  </div>
                )}
                <MediaComparison key={result.analysisId+":"+group} formats={formatsInGroup} selected={selected} ffmpeg={result.tools.ffmpeg} onSelect={id=>{setSelected(id);setPreset("");}} />
                <div className="format-heading">
                  <span>{t("media.qualityFormat")}</span>
                  <span>{t("media.size")}</span>
                </div>
                <div
                  className="format-list"
                  ref={formatList}
                  role="radiogroup"
                  aria-label={t("media.formatGroup", {
                    group: t(
                      group === "audio" ? "media.audioOnly" : "media.video",
                    ),
                  })}
                >
                  {formatsInGroup
                    .filter(
                      (item, index, list) =>
                        showVariants ||
                        item.formatId === selected ||
                        list.findIndex(
                          (format) => variantKey(format) === variantKey(item),
                        ) === index,
                    )
                    .map((item) => (
                      <label
                        key={item.formatId}
                        className={`format-option ${selected === item.formatId ? "selected" : ""} ${item.mergeAudio && !result.tools.ffmpeg ? "unavailable" : ""}`}
                      >
                        <input
                          type="radio"
                          name="media-format"
                          value={item.formatId}
                          checked={selected === item.formatId}
                          disabled={item.mergeAudio && !result.tools.ffmpeg}
                          onChange={() => {
                            setSelected(item.formatId);
                            setPreset("");
                          }}
                        />
                        <span className="format-radio">
                          <LuCheck />
                        </span>
                        <div className="format-description">
                          <strong>
                            {item.quality} <span>{item.ext.toUpperCase()}</span>
                            {item.fps > 30 && <span>{item.fps} FPS</span>}
                          </strong>
                          <span className="format-meta">
                            {[
                              item.vcodec?.split(".")[0],
                              (item.mergeAudio && selected === item.formatId
                                ? selectedAudio?.acodec
                                : item.acodec
                              )?.split(".")[0],
                              audioLabel(
                                item.mergeAudio && selected === item.formatId
                                  ? selectedAudio
                                  : item,
                              ),
                              item.mergeAudio
                                ? t("media.audioMerged")
                                : item.hasVideo
                                  ? item.audioUnknown
                                    ? t("media.audioNotReported")
                                    : item.hasAudio
                                      ? t("media.videoAudio")
                                      : t("media.videoOnlyNoAudio")
                                  : item.audioChannels
                                    ? t("media.channels", {
                                        count: item.audioChannels,
                                      })
                                    : t("media.audioStream"),
                            ]
                              .filter(Boolean)
                              .join(" Â· ")}
                          </span>
                        </div>
                        <span className="format-size">
                          {item.filesize
                            ? `${item.approximateSize ? "â‰ˆ " : ""}${bytes(item.filesize)}`
                            : t("media.unknownSize")}
                          {item.mergeAudio && item.filesize ? (
                            <small>{t("media.plusAudio")}</small>
                          ) : null}
                        </span>
                      </label>
                    ))}
                  {!result.formats.some((item) => item.group === group) && (
                    <div className="format-empty">
                      {t("media.noGroupFormats", {
                        group: t(
                          group === "audio"
                            ? "media.groupAudio"
                            : "media.groupVideo",
                        ),
                      })}
                    </div>
                  )}
                </div>
                <p className="format-footnote">
                  <LuInfo />
                  {t("media.formatFootnote")}
                </p>
              </div>
              <aside className="media-output">
                <div className="media-output-heading">
                  <div className="eyebrow">{t("media.yourDownload")}</div>
                  <div className="selected-quality">
                    {format?.quality || t("media.chooseFormat")}
                    <span>{format?.ext.toUpperCase()}</span>
                  </div>
                </div>
                <div className="media-output-action">{downloadButton}</div>
                <div className="media-output-controls">
                  <dl>
                    <div>
                      <dt>{t("media.content")}</dt>
                      <dd>
                        {format?.group === "audio"
                          ? t("media.audioOnlyContent")
                          : format?.audioUnknown
                            ? t("media.tracksUnreported")
                            : format?.hasAudio || format?.mergeAudio
                              ? t("media.videoWithAudio")
                              : t("media.videoOnly")}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("media.audio")}</dt>
                      <dd>
                        {format?.mergeAudio
                          ? t("media.mergedFfmpeg")
                          : format?.hasAudio
                            ? t("media.included")
                            : format?.audioUnknown
                              ? t("media.audioNotReported")
                              : "â€”"}
                        {audioLabel(selectedAudio) && (
                          <small> Â· {audioLabel(selectedAudio)}</small>
                        )}
                      </dd>
                    </div>
                    {(format?.vcodec || selectedAudio?.acodec) && (
                      <div>
                        <dt>{t("media.codecs")}</dt>
                        <dd>
                          {[format?.vcodec, selectedAudio?.acodec]
                            .filter(Boolean)
                            .map((codec) => codec.split(".")[0])
                            .join(" Â· ")}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>{t("media.fileSize")}</dt>
                      <dd>
                        {format?.filesize
                          ? `${format.approximateSize ? "â‰ˆ " : ""}${bytes(format.filesize)}${format.mergeAudio ? ` ${t("media.plusAudio")}` : ""}`
                          : t("common.notProvided")}
                      </dd>
                    </div>
                  </dl>
                  {destinationField}
                  {audioTrackField}
                  {format?.liveRecording && <label className="field">{t("media.recordingDuration")}<Select value={liveRecordingSeconds} onChange={event=>setLiveRecordingSeconds(Number(event.target.value))}>{[60,300,900,1800,3600].map(seconds=><option key={seconds} value={seconds}>{seconds/60} min</option>)}</Select><small>{t(format.providerLiveRecording ? "media.providerRecordingNotice" : "media.recordingNotice")}</small></label>}
                  {canTrim && (
                    <Button
                      id="open-media-trim"
                      onClick={() => setShowEditor(true)}
                    >
                      {t("trim.openEditor")}
                    </Button>
                  )}
                  {!result.directDownloadOnly && group === "video" && (result.live || !result.duration) && (
                    <div className="segment-unavailable">
                      {result.live
                        ? t("media.segment.liveUnavailable")
                        : t("media.segment.durationUnavailable")}
                    </div>
                  )}
                  {!result.directDownloadOnly && group === "video" &&
                    result.duration >= 1 &&
                    !result.live &&
                    !result.tools.ffmpeg && (
                      <div className="segment-unavailable">
                        {t("media.segment.ffmpegUnavailable")}
                      </div>
                    )}
                  {subtitleOptions}
                  {result.directDownloadOnly && !format?.liveRecording && (
                    <div className="segment-unavailable">{t("media.originalFileOnly")}</div>
                  )}
                  {!result.directDownloadOnly && !result.tools.ffmpeg && (
                    <div className="small-warning">
                      {t("media.ffmpegMissing")}
                    </div>
                  )}
                </div>
              </aside>
            </div>
          )}
          {editorOpen && (
            <section
              id="media-segment-editor"
              className="media-editor"
              ref={editor}
              tabIndex={-1}
              aria-label={t("media.segment.title")}
            >
              <VideoPreview
                result={result}
                format={format}
                segment={segment}
                onChange={setSegment}
              />
              <VideoSegmentSelector
                fps={format?.fps || 30}
                duration={result.duration}
                value={segment}
                onChange={setSegment}
              />
              {(segment || clips.length > 0) && (
                <ExportOptions
                  value={exportOptions}
                  onChange={setExportOptions}
                  format={format}
                  result={result}
                  segment={segment || clips[0]}
                  audioFormatId={audioFormatId}
                  onAudioChange={(next) => {
                    setAudioFormatId(next);
                    setPreset("");
                  }}
                />
              )}
              <section className="clip-batch" aria-label={t("trim.clips")}>
                <h3>{t("trim.clips")}</h3>
                <p>{t("trim.clipsNote")}</p>
                <Button disabled={adding || !segment || clips.length >= 20 ||
                  clips.some(clip => clip.start === segment.start && clip.end === segment.end)}
                  onClick={() => setClips(current => [...current, {...segment}])}>{t("trim.addClip")}</Button>
                {clips.map((clip, index) => (
                  <div className="clip-batch-row" key={clip.start + ":" + clip.end}>
                    <bdi>{index+1}. {clip.start.toFixed(3)} s â€” {clip.end.toFixed(3)} s</bdi>
                    <div className="workflow-actions">
                      <Button disabled={adding || index===0} onClick={() => setClips(current => {
                        const next = [...current]; [next[index-1],next[index]]=[next[index],next[index-1]]; return next;
                      })}>{t("workflow.moveUp")}</Button>
                      <Button disabled={adding || index===clips.length-1} onClick={() => setClips(current => {
                        const next = [...current]; [next[index+1],next[index]]=[next[index],next[index+1]]; return next;
                      })}>{t("workflow.moveDown")}</Button>
                      <Button disabled={adding} onClick={() => setClips(current => current.filter((_,i)=>i!==index))}>{t("trim.removeClip")}</Button>
                    </div>
                  </div>
                ))}
                <Button variant="primary" busy={adding} disabled={!clips.length || !format || !folder ||
                  (useCompanion && !subtitleLanguage) || !result.tools.ffmpeg} onClick={queueClips}>
                  {t("trim.queueClips", {count: clips.length})}
                </Button>
              </section>
              <div className="media-editor-options">
                {destinationField}
                {!partialSegment && audioTrackField}
                {subtitleOptions}
              </div>
              <div className="media-editor-actions">
                {downloadButton}
                <Button
                  onClick={() => {
                    returnToTrim.current = true;
                    setShowEditor(false);
                  }}
                >
                  {t("trim.closeEditor")}
                </Button>
              </div>
            </section>
          )}
          {section !== "media" && (
            <MediaMetadata
              section={section}
              result={result}
              queueId={mediaQueueId}
              savePath={
                folderOverride !== null && folderOverride !== "" ? folder : undefined
              }
              onError={setError}
            />
          )}
          </div>
        </section>
      )}
      {!busy && !result && !error && (
        <div className="media-idle-note">
          <p>{t("media.availabilityNote")} {t("media.privateNote")}</p>
        </div>
      )}
    </div>
  );
}
