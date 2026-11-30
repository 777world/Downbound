import React,{useEffect,useState} from "react";
import {api,errorMessage} from "../api";
import {Button,ErrorBanner} from "./ui";
export default function DebridCard(){
 const [account,setAccount]=useState({connected:false}),[token,setToken]=useState(""),[url,setUrl]=useState(""),[preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[status,setStatus]=useState("");
 useEffect(()=>{api.invoke("debrid:status").then(setAccount).catch(e=>setError(errorMessage(e)))},[]);
 async function run(fn){setBusy(true);setError("");setStatus("");try{await fn()}catch(e){setError(errorMessage(e))}finally{setBusy(false)}}
 return <section className="settings-panel">
 <div className="settings-section-heading"><h2>Real-Debrid</h2><p>Use an existing authorized account for supported file hosts. Tokens are held only for this session; private transfers do not enter persistent history. No subscription is purchased by Downbound.</p></div>
 {error&&<ErrorBanner>{error}</ErrorBanner>}
 {!account.connected?<form onSubmit={e=>{e.preventDefault();void run(async()=>{const value=token;setToken("");setAccount(await api.invoke("debrid:connect",value))})}}><div className="setting-row"><label>Account API token <input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} required disabled={busy}/></label><Button type="submit" disabled={busy}>Connect</Button></div></form>:<>
 <div className="setting-row"><span>{account.username} · {account.type}</span><Button disabled={busy} onClick={()=>run(async()=>{setAccount(await api.invoke("debrid:disconnect"));setPreview(null);setUrl("")})}>Disconnect</Button></div>
 <form onSubmit={e=>{e.preventDefault();void run(async()=>{setPreview(null);setPreview(await api.invoke("debrid:analyze",url))})}}><div className="setting-row"><label>Authorized file-host URL <input type="url" value={url} onChange={e=>{setUrl(e.target.value);setPreview(null)}} required disabled={busy}/></label><Button type="submit" disabled={busy}>Analyze</Button></div></form>
 {preview&&<div className="setting-row"><span>{preview.filename} · {preview.filesize.toLocaleString()} bytes</span><Button disabled={busy} onClick={()=>run(async()=>{const id=preview.id;setPreview(null);await api.invoke("debrid:queue",id);setUrl("");setStatus("Private download queued.")})}>Download privately</Button></div>}</>}
 {status&&<p role="status">{status}</p>}
 </section>
}
