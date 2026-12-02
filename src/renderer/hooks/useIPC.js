import { useEffect } from "react";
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
    const cleanups = [
      api.on("downloads:changed", (downloads) =>
        useDownloadStore.getState().setDownloads(downloads),
      ),
      api.on("download:progress", ({ id, ...data }) =>
        useDownloadStore.getState().update(id, data),
      ),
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
        api
          .invoke("download:get-all")
          .then((rows) => useDownloadStore.getState().setDownloads(rows))
          .catch(() => {});
      }),
      api.on("browser:request", (request) =>
        useUIStore.getState().addRequest(request),
      ),
      api.on("menu:add-download", () => useUIStore.getState().setAddModal({})),
    ];
    return () => { cleanups.forEach((cleanup) => cleanup()); };
  }, []);
}
