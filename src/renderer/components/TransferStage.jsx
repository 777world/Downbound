import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import useUIStore from "../stores/useUIStore";
import { bytes, duration } from "../utils/format";
import {
  transferStage,
  stageElapsedSeconds,
  transferIndicators,
  mergeProgress,
} from "../utils/transfer-stage.mjs";

export default function TransferStage({ item }) {
  const { t } = useI18n();
  const lastActivity = useRef(Date.now());
  const [now, setNow] = useState(() => Date.now());
  // Any real transfer or processing update counts as activity. Indeterminate
  // FFmpeg merging still updates processedSeconds/outputBytes, while seeders
  // update upload fields.
  const activityKey = [
    item.status,
    item.downloadedSize ?? "",
    item.totalSize ?? "",
    item.stage ?? "",
    item.stageProgress ?? "",
    item.processedSeconds ?? "",
    item.outputBytes ?? "",
    item.recordedSeconds ?? "",
    item.peers ?? "",
    item.seedRemaining ?? "",
  ].join("|");
  useEffect(() => {
    lastActivity.current = Date.now();
  }, [activityKey]);
  const status = item.status;
  const running = ["connecting", "downloading", "processing"].includes(status);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const { processing, slow, stalled, noPeers } = transferIndicators(item, {
    now,
    lastActivity: lastActivity.current,
  });
  const stage = transferStage(item);
  const showConnectElapsed =
    status === "connecting" && Number.isFinite(item.metadataElapsed);
  const elapsed = processing ? stageElapsedSeconds(item, now) : null;
  const elapsedText =
    elapsed !== null
      ? t("workflow.elapsed", { time: duration(elapsed) })
      : null;
  const mergeActivity = mergeProgress(item);
  const mergeProgressText = mergeActivity
    ? t("workflow.mergeProgress", {
        time: duration(mergeActivity.processedSeconds),
        size: bytes(mergeActivity.outputBytes),
      })
    : null;
  const showStage =
    stage &&
    (processing || noPeers || stage !== status || showConnectElapsed);
  if (!showStage && !slow && !stalled && !noPeers && elapsedText === null)
    return null;
  return (
    <div className="transfer-stage">
      {showStage && (
        <span>
          {t(`workflow.stage.${stage}`)}
          {elapsedText ? ` · ${elapsedText}` : ""}
          {showConnectElapsed ? ` · ${item.metadataElapsed}s / 180s` : ""}
        </span>
      )}
      {elapsedText && !showStage && (
        <span className="transfer-elapsed">{elapsedText}</span>
      )}
      {mergeProgressText && (
        <span className="merge-activity">{mergeProgressText}</span>
      )}
      {slow && <span className="transfer-slow">{t("workflow.slow")}</span>}
      {(stalled || noPeers) && (
        <button
          type="button"
          className="recovery-hint"
          onClick={() => useUIStore.getState().setDetails(item.id)}
        >
          {t(noPeers ? "workflow.noPeers" : "workflow.stalled")}
        </button>
      )}
    </div>
  );
}
