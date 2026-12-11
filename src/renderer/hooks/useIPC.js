import { useEffect } from "react";
import { createDownloadFeed } from "../utils/download-feed.mjs";
import { playCompletionSound } from "../utils/completion-sounds";
import { api } from "../api";
import useDownloadStore from "../stores/useDownloadStore";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { translate } from "../i18n";
import { isTorrentAddress } from "../utils/torrent-file-action.mjs";
export function useIPC() {
  useEffect(() => {
    const onCompletionAlert = ({ count, latest, toast, sound }) => {
      const settings = useSettingsStore.getState().settings;
      if (toast && settings.notifications)
        useUIStore.getState().notify(translate(settings.language, count === 1 ? "workflow.downloaded" : "notifications.completedBatch", { name: latest, count }));
      if (sound && settings.completionSound)
        playCompletionSound(settings.completionSoundStyle || "classic", settings.completionSoundVolume);
    };
    const feed = createDownloadFeed({
      visible: () => document.visibilityState === "visible",
      fetchRows: () => api.invoke("download:get-all"),
      replaceRows: (rows) => useDownloadStore.getState().setDownloads(rows),
      updateRows: (updates) => useDownloadStore.getState().updateBatch(updates),
      onError: (error) => console.warn("Download list refresh failed:", error?.message),
    });
    const wake = () => feed.visibilityChanged();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    const cleanups = [
      api.on("downloads:changed", feed.snapshot),
      api.on("download:progress", (update) => feed.progress([update])),
      api.on("download:progress-batch", feed.progress),
      api.on("download:completion-alert", onCompletionAlert),
      api.on("download:error", (data) => {
        const requiresAuthentication =
          data.code === "AUTH_REQUIRED" ||
          /^Authentication required:/.test(data.error || "");
        if (
          requiresAuthentication ||
          !["all", "active", "failed", "paused"].includes(useUIStore.getState().activeTab)
        )
          useUIStore.getState().notify(data.error, "error");
      }),
      api.on("media:social-batch-progress", ({ queued, skipped, total }) => {
        if (queued + skipped !== total) return;
        const language = useSettingsStore.getState().settings.language;
        useUIStore
          .getState()
          .notify(
            translate(language, "media.socialBatchResult", { queued, skipped }),
            queued ? undefined : "error",
          );
      }),
      api.on("settings:changed", (settings) =>
        useSettingsStore.getState().setSettings(settings),
      ),
      api.on("browser:handoff", (request) => {
        if (request.id) useUIStore.getState().highlightDownload(request.id);
        document.documentElement.dataset.uiIdle = "false";
        if (request.kind !== "media" || isTorrentAddress(request.url, request.filename))
          useUIStore.getState().setActiveTab("all");
        feed.refresh();
      }),
      api.on("browser:request", (request) =>
        useUIStore.getState().addRequest(request),
      ),
      api.on("menu:add-download", () => useUIStore.getState().setAddModal({})),
    ];
    return () => {
      feed.dispose();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      cleanups.forEach((cleanup) => cleanup());
    };
  }, []);
}
