import React,{useState,useEffect} from "react";
import {Button} from "./ui";
const presets={Cloudflare:["1.1.1.1","1.0.0.1"],Google:["8.8.8.8","8.8.4.4"],Quad9:["9.9.9.9","149.112.112.112"]};
export default function DnsSettingsCard({servers,disabled,onSave}){
 const [draft,setDraft]=useState((servers||[]).join(", "));
 useEffect(()=>setDraft((servers||[]).join(", ")),[servers]);
 return <section className="settings-panel" data-setting-target="dns" tabIndex={-1}>
  <div className="settings-section-heading"><h2>Custom DNS</h2><p>Use a chosen resolver for new ordinary HTTP(S) file transfers. Other protocols, browser transfers, media providers and torrents still use their own network settings. This is not a VPN kill switch.</p></div>
  <form onSubmit={event=>{event.preventDefault();void onSave(draft.split(",").map(x=>x.trim()).filter(Boolean))}}>
   <div className="setting-row"><label className="settings-form-field"><span>DNS servers</span><input aria-label="DNS servers" value={draft} disabled={disabled} onChange={e=>setDraft(e.target.value)} placeholder="1.1.1.1, 1.0.0.1"/></label></div>
   <div className="settings-form-actions"><Button type="submit" disabled={disabled}>Apply</Button></div>
   <div className="settings-form-actions">{Object.entries(presets).map(([name,values])=><Button key={name} disabled={disabled} onClick={()=>setDraft(values.join(", "))}>{name}</Button>)} <Button disabled={disabled} onClick={()=>{setDraft("");void onSave([])}}>Use system DNS</Button></div>
  </form>
  <p role="status" className="settings-form-status">{servers?.length?"Custom DNS configured for future file transfers. No system fallback on resolver failure.":"System DNS active."}</p>
 </section>
}
