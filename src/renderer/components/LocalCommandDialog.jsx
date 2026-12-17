import React, { useMemo, useState } from "react";
import { LuSearch, LuArrowUpRight, LuClipboardPaste, LuActivity, LuPanelRight } from "react-icons/lu";
import { Dialog } from "./ui";
import { togglePulse } from "./ExperiencePanels";
import { useI18n } from "../i18n/useI18n";
import useUIStore from "../stores/useUIStore";
import { commands } from "../utils/local-commands.mjs";
import { searchActions } from "../features/experience/actions.mjs";

export default function LocalCommandDialog({ onClose }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const actions = useMemo(() => [
    ...commands,
    { id: "paste", key: "downloads.pasteClipboard", phrases: ["paste link", "clipboard"] },
    { id: "pulse", key: "experience.pulse", phrases: ["mini controller", "monitor"] },
    { id: "focus", key: useUIStore.getState().focusMode ? "experience.exitFocus" : "experience.focus", phrases: ["focus mode", "distraction free", "exit focus"] },
  ].map(action => ({ ...action, label: t(action.key) })), [t]);
  const matches = searchActions(actions, query);
  const chosen = matches[Math.min(index, matches.length - 1)];
  function run(action) {
    if (!action || !actions.some(entry => entry.id === action.id)) return;
    onClose();
    const ui = useUIStore.getState();
    if (action.id === "new") ui.setAddModal({});
    else if (action.id === "paste") window.dispatchEvent(new Event("downbound:paste-clipboard"));
    else if (action.id === "pulse") togglePulse();
    else if (action.id === "focus") ui.toggleFocusMode();
    else if (commands.some(entry => entry.id === action.id)) ui.setActiveTab(action.id);
  }
  return <Dialog title={t("commands.title")} onClose={onClose}>
    <div className="quick-actions">
      <div className="quick-actions-search">
        <LuSearch aria-hidden="true" />
        <input data-autofocus autoComplete="off" spellCheck={false} maxLength={160}
          aria-label={t("commands.input")} placeholder={t("commands.input")} value={query}
          onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            if (["ArrowDown","ArrowUp","Home","End","Enter"].includes(event.key)) {
              event.preventDefault();
              if (event.key === "Enter") run(chosen);
              else if (matches.length) setIndex(current => event.key === "Home" ? 0 : event.key === "End" ? matches.length-1 : (current + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
            }
          }} />
      </div>
      <div className="quick-actions-list" role="group" aria-label={t("commands.title")}>
        {matches.map((action, i) => <button key={action.id} type="button" className={chosen?.id === action.id ? "is-current" : ""} onMouseEnter={() => setIndex(i)} onClick={() => run(action)}>
          {action.id === "paste" ? <LuClipboardPaste aria-hidden="true" /> : action.id === "pulse" ? <LuActivity aria-hidden="true" /> : <LuPanelRight aria-hidden="true" />}
          <span>{action.label}</span><LuArrowUpRight aria-hidden="true" />
        </button>)}
        {!matches.length && <p>{t("commands.unknown")}</p>}
      </div>
      <p className="quick-actions-hint" role="status">{chosen ? t("commands.preview", { action: chosen.label }) : t("commands.unknown")}</p>
    </div>
  </Dialog>;
}
