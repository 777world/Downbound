import React, { useState } from "react";
import { Button, ErrorBanner } from "./ui";
import { api, errorMessage } from "../api";
import { useI18n } from "../i18n/useI18n";
import useUIStore from "../stores/useUIStore";

export default function BatchMetadataExport({ currentId }) {
  const { t } = useI18n();
  const [records, setRecords] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    setBusy(true); setError("");
    try {
      const recent = await api.invoke("media:recent-metadata");
      setRecords(recent);
      setSelected(new Set(recent.filter(item => item.analysisId === currentId).map(item => item.analysisId)));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError("");
    try {
      const ids = records.filter(item => selected.has(item.analysisId)).map(item => item.analysisId);
      if (await api.invoke("media:export-metadata-batch", { analysisIds: ids })) {
        useUIStore.getState().notify(t("metadata.exported"));
        setRecords(null);
      }
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  };
  if (!api.desktop) return null;
  return (
    <div className="batch-metadata-export">
      <Button busy={busy} disabled={busy} onClick={records ? () => setRecords(null) : load}>
        {t(records ? "metadata.batchClose" : "metadata.batchExport")}
      </Button>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {records && (
        <section aria-label={t("metadata.batchExport")}>
          <p>{t("metadata.batchNote")}</p>
          <div className="workflow-actions">
            <Button disabled={busy || !records.length} onClick={() => setSelected(new Set(records.map(item => item.analysisId)))}>{t("metadata.batchAll")}</Button>
            <Button disabled={busy || !selected.size} onClick={() => setSelected(new Set())}>{t("metadata.batchNone")}</Button>
          </div>
          {records.map(item => (
            <label className="batch-metadata-row" key={item.analysisId}>
              <input type="checkbox" disabled={busy} checked={selected.has(item.analysisId)}
                onChange={event => setSelected(previous => {
                  const next = new Set(previous);
                  if (event.target.checked) next.add(item.analysisId); else next.delete(item.analysisId);
                  return next;
                })} />
              <span><strong>{item.title || t("common.unknown")}</strong><small>{item.extractor}</small></span>
            </label>
          ))}
          <div className="workflow-actions">
            <Button disabled={busy} onClick={load}>{t("metadata.batchRefresh")}</Button>
            <Button variant="primary" busy={busy} disabled={busy || !selected.size} onClick={save}>{t("metadata.batchSave", { count: selected.size })}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
