import React, { useState } from "react";
import { api, errorMessage } from "../api";
import { Button, Select, ErrorBanner } from "./ui";
import useDownloadStore from "../stores/useDownloadStore";
import useUIStore from "../stores/useUIStore";
import { useI18n } from "../i18n/useI18n";
import SftpCredentials, { emptySftpAuth, sftpAuthReady } from "./SftpCredentials";

export default function DownloadWorkflowControls({ item }) {
  const { t } = useI18n();
  const [limit, setLimit] = useState(
    String(Math.round((item.downloadSpeedLimit || 0) / 1024)),
  );
  const [url, setUrl] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const repairable = ["paused", "failed", "cancelled"].includes(item.status);
  const isSftp = /^sftp:/i.test(item.url);
  const [auth, setAuth] = useState(emptySftpAuth);
  const run = async (action) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const move = (delta) =>
    run(async () => {
      const queue = useDownloadStore
        .getState()
        .downloads.filter(
          (value) =>
            value.status === "queued" &&
            (value.priority || 0) === (item.priority || 0),
        )
        .sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0))
        .map((value) => value.id);
      const index = queue.indexOf(item.id),
        target = index + delta;
      if (index < 0 || target < 0 || target >= queue.length) return;
      [queue[index], queue[target]] = [queue[target], queue[index]];
      await api.invoke("download:reorder", queue);
    });
  return (
    <section className="workflow-controls">
      <h3>{t("workflow.controls")}</h3>
      {item.liveRecordingSeconds && ["connecting","downloading"].includes(item.status) && <><p>{t("media.recordingProgress",{seconds:item.recordedSeconds||0,limit:item.liveRecordingSeconds})}</p><Button busy={busy} disabled={notice===t("media.finishingRecording")} onClick={()=>run(async()=>{await api.invoke("download:finish-recording",item.id);setNotice(t("media.finishingRecording"));})}>{t("media.finishRecording")}</Button></>}
      {item.stage === "seeding" && (
        <>
          <p>{t("enhance.sharing", { seconds: item.seedRemaining || 0 })}</p>
          <Button
            busy={busy}
            onClick={() =>
              run(() => api.invoke("torrent:finish-seeding", item.id))
            }
          >
            {t("enhance.stopSharing")}
          </Button>
        </>
      )}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {notice && <p role="status">{notice}</p>}
      <label>
        {t("workflow.priority")}
        <Select
          value={item.priority || 0}
          disabled={busy}
          onChange={(e) =>
            run(() =>
              api.invoke("download:configure", {
                id: item.id,
                changes: { priority: Number(e.target.value) },
              }),
            )
          }
        >
          <option value="1">{t("workflow.high")}</option>
          <option value="0">{t("workflow.normal")}</option>
          <option value="-1">{t("workflow.low")}</option>
        </Select>
      </label>
      <label>
        {t("workflow.limit")}
        <input
          dir="ltr"
          type="number"
          min="0"
          max="1073741824"
          step="1"
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
        />
      </label>
      <p>{t("workflow.limitNote")}</p>
      <Button
        busy={busy}
        disabled={
          !Number.isSafeInteger(Number(limit)) ||
          Number(limit) < 0 ||
          limit === "" ||
          (item.kind !== "file" && !repairable && item.status !== "queued")
        }
        onClick={() =>
          run(() =>
            api.invoke("download:configure", {
              id: item.id,
              changes: { downloadSpeedLimit: Number(limit) * 1024 },
            }),
          )
        }
      >
        {t("workflow.apply")}
      </Button>
      {item.status === "queued" && (
        <div className="workflow-actions">
          <Button disabled={busy} onClick={() => move(-1)}>
            {t("workflow.moveUp")}
          </Button>
          <Button disabled={busy} onClick={() => move(1)}>
            {t("workflow.moveDown")}
          </Button>
        </div>
      )}
      {repairable && (
        <>
          <h3>{t("workflow.recovery")}</h3>
          {isSftp && api.desktop && item.sftpNeedsAuth && (
            <>
              <SftpCredentials prefix="recover-sftp" value={auth} onChange={setAuth} disabled={busy} />
              <Button busy={busy} disabled={!sftpAuthReady(auth)} onClick={() => run(async () => {
                await api.invoke("download:authenticate-sftp", { id:item.id, auth });
                setAuth(emptySftpAuth());
              })}>{t("sftp.authenticate")}</Button>
            </>
          )}
          {item.kind === "file" && !isSftp && (
            <Button
              busy={busy}
              onClick={() =>
                run(async () => {
                  const result = await api.invoke("download:browser-fallback", item.id);
                  setNotice(t(
                    result?.browserAssisted
                      ? "workflow.browserAssisted"
                      : "workflow.browserManaged",
                  ));
                })
              }
            >
              {t("workflow.browserFallback")}
            </Button>
          )}
          <p>
            {t(isSftp ? "sftp.sessionNote" :
              item.sessionRequired
                ? "workflow.sessionNote"
                : "workflow.resumeNote",
            )}
          </p>
          {item.kind !== "torrent" && !isSftp && (
            <label>
              {t("workflow.newLink")}
              <input
                type="url"
                dir="ltr"
                value={url}
                placeholder="https://"
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          )}
          <div className="workflow-actions">
            {item.kind === "file" && !isSftp && (
              <Button
                busy={busy}
                disabled={!/^https?:\/\//i.test(url)}
                onClick={() =>
                  run(async () => {
                    await api.invoke("download:recover", { id: item.id, url });
                    setUrl("");
                  })
                }
              >
                {t("workflow.refreshLink")}
              </Button>
            )}
            {item.kind === "media" && (
              <Button
                onClick={() => {
                  const store = useUIStore.getState();
                  store.setDetails(null);
                  store.openMedia(url || item.url);
                  store.setActiveTab("media");
                }}
              >
                {t("workflow.reanalyze")}
              </Button>
            )}
            <Button
              busy={busy}
              onClick={() =>
                run(async () => {
                  const folder = await api.invoke("dialog:select-folder");
                  if (folder)
                    await api.invoke("download:recover", {
                      id: item.id,
                      savePath: folder,
                    });
                })
              }
            >
              {t("workflow.relocate")}
            </Button>
            <Button
              busy={busy}
              disabled={!!item.sessionRequired || (isSftp && item.sftpNeedsAuth)}
              onClick={() => run(() => api.invoke("download:resume", item.id))}
            >
              {t("workflow.resume")}
            </Button>
          </div>
          <small>{t("workflow.replaceNote")}</small>
        </>
      )}
    </section>
  );
}
