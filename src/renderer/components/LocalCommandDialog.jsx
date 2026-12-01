import React, { useState } from "react";
import { Button, Dialog, Field } from "./ui";
import { useI18n } from "../i18n/useI18n";
import useUIStore from "../stores/useUIStore";
import { commands, resolveCommand } from "../utils/local-commands.mjs";

export default function LocalCommandDialog({onClose}) {
  const {t}=useI18n();
  const [query,setQuery]=useState("");
  const result=resolveCommand(query,t);
  return <Dialog title={t("commands.title")} description={t("commands.note")} onClose={onClose}>
    <form onSubmit={event=>{
      event.preventDefault();
      const choice=resolveCommand(query,t);
      if(!choice)return;
      onClose();
      const ui=useUIStore.getState();
      if(choice.id==="new")ui.setAddModal({});
      else ui.setActiveTab(choice.id);
    }}>
      <Field id="local-command" label={t("commands.input")}>
        <input id="local-command" autoComplete="off" spellCheck={false} maxLength={160} value={query} onChange={event=>setQuery(event.target.value)} />
      </Field>
      <p role="status">{result?t("commands.preview",{action:t(result.key)}):query?t("commands.unknown"):t("commands.choose")}</p>
      <div className="workflow-actions" style={{display:"flex",flexWrap:"wrap",gap:8,marginBlock:"12px"}}>
        {commands.map(command=><Button key={command.id} variant="ghost" onClick={()=>setQuery(t(command.key))}>{t(command.key)}</Button>)}
      </div>
      <Button type="submit" variant="primary" disabled={!result}>{t("common.apply")}</Button>
    </form>
  </Dialog>;
}
