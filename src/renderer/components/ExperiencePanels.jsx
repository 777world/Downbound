import React, { useEffect, useState } from "react";
import { LuX, LuActivity, LuPause, LuPlay, LuArrowUpRight, LuFolderOpen, LuRotateCcw } from "react-icons/lu";
import { useI18n } from "../i18n/useI18n";
import useDownloadStore from "../stores/useDownloadStore";
import { mergeLiveProgress } from "../stores/download-snapshot.mjs";
import {
  stageLabel,
  stageElapsedSeconds,
  processingStageProgress,
} from "../utils/transfer-stage.mjs";
import useUIStore from "../stores/useUIStore";
import { api, errorMessage } from "../api";
import { active, bytes, duration, percent } from "../utils/format";
import { Button, Dialog, IconButton } from "../components/ui";
import { addSpeedSample, transferTimeline } from "../features/experience/actions.mjs";
import TorrentPieceMap from "./TorrentPieceMap";
import { downloadHealthKey } from "../utils/download-health.mjs";

function useItem(id) {
  const metadata = useDownloadStore(s => id ? s.downloadsById.get(id) : null);
  const progress = useDownloadStore(s => id ? s.progressById[id] : null);
  return mergeLiveProgress(metadata, progress);
}
function TransferControls({ item }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const running = active(item);
  const paused = item.status === "paused";
  async function act(channel) {
    setBusy(true);
    try { const result=await api.invoke(channel==="download:pause"&&api.desktop?"download:pause-undoable":channel,item.id); if(result?.token)useUIStore.getState().notify(t("status.paused"),"success",result.token); if(result===false||result?.paused===false)useUIStore.getState().notify(t("downloads.actionUnavailable"),"error"); }
    catch(error) { useUIStore.getState().notify(errorMessage(error),"error"); }
    finally { setBusy(false); }
  }
  return <div className="experience-actions">
    {(running || paused) && <IconButton label={t(running ? "downloads.pauseLabel" : "downloads.resumeLabel", {name:item.filename})} disabled={busy} onClick={()=>act(running ? "download:pause" : "download:resume")}>{running ? <LuPause/> : <LuPlay/>}</IconButton>}
    {item.status === "completed" && <IconButton label={t("enhance.folder")} disabled={busy || !api.desktop} onClick={()=>act("download:open-folder")}><LuFolderOpen/></IconButton>}
    <IconButton label={t("details.title")} onClick={()=>{useUIStore.getState().setInspector(null);useUIStore.getState().setDetails(item.id);}}><LuArrowUpRight/></IconButton>
  </div>;
}
function TransferProgress({item}) {
  const {t}=useI18n();
  const [now,setNow]=useState(Date.now());
  const running=active(item);
  useEffect(()=>{
    if(!running)return;
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[running]);
  if(item.status==="processing"){
    const value=processingStageProgress(item);
    const elapsed=stageElapsedSeconds(item,now);
    const time=elapsed!==null?t("workflow.elapsed",{time:duration(elapsed)}):"";
    return <div className="experience-transfer">
      <div>
        <span>{stageLabel(t,item)}{time?` · ${time}`:""}</span>
        <span>{value===null?"—":percent(value)}</span>
      </div>
      <progress aria-label={item.filename} max={100} value={value===null?undefined:value}/>
    </div>;
  }
  const total=Number(item.totalSize),done=Number(item.downloadedSize);
  const value=total>0&&Number.isFinite(done)?Math.min(100,Math.max(0,done/total*100)):null;
  return <div className="experience-transfer">
    <div><span>{bytes(item.speed)}/s</span><span>{value===null?t("status."+item.status):Math.round(value)+"%"}</span></div>
    <progress aria-label={item.filename} max={100} value={value===null?undefined:value}/>
  </div>;
}
function SpeedHistory({item}) {
  const [samples,setSamples]=useState([]);
  useEffect(()=>{
    if (!active(item)) return;
    setSamples(old=>addSpeedSample(old,Math.max(0,Number(item.speed)||0),Date.now()));
  },[item.speed,item.status]);
  const max=Math.max(1,...samples.map(sample=>sample.speed));
  const points=samples.map((sample,i)=>((i/Math.max(1,samples.length-1))*240)+","+(60-sample.speed/max*54)).join(" ");
  return <div className="experience-speed"><strong>{bytes(item.speed)}/s</strong>
    {samples.length>1 && <svg viewBox="0 0 240 64" aria-hidden="true"><path d="M0 60H240 M0 30H240" stroke="currentColor" opacity=".15" fill="none"/><polyline points={points} stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinejoin="round"/></svg>}
  </div>;
}
export function TransferInspector() {
  const {t}=useI18n();
  const id=useUIStore(s=>s.inspector);
  const item=useItem(id);
  if (!item) return null;
  return <aside className="experience-inspector" aria-label={t("experience.inspector")}>
    <header><strong>{t("experience.inspector")}</strong><IconButton label={t("common.closeDialog")} onClick={()=>useUIStore.getState().setInspector(null)}><LuX/></IconButton></header>
    <h2>{item.filename}</h2><p>{t("status."+item.status)}</p>
    {item.status!=="completed" && <><SpeedHistory key={id} item={item}/><TransferProgress item={item}/></>}
    <dl><div><dt>{t("details.transferred")}</dt><dd>{bytes(item.downloadedSize)}</dd></div><div><dt>{t("details.fileSize")}</dt><dd>{bytes(item.totalSize)}</dd></div>
    {active(item)&&<div><dt>{t("details.remaining")}</dt><dd>{duration(item.eta)}</dd></div>}
    {item.kind==="torrent"&&<div><dt>{t("downloads.peers",{count:item.peers||0})}</dt><dd>{item.peers||0}</dd></div>}</dl>
    <TransferControls key={id} item={item}/>
    {item.kind==="torrent" && <TorrentPieceMap key={id} item={item}/>}
    <RecoveryPanel key={"recovery-"+id} item={item}/>
    <ActivityTimeline key={"timeline-"+id} item={item}/>
  </aside>;
}
export function togglePulse() {
  if (!api.desktop) { useUIStore.getState().togglePulse(); return; }
  api.invoke("app:toggle-pulse").catch(error=>useUIStore.getState().notify(errorMessage(error),"error"));
}
export function PulseController() {
  const {t}=useI18n();
  const open=useUIStore(s=>s.pulse);
  const downloads=useDownloadStore(s=>s.downloads);
  const current=downloads.find(active)||downloads.find(item=>item.status==="paused");
  const item=useItem(current?.id);
  if(!open)return null;
  return <section className="experience-pulse" aria-label={t("experience.pulse")}>
    <header><LuActivity aria-hidden="true"/><strong>{t("experience.pulse")}</strong><IconButton label={t("common.closeDialog")} onClick={()=>useUIStore.getState().togglePulse()}><LuX/></IconButton></header>
    {item ? <><div className="pulse-filename" title={item.filename}>{item.filename}</div><TransferProgress item={item}/><TransferControls item={item}/></> : <p>{t("experience.idle")}</p>}
  </section>;
}
export function QuickLook() {
  const id=useUIStore(s=>s.quickLook);
  const item=useItem(id);
  if(!item)return null;
  return <QuickLookContent key={id} item={item}/>;
}
function QuickLookContent({item}) {
  const {t}=useI18n();
  const [preview,setPreview]=useState(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let current=true;
    api.invoke("download:local-preview",item.id).then(value=>{
      if(!current)return;
      if(value&&["image","video","audio"].includes(value.type)&&value.url)setPreview(value);
      else setError(t("enhance.previewUnavailable"));
    }).catch(error=>{if(current)setError(errorMessage(error));}).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[item.id,t]);
  return <Dialog title={t("enhance.preview")} description={item.filename} wide onClose={()=>useUIStore.getState().setQuickLook(null)}>
    <div className="experience-quick-look">
      {loading&&<p role="status">{t("shell.opening")}</p>}
      {error&&<p role="alert">{error}</p>}
      {preview?.type==="image"&&<img src={preview.url} alt={item.filename} onError={()=>setError(t("enhance.previewUnavailable"))}/>}
      {preview?.type==="video"&&<video src={preview.url} controls preload="metadata" onError={()=>setError(t("enhance.previewUnavailable"))}/>}
      {preview?.type==="audio"&&<audio src={preview.url} controls preload="metadata" onError={()=>setError(t("enhance.previewUnavailable"))}/>}
    </div>
    <footer className="dialog-footer"><Button disabled={!api.desktop} onClick={()=>api.invoke("download:open-file",item.id).catch(error=>setError(errorMessage(error)))}>{t("enhance.open")}</Button></footer>
  </Dialog>;
}


function RecoveryPanel({item}) {
  const {t}=useI18n();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  if(!["failed","paused","retrying"].includes(item.status))return null;
  const diagnosis=downloadHealthKey(item);
  const canRetry=item.status==="failed" && diagnosis==="enhance.healthRetry" && !item.returnedToBrowser;
  return <section className="experience-recovery"><h3>{t("workflow.recovery")}</h3>
    <p>{t(diagnosis)}</p>
    {error&&<p role="alert">{error}</p>}
    {canRetry&&<Button icon={LuRotateCcw} busy={busy} onClick={async()=>{setBusy(true);setError("");try{await api.invoke("download:retry",item.id);}catch(e){setError(errorMessage(e));}finally{setBusy(false);}}}>{t("downloads.retryLabel",{name:item.filename})}</Button>}
    <Button onClick={()=>{const ui=useUIStore.getState();ui.setInspector(null);ui.setDetails(item.id);}}>{t("details.title")}</Button>
  </section>;
}
function ActivityTimeline({item}) {
  const {t,language}=useI18n();
  const observed=useDownloadStore(state=>state.activityById?.get(item.id));
  const events=transferTimeline(item,observed||[]);
  return <section className="experience-timeline"><h3>{t("experience.activity")}</h3>
    <ol>{events.map((event,index)=><li key={event.time+":"+index}><span>{t(event.key)}</span><time dateTime={new Date(event.time).toISOString()}>{new Date(event.time).toLocaleString(language,{dateStyle:"short",timeStyle:"short"})}</time></li>)}</ol>
    <p>{t("experience.activityNote")}</p></section>;
}
