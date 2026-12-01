import React, { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../api";
import useDownloadQueueStore from "../stores/useDownloadQueueStore";
import useDownloadStore from "../stores/useDownloadStore";
import useSettingsStore from "../stores/useSettingsStore";
import useUIStore from "../stores/useUIStore";
import { useI18n } from "../i18n/useI18n";
import {
  Button,
  Dialog,
  ErrorBanner,
  Field,
  FolderField,
  Select,
} from "./ui";

const DEFAULT_QUEUE_ID = "default";
const QUEUE_CATEGORIES = [
  ["Video", "downloads.category.video"],
  ["Audio", "downloads.category.audio"],
  ["Images", "downloads.category.images"],
  ["Documents", "downloads.category.documents"],
  ["Archives", "downloads.category.archives"],
  ["Applications", "downloads.category.applications"],
  ["Torrents", "downloads.torrent.title"],
  ["Other", "downloads.category.other"],
];
const SETTINGS_DEFAULTS = {
  priority: 0,
  maxConcurrentDownloads: 3,
  speedLimit: 0,
  scheduleEnabled: false,
  scheduleStartMinute: 0,
  scheduleEndMinute: 360,
  defaultDownloadPath: "",
  destinationRules: {},
  organizeByType: false,
  automaticProgression: true,
};

function timeValue(minutes = 0) {
  const value = ((Number(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function timeMinutes(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return 0;
  return Math.min(1439, Number(match[1]) * 60 + Number(match[2]));
}

export default function DownloadQueuesDialog({
  open,
  downloadIds = [],
  onClose,
}) {
  const { t } = useI18n();
  const queues = useDownloadQueueStore((state) => state.queues);
  const loaded = useDownloadQueueStore((state) => state.loaded);
  const load = useDownloadQueueStore((state) => state.load);
  const settings = useSettingsStore((state) => state.settings);
  const saveGlobal = useSettingsStore((state) => state.save);
  const [queueId, setQueueId] = useState(DEFAULT_QUEUE_ID);
  const [createName, setCreateName] = useState("");
  const [renameName, setRenameName] = useState("");
  const [draft, setDraft] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const queue = useMemo(
    () => queues.find((entry) => entry.id === queueId),
    [queues, queueId],
  );

  useEffect(() => {
    if (open) load(true).catch((cause) => setError(errorMessage(cause)));
  }, [open, load]);

  useEffect(() => {
    if (!loaded || !queues.length) return;
    if (!queues.some((entry) => entry.id === queueId))
      setQueueId(DEFAULT_QUEUE_ID);
  }, [loaded, queues, queueId]);

  useEffect(() => {
    if (!queue) return;
    setRenameName(queue.name);
    setDraft({
      ...SETTINGS_DEFAULTS,
      defaultDownloadPath: settings.defaultDownloadPath || "",
      organizeByType: settings.organizeByType === true,
      ...queue.settings,
      ...(queue.id === DEFAULT_QUEUE_ID ? { defaultDownloadPath: settings.defaultDownloadPath || "" } : {}),
      destinationRules: { ...(queue.settings?.destinationRules || {}) },
    });
    setConfirmDelete(false);
  }, [queue, settings.defaultDownloadPath, settings.organizeByType]);

  const run = async (key, operation) => {
    setBusy(key);
    setError("");
    try {
      return await operation();
    } catch (cause) {
      setError(errorMessage(cause));
      return null;
    } finally {
      setBusy("");
    }
  };

  const createQueue = () => run("create", async () => {
    const created = await api.invoke("download-queues:create", {
      name: createName,
    });
    await load(true);
    setCreateName("");
    setQueueId(created.id);
    useUIStore.getState().notify(t("queues.created"));
    return created;
  });

  const renameQueue = () => run("rename", async () => {
    await api.invoke("download-queues:rename", {
      id: queueId,
      name: renameName,
    });
    await load(true);
    useUIStore.getState().notify(t("queues.updated"));
  });

  const saveSettings = () => run("save", async () => {
    if (!draft?.defaultDownloadPath?.trim())
      throw new Error(t("queues.destination"));
    const destinationRules = Object.fromEntries(
      Object.entries(draft.destinationRules || {}).filter(
        ([, folder]) => typeof folder === "string" && folder.trim(),
      ),
    );
    if (queueId === DEFAULT_QUEUE_ID && draft.defaultDownloadPath.trim() !== settings.defaultDownloadPath) await saveGlobal("defaultDownloadPath", draft.defaultDownloadPath.trim());
    await api.invoke("download-queues:update", {
      id: queueId,
      settings: {
        priority: Number(draft.priority),
        maxConcurrentDownloads: Number(draft.maxConcurrentDownloads),
        speedLimit: Number(draft.speedLimit) || 0,
        scheduleEnabled: draft.scheduleEnabled === true,
        scheduleStartMinute: Number(draft.scheduleStartMinute),
        scheduleEndMinute: Number(draft.scheduleEndMinute),
        defaultDownloadPath: draft.defaultDownloadPath.trim(),
        destinationRules,
        organizeByType: draft.organizeByType === true,
        automaticProgression: draft.automaticProgression === true,
      },
    });
    await load(true);
    useUIStore.getState().notify(t("queues.updated"));
  });

  const deleteQueue = () => run("delete", async () => {
    const result = await api.invoke("download-queues:delete", queueId);
    if (!result.deleted) throw new Error(t("queues.delete"));
    await load(true);
    setQueueId(DEFAULT_QUEUE_ID);
    setConfirmDelete(false);
    useUIStore.getState().notify(t("queues.deleted"));
  });

  const togglePaused = () => run("pause", async () => {
    const action = queue?.paused ? "resume" : "pause";
    const result = await api.invoke(`download-queues:${action}`, queueId);
    await load(true);
    if (result.failed > 0) {
      setError(t("downloads.bulkPartial", {
        count: action === "resume" ? result.resumed : result.paused,
        total: result.total,
      }));
    } else {
      useUIStore.getState().notify(t(action === "resume" ? "queues.resumed" : "queues.paused"));
    }
    return result;
  });

  const startNext = () => run("next", async () => {
    const started = await api.invoke("download-queues:start-next", queueId);
    if (!started) throw new Error(t("queues.noNext"));
    useUIStore.getState().notify(t("queues.nextStarted"));
  });

  const moveSelected = () => run("move", async () => {
    const moved = await api.invoke("download-queues:move", {
      downloadIds,
      queueId,
    });
    const downloads = await api.invoke("download:get-all");
    useDownloadStore.getState().setDownloads(downloads);
    useUIStore.getState().notify(t("queues.moved", { count: moved }));
    return moved;
  });

  const updateDraft = (values) =>
    setDraft((current) => ({ ...current, ...values }));
  const updateRule = (category, folder) =>
    setDraft((current) => ({
      ...current,
      destinationRules: {
        ...(current.destinationRules || {}),
        [category]: folder,
      },
    }));

  if (!open) return null;
  return (
    <Dialog
      title={t("queues.manage")}
      description={t("queues.description")}
      onClose={() => !busy && onClose()}
      wide
      busy={!!busy}
      fixedActions
    >
      <div className="dialog-body queue-manager-body">
        {error && <ErrorBanner>{error}</ErrorBanner>}
        <section className="queue-create-row">
          <Field label={t("queues.name")} id="queue-create-name">
            <input
              id="queue-create-name"
              value={createName}
              maxLength={64}
              disabled={!!busy}
              onChange={(event) => setCreateName(event.target.value)}
            />
          </Field>
          <Button
            variant="primary"
            disabled={!!busy || !createName.trim()}
            onClick={createQueue}
          >
            {t("queues.create")}
          </Button>
        </section>

        <Field label={t("queues.manage")} id="queue-current">
          <Select
            id="queue-current"
            value={queueId}
            disabled={!!busy || !queues.length}
            onChange={(event) => setQueueId(event.target.value)}
          >
            {queues.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.id === DEFAULT_QUEUE_ID ? t("queues.default") : entry.name}
              </option>
            ))}
          </Select>
        </Field>

        {queue && (
          <>
            <section className="queue-action-row">
              <Button disabled={!!busy} onClick={togglePaused}>
                {queue.paused ? t("queues.resume") : t("queues.pause")}
              </Button>
              <Button
                disabled={!!busy || queue.paused}
                onClick={startNext}
              >
                {t("queues.startNext")}
              </Button>
              {queue.id !== DEFAULT_QUEUE_ID && (
                <Button
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => setConfirmDelete((value) => !value)}
                >
                  {t("queues.delete")}
                </Button>
              )}
            </section>

            {confirmDelete && (
              <div
                className="queue-delete-confirm"
                role="group"
                aria-labelledby="queue-delete-title"
                aria-describedby="queue-delete-description"
              >
                <h3 id="queue-delete-title">{t("queues.delete")}</h3>
                <p id="queue-delete-description">{t("queues.deletePrompt")}</p>
                <Button variant="ghost" disabled={!!busy} onClick={() => setConfirmDelete(false)}>
                  {t("common.cancel")}
                </Button>
                <Button variant="ghost" disabled={!!busy} onClick={deleteQueue}>
                  {t("queues.delete")}
                </Button>
              </div>
            )}

            {queue.id === DEFAULT_QUEUE_ID ? (
              <p className="muted">{t("queues.defaultSettings")}</p>
            ) : draft && (
              <>
                <section className="queue-rename-row">
                  <Field label={t("queues.name")} id="queue-rename-name">
                    <input
                      id="queue-rename-name"
                      value={renameName}
                      maxLength={64}
                      disabled={!!busy}
                      onChange={(event) => setRenameName(event.target.value)}
                    />
                  </Field>
                  <Button
                    disabled={!!busy || !renameName.trim() || renameName === queue.name}
                    onClick={renameQueue}
                  >
                    {t("queues.rename")}
                  </Button>
                </section>

                <h3>{t("queues.settings")}</h3>
                <div className="queue-settings-grid">
                  <Field label={t("queues.priority")} id="queue-priority">
                    <input
                      id="queue-priority"
                      type="number"
                      min="-100"
                      max="100"
                      step="1"
                      value={draft.priority}
                      disabled={!!busy}
                      onChange={(event) => updateDraft({ priority: Number(event.target.value) })}
                    />
                  </Field>
                  <Field label={t("queues.concurrency")} id="queue-concurrency">
                    <input
                      id="queue-concurrency"
                      type="number"
                      min="1"
                      max="64"
                      step="1"
                      value={draft.maxConcurrentDownloads}
                      disabled={!!busy}
                      onChange={(event) => updateDraft({ maxConcurrentDownloads: Number(event.target.value) })}
                    />
                  </Field>
                  <Field label={t("queues.speedLimit")} id="queue-speed-limit">
                    <input
                      id="queue-speed-limit"
                      type="number"
                      min="0"
                      max="1048576"
                      step="0.1"
                      value={Number(draft.speedLimit || 0) / 1024 ** 2}
                      disabled={!!busy}
                      onChange={(event) => updateDraft({ speedLimit: Math.round(Number(event.target.value || 0) * 1024 ** 2) })}
                    />
                  </Field>
                  <FolderField
                    id="queue-default-folder"
                    label={t("queues.destination")}
                    value={draft.defaultDownloadPath}
                    disabled={!!busy}
                    onChange={(value) => updateDraft({ defaultDownloadPath: value })}
                    desktop={api.desktop}
                  />
                </div>

                <label className="queue-toggle">
                  <input
                    type="checkbox"
                    checked={draft.scheduleEnabled}
                    disabled={!!busy}
                    onChange={(event) => updateDraft({ scheduleEnabled: event.target.checked })}
                  />
                  <span>{t("queues.scheduleEnabled")}</span>
                </label>
                {draft.scheduleEnabled && (
                  <div className="queue-settings-grid">
                    <Field label={t("queues.scheduleStart")} id="queue-schedule-start">
                      <input
                        id="queue-schedule-start"
                        type="time"
                        value={timeValue(draft.scheduleStartMinute)}
                        disabled={!!busy}
                        onChange={(event) => updateDraft({ scheduleStartMinute: timeMinutes(event.target.value) })}
                      />
                    </Field>
                    <Field label={t("queues.scheduleEnd")} id="queue-schedule-end">
                      <input
                        id="queue-schedule-end"
                        type="time"
                        value={timeValue(draft.scheduleEndMinute)}
                        disabled={!!busy}
                        onChange={(event) => updateDraft({ scheduleEndMinute: timeMinutes(event.target.value) })}
                      />
                    </Field>
                  </div>
                )}

                <label className="queue-toggle">
                  <input
                    type="checkbox"
                    checked={draft.automaticProgression}
                    disabled={!!busy}
                    onChange={(event) => updateDraft({ automaticProgression: event.target.checked })}
                  />
                  <span>{t("queues.automaticProgression")}</span>
                </label>
                <p className="muted">{t("queues.manualProgressionHelp")}</p>
                <label className="queue-toggle">
                  <input
                    type="checkbox"
                    checked={draft.organizeByType}
                    disabled={!!busy}
                    onChange={(event) => updateDraft({ organizeByType: event.target.checked })}
                  />
                  <span>{t("queues.organizeByType")}</span>
                </label>

                <details className="queue-rules-details">
                  <summary>{t("queues.destinationRules")}</summary>
                  <div className="queue-rule-list">
                    {QUEUE_CATEGORIES.map(([category, label]) => {
                      const value = draft.destinationRules?.[category] || "";
                      return (
                        <div className="queue-rule-row" key={category}>
                          <FolderField
                            id={`queue-rule-${category.toLowerCase()}`}
                            label={t(label)}
                            value={value}
                            disabled={!!busy}
                            onChange={(folder) => updateRule(category, folder)}
                            desktop={api.desktop}
                          />
                          {value && (
                            <Button
                              variant="ghost"
                              disabled={!!busy}
                              onClick={() => updateRule(category, "")}
                            >
                              {t("queues.clearRule")}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </details>
                <Button
                  variant="primary"
                  busy={busy === "save"}
                  disabled={!!busy}
                  onClick={saveSettings}
                >
                  {t("queues.save")}
                </Button>
              </>
            )}

            {downloadIds.length > 0 && (
              <section className="queue-move-section">
                <h3>{t("queues.moveSelected")}</h3>
                <p>{t("queues.moveSelectedHint", { count: downloadIds.length })}</p>
                <Button
                  variant="ghost"
                  busy={busy === "move"}
                  disabled={!!busy}
                  onClick={moveSelected}
                >
                  {t("queues.move")}
                </Button>
              </section>
            )}
          </>
        )}
      </div>
      <footer className="dialog-footer">
        <Button disabled={!!busy} onClick={onClose}>
          {t("details.done")}
        </Button>
      </footer>
    </Dialog>
  );
}