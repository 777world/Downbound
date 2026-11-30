import React, { useEffect } from "react";
import { api } from "../api";
import useDownloadQueueStore from "../stores/useDownloadQueueStore";
import { useI18n } from "../i18n/useI18n";
import { Button, ErrorBanner, Field, Select } from "./ui";

export const DEFAULT_DOWNLOAD_QUEUE_ID = "default";

export function downloadQueueName(queue, translate) {
  return queue.id === DEFAULT_DOWNLOAD_QUEUE_ID
    ? translate("queues.default")
    : queue.name;
}

export default function DownloadQueueSelect({
  id = "download-queue",
  value,
  onChange,
  disabled = false,
}) {
  const { t } = useI18n();
  const queues = useDownloadQueueStore((state) => state.queues);
  const loaded = useDownloadQueueStore((state) => state.loaded);
  const loading = useDownloadQueueStore((state) => state.loading);
  const loadError = useDownloadQueueStore((state) => state.error);
  const load = useDownloadQueueStore((state) => state.load);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  useEffect(() => {
    if (
      loaded &&
      value !== DEFAULT_DOWNLOAD_QUEUE_ID &&
      !queues.some((queue) => queue.id === value)
    )
      onChange(DEFAULT_DOWNLOAD_QUEUE_ID);
  }, [loaded, queues, value, onChange]);

  return (
    <>
      <Field label={t("queues.select")} id={id} className="download-queue-field">
        <Select
          id={id}
          value={value || DEFAULT_DOWNLOAD_QUEUE_ID}
          disabled={disabled || !loaded}
          onChange={(event) => onChange(event.target.value)}
        >
          {queues.map((queue) => (
            <option key={queue.id} value={queue.id}>
              {downloadQueueName(queue, t)}
            </option>
          ))}
          {!queues.some((queue) => queue.id === DEFAULT_DOWNLOAD_QUEUE_ID) && (
            <option value={DEFAULT_DOWNLOAD_QUEUE_ID}>{t("queues.default")}</option>
          )}
        </Select>
      </Field>
      {loadError && (
        <div className="queue-select-error">
          <ErrorBanner>{loadError}</ErrorBanner>
          <Button
            variant="ghost"
            busy={loading}
            disabled={loading}
            onClick={() => load(true).catch(() => {})}
          >
            {t("shell.tryAgain")}
          </Button>
        </div>
      )}
    </>
  );
}