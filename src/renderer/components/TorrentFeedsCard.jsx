import React,{useEffect,useState} from "react";
import {api,errorMessage} from "../api";
import {Button,ErrorBanner} from "./ui";
export default function TorrentFeedsCard(){
 const [feeds,setFeeds]=useState([]),[url,setUrl]=useState(""),[include,setInclude]=useState(""),[exclude,setExclude]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[preview,setPreview]=useState(null);
 const refresh=async()=>setFeeds(await api.invoke("rss:list"));
 useEffect(()=>{refresh().catch(e=>setError(errorMessage(e)))},[]);
 async function run(fn){setBusy(true);setError("");try{await fn();await refresh()}catch(e){setError(errorMessage(e))}finally{setBusy(false)}}
 const terms=v=>v.split(",").map(x=>x.trim()).filter(Boolean);
 return <section className="settings-panel" data-setting-target="rss" tabIndex={-1}>
  <div className="settings-section-heading"><h2>Torrent RSS</h2><p>Watch public feeds for authorized torrents. New matching entries can join the download queue automatically. Historical entries are skipped on the first check.</p></div>
  {error&&<ErrorBanner>{error}</ErrorBanner>}
  <form onSubmit={e=>{e.preventDefault();void run(async()=>{await api.invoke("rss:add",{url,rule:{include:terms(include),exclude:terms(exclude),maxPerPoll:3},intervalMinutes:15});setUrl("");setInclude("");setExclude("")})}}>
   <div className="setting-row"><label className="settings-form-field"><span>Public HTTPS feed</span><input type="url" value={url} onChange={e=>setUrl(e.target.value)} required disabled={busy} placeholder="https://example.org/feed.xml"/></label></div>
   <div className="setting-row"><label className="settings-form-field"><span>Required terms (comma separated)</span><input value={include} onChange={e=>setInclude(e.target.value)} required disabled={busy} placeholder="Linux, ISO"/></label></div>
   <div className="setting-row"><label className="settings-form-field"><span>Excluded terms (comma separated)</span><input value={exclude} onChange={e=>setExclude(e.target.value)} disabled={busy} placeholder="beta"/></label></div>
   <div className="settings-form-actions"><Button type="submit" disabled={busy}>Add disabled subscription</Button></div>
  </form>
  {feeds.map(feed=><div className="setting-row settings-feed-row" key={feed.id}>
   <div><strong>{feed.label}</strong><p>{feed.url}</p><small>{feed.enabled?"Enabled · checks every "+feed.intervalMinutes+" minutes":"Disabled"}{feed.result?" · last check: "+feed.result.queued+" queued, "+feed.result.uncertain+" uncertain":""}</small>{feed.error&&<p role="status">{feed.error}</p>}</div>
   <div className="settings-form-actions"><Button disabled={busy} onClick={()=>run(async()=>setPreview({id:feed.id,items:await api.invoke("rss:preview",feed.id)}))}>Preview</Button> <Button disabled={busy} onClick={()=>run(()=>api.invoke("rss:enable",feed.id,!feed.enabled))}>{feed.enabled?"Disable":"Enable automation"}</Button> <Button disabled={busy||!feed.enabled} onClick={()=>run(()=>api.invoke("rss:poll",feed.id))}>Check now</Button> <Button disabled={busy} onClick={()=>run(async()=>{await api.invoke("rss:remove",feed.id);setPreview(null)})}>Remove</Button></div>
  </div>)}
  {preview&&<div role="status"><h3>Feed preview</h3>{preview.items.length?preview.items.map(item=><p key={item.key}>{item.matched?"Match: ":"Skipped: "}{item.title}</p>):<p>No supported magnet entries.</p>}</div>}
 </section>
}
