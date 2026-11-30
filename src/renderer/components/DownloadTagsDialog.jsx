import React, { useEffect, useMemo, useState } from "react";
import { LuTag, LuTags, LuPencil, LuTrash2, LuCheck, LuX, LuUpload, LuDownload } from "react-icons/lu";
import { api, errorMessage } from "../api";
import useDownloadStore from "../stores/useDownloadStore";
import useUIStore from "../stores/useUIStore";
import { useI18n } from "../i18n/useI18n";
import { Button, ConfirmDialog, Dialog, ErrorBanner, Field } from "./ui";

export default function DownloadTagsDialog({ open, downloadIds = [], onClose, onTagsChanged }) {
  const { t } = useI18n();
  const downloads = useDownloadStore((state) => state.downloads);
  const selected = useMemo(() => {
    const ids = new Set(downloadIds);
    return downloads.filter((item) => ids.has(item.id));
  }, [downloads, downloadIds]);
  const hasPrivateSelection = selected.some((item) => item.privateSession);
  const [tags, setTags] = useState([]);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let current = true;
    api.invoke("download-tags:list").then((value) => {
      if (!current) return;
      setTags(value);
      onTagsChanged?.(value);
    }).catch((failure) => {
      if (current) setError(errorMessage(failure));
    });
    return () => { current = false; };
  }, [open, onTagsChanged]);

  const refresh = async () => {
    const value = await api.invoke("download-tags:list");
    setTags(value);
    onTagsChanged?.(value);
    return value;
  };
  const invoke = async (channel, payload, { refreshTags = false } = {}) => {
    setBusy(true);
    setError("");
    try {
      const value = await api.invoke(channel, payload);
      if (refreshTags) await refresh();
      return value;
    } catch (failure) {
      setError(errorMessage(failure));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const create = async (event) => {
    event.preventDefault();
    const created = await invoke("download-tags:create", { name }, { refreshTags: true });
    if (created) setName("");
  };
  const saveRename = async (id) => {
    const renamed = await invoke("download-tags:rename", { id, name: draft }, { refreshTags: true });
    if (renamed) {
      setEditingId(null);
      setDraft("");
    }
  };
  const toggle = (tag, checked) => invoke(
    checked ? "download-tags:assign" : "download-tags:unassign",
    { downloadIds, tagIds: [tag.id] },
  );
  const transfer = async (action) => {
    const value = await invoke("download-tags:" + action);
    if (action === "export" && value === true)
      useUIStore.getState().notify(t("downloads.tags.exported"));
    if (action === "import" && value) {
      await refresh().catch((failure) => setError(errorMessage(failure)));
      useUIStore.getState().notify(t("downloads.tags.importSummary", value));
    }
  };
  const removeTag = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setError("");
    try {
      await api.invoke("download-tags:delete", deleteTarget.id);
      setDeleteTarget(null);
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    } finally {
      setBusy(false);
    }
  };
  if (!open) return null;
  return (
    <>
      <Dialog title={t("downloads.tags.title")} description={t("downloads.tags.description")} onClose={onClose} busy={busy}>
        <div className="dialog-body download-tags-dialog">
          {error && <ErrorBanner>{error}</ErrorBanner>}
          {downloadIds.length ? (
            <p className="muted">{t("downloads.tags.selection", { count: downloadIds.length })}</p>
          ) : (
            <p className="muted">{t("downloads.tags.noSelection")}</p>
          )}
          {hasPrivateSelection && <p className="error-text" role="alert">{t("downloads.tags.privateUnavailable")}</p>}
          <form className="download-tags-create" onSubmit={create}>
            <Field id="download-tag-name" label={t("downloads.tags.name")}>
              <input id="download-tag-name" maxLength={64} value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
            </Field>
            <Button type="submit" icon={LuTag} busy={busy} disabled={!name.trim()}>{t("downloads.tags.create")}</Button>
          </form>
          {tags.length ? (
            <div className="download-tags-list" role="list" aria-label={t("downloads.tags.title")}>
              {tags.map((tag) => {
                const assignedCount = selected.filter((item) => item.downloadTagIds?.includes(tag.id)).length;
                const checked = downloadIds.length > 0 && assignedCount === downloadIds.length;
                const partial = assignedCount > 0 && !checked;
                return (
                  <div className="download-tag-row" role="listitem" key={tag.id}>
                    {downloadIds.length > 0 && (
                      <label className="download-tag-assignment">
                        <input
                          type="checkbox"
                          checked={checked}
                          ref={(element) => { if (element) element.indeterminate = partial; }}
                          aria-label={t("downloads.tags.assignOne", { name: tag.name })}
                          disabled={busy || hasPrivateSelection}
                          onChange={(event) => void toggle(tag, event.target.checked)}
                        />
                      </label>
                    )}
                    {editingId === tag.id ? (
                      <input
                        className="download-tag-rename"
                        aria-label={t("downloads.tags.name")}
                        maxLength={64}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") { event.preventDefault(); void saveRename(tag.id); }
                          if (event.key === "Escape") { setEditingId(null); setDraft(""); }
                        }}
                        disabled={busy}
                        autoFocus
                      />
                    ) : (
                      <span className="download-tag-name">{tag.name}</span>
                    )}
                    <div className="download-tag-actions">
                      {editingId === tag.id ? (
                        <>
                          <Button variant="ghost" icon={LuCheck} busy={busy} disabled={!draft.trim()} onClick={() => void saveRename(tag.id)}>{t("downloads.tags.save")}</Button>
                          <Button variant="ghost" icon={LuX} disabled={busy} onClick={() => { setEditingId(null); setDraft(""); }}>{t("downloads.tags.cancel")}</Button>
                        </>
                      ) : (
                        <>
                          <Button variant="ghost" icon={LuPencil} disabled={busy} onClick={() => { setEditingId(tag.id); setDraft(tag.name); }}>{t("downloads.tags.rename")}</Button>
                          <Button variant="ghost" icon={LuTrash2} disabled={busy} onClick={() => setDeleteTarget(tag)}>{t("downloads.tags.delete")}</Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="download-tags-empty"><LuTags aria-hidden />{t("downloads.tags.noTags")}</p>
          )}
          {api.desktop && (
            <div className="download-tags-transfer">
              <Button variant="ghost" icon={LuUpload} busy={busy} onClick={() => void transfer("import")}>{t("downloads.tags.import")}</Button>
              <Button variant="ghost" icon={LuDownload} busy={busy} onClick={() => void transfer("export")}>{t("downloads.tags.export")}</Button>
            </div>
          )}
        </div>
        <footer className="dialog-footer">
          <Button variant="primary" disabled={busy} onClick={onClose}>{t("common.done")}</Button>
        </footer>
      </Dialog>
      {deleteTarget && (
        <ConfirmDialog
          title={t("downloads.tags.deleteTitle")}
          description={t("downloads.tags.deleteDescription", { name: deleteTarget.name })}
          destructive
          label={t("downloads.tags.delete")}
          onClose={() => setDeleteTarget(null)}
          onConfirm={removeTag}
        />
      )}
    </>
  );
}
