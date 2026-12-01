import React,{useEffect,useState} from "react";
import {api,errorMessage} from "../api";
import {Button,ErrorBanner} from "./ui";
export default function PhonePairingCard(){
 const [addresses,setAddresses]=useState([]),[address,setAddress]=useState(""),[peer,setPeer]=useState(""),[session,setSession]=useState({active:false}),[token,setToken]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>{Promise.all([api.invoke("phone:addresses"),api.invoke("phone:status")]).then(([a,s])=>{setAddresses(a);setAddress(a[0]?.address||"");setSession(s)}).catch(e=>setError(errorMessage(e)));const t=setInterval(()=>api.invoke("phone:status").then(s=>{setSession(s);if(!s.active)setToken("")}).catch(()=>{}),5000);return()=>clearInterval(t)},[]);
 async function run(fn){setBusy(true);setError("");try{await fn()}catch(e){setError(errorMessage(e))}finally{setBusy(false)}}
 return <section className="settings-panel phone-pairing-panel">
 <div className="settings-section-heading"><h2>Phone remote control</h2><p>Pair one phone on the same private network. Requires a TLS certificate trusted by the phone and valid for the selected PC address, plus its matching private key. Sessions expire after one hour. No automatic firewall changes.</p></div>
 {error&&<ErrorBanner>{error}</ErrorBanner>}
 {session.active?<><div className="setting-row"><div><strong>{session.url}</strong><p>Allowed phone: {session.peer}</p></div><Button disabled={busy} onClick={()=>run(async()=>{setSession(await api.invoke("phone:stop"));setToken("")})}>Stop pairing</Button></div>
 {token?<div className="setting-row"><label>One-time displayed session key<input readOnly value={token} aria-label="Phone session key" /></label><Button onClick={()=>setToken("")}>Hide key</Button></div>:<p>Session key hidden. Stop and create a fresh pairing if you lost it.</p>}</>:<form onSubmit={e=>{e.preventDefault();void run(async()=>{const result=await api.invoke("phone:start",{address,peer});if(result?.active){const {token:key,...rest}=result;setSession(rest);setToken(key)}})}}>
 <div className="setting-row"><label htmlFor="phone-pc-address">PC address</label><select id="phone-pc-address" value={address} onChange={e=>setAddress(e.target.value)} required disabled={busy}>{addresses.map(a=><option key={a.address} value={a.address}>{a.name} · {a.address}</option>)}</select></div>
 <div className="setting-row"><label htmlFor="phone-peer-address">Phone Wi-Fi IPv4 address</label><input id="phone-peer-address" value={peer} onChange={e=>setPeer(e.target.value)} required placeholder="192.168.1.20" disabled={busy}/></div>
 <div className="phone-pairing-actions"><Button type="submit" disabled={busy||!address}>Choose TLS files and pair</Button></div>
 </form>}
 <p className="phone-pairing-note">Open the displayed HTTPS address on your phone and paste the session key. Never ignore certificate warnings or share the key. Only public HTTPS downloads can be submitted remotely.</p>
 </section>
}
