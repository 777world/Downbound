import React, { useState } from "react";
import { Button, Field, Select } from "./ui";
import { useI18n } from "../i18n/useI18n";
import useSettingsStore from "../stores/useSettingsStore";
import { expandFilePattern } from "../utils/file-pattern.mjs";
import { BATCH_LIMIT } from "../utils/link-intake.mjs";
import { MAX_PATTERN_PRESETS, validatePatternPresets } from "../../shared/file-pattern-presets.mjs";

const emptyPresets = [];
export default function FilePatternBuilder({ disabled, existingCount, onAppend }) {
  const { t } = useI18n();
  const presets = useSettingsStore(state => state.settings.filePatternPresets || emptyPresets);
  const [open,setOpen]=useState(false);
  const [pattern,setPattern]=useState("");
  const [first,setFirst]=useState("1"),[last,setLast]=useState("10"),[padding,setPadding]=useState("0");
  const [name,setName]=useState(""),[selected,setSelected]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const locked=disabled||busy;
  const fields=()=>{
    if (![first,last,padding].every(value => /^\d+$/.test(value))) throw new Error("range");
    return {pattern:pattern.trim(),first:Number(first),last:Number(last),padding:Number(padding)};
  };
  const append=()=>{
    try {
      const f=fields();
      const urls=expandFilePattern(f.pattern,f.first,f.last,f.padding);
      if(existingCount+urls.length>BATCH_LIMIT) throw new Error("range");
      onAppend(urls);
      setError("");
      setOpen(false);
    } catch(cause) { setError(t(cause.message==="range"?"pattern.invalidRange":"pattern.invalidUrl")); }
  };
  const load=id=>{
    setSelected(id);setError("");
    const p=presets.find(row=>row.id===id);
    if(p){setName(p.name);setPattern(p.pattern);setFirst(String(p.first));setLast(String(p.last));setPadding(String(p.padding));}
    else setName("");
  };
  const persist=async(remove=false)=>{
    if(locked)return;
    setBusy(true);setError("");
    try {
      const current=useSettingsStore.getState().settings.filePatternPresets||[];
      if(remove && !current.some(row=>row.id===selected)) throw new Error("missing");
      let next,id=selected;
      if(remove)next=current.filter(row=>row.id!==id);
      else {
        const f=fields();
        if(!current.some(row=>row.id===id)) id=crypto.randomUUID();
        const row={id,name:name.trim(),...f};
        next=current.some(p=>p.id===id)?current.map(p=>p.id===id?row:p):[...current,row];
      }
      validatePatternPresets(next);
      await useSettingsStore.getState().save("filePatternPresets",next);
      setSelected(remove?"":id);
      if(remove)setName("");
    } catch {setError(t("pattern.presetError"));}
    finally{setBusy(false);}
  };
  return <div className="file-pattern-builder">
    <Button disabled={locked} onClick={()=>setOpen(value=>!value)} aria-expanded={open}>{t("pattern.toggle")}</Button>
    {open && <section aria-label={t("pattern.toggle")}>
      <Field label={t("pattern.saved")} id="pattern-saved">
        <Select id="pattern-saved" value={selected} disabled={locked} onChange={e=>load(e.target.value)}>
          <option value="">{t("pattern.newPreset")}</option>
          {presets.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
        </Select>
      </Field>
      <Field label={t("pattern.url")} id="pattern-url" hint={t("pattern.hint")}>
        <input id="pattern-url" dir="ltr" value={pattern} maxLength={4096} spellCheck={false} disabled={locked} placeholder="https://example.com/file-{n}.zip" onChange={e=>setPattern(e.target.value)} />
      </Field>
      <div className="file-pattern-numbers">
        <Field label={t("pattern.first")} id="pattern-first"><input id="pattern-first" inputMode="numeric" value={first} maxLength={9} disabled={locked} onChange={e=>setFirst(e.target.value)} /></Field>
        <Field label={t("pattern.last")} id="pattern-last"><input id="pattern-last" inputMode="numeric" value={last} maxLength={9} disabled={locked} onChange={e=>setLast(e.target.value)} /></Field>
        <Field label={t("pattern.padding")} id="pattern-padding"><input id="pattern-padding" inputMode="numeric" value={padding} maxLength={1} disabled={locked} onChange={e=>setPadding(e.target.value)} /></Field>
      </div>
      <Field label={t("pattern.presetName")} id="pattern-name" hint={t("pattern.presetHint")}>
        <input id="pattern-name" value={name} maxLength={80} disabled={locked} onChange={e=>setName(e.target.value)} />
      </Field>
      <div className="workflow-actions">
        <Button disabled={locked||!name.trim()||!pattern.trim()||(!selected&&presets.length>=MAX_PATTERN_PRESETS)} onClick={()=>persist()}>{t(selected?"pattern.updatePreset":"pattern.savePreset")}</Button>
        {selected && <Button disabled={locked} onClick={()=>persist(true)}>{t("pattern.deletePreset")}</Button>}
      </div>
      {error && <small role="alert" className="error-text">{error}</small>}
      <Button disabled={locked||!pattern.trim()} onClick={append}>{t("pattern.generate")}</Button>
    </section>}
  </div>;
}
