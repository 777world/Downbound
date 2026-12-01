import React,{useEffect,useMemo,useState} from "react";
import {api} from "../api";
import useSettingsStore from "../stores/useSettingsStore";
import {Button,ErrorBanner} from "./ui";
const EMPTY={enabled:false,interfaceLuid:"",interfaceGuid:"",interfaceName:""};
function likelyTunnel(adapter){return adapter.type===131||/vpn|wireguard|wintun|tap|tun|openvpn|tailscale|proton|nord|mullvad|zerotier/i.test((adapter.name||"")+" "+(adapter.description||""))}
export default function VpnKillSwitchCard(){
 const settings=useSettingsStore(s=>s.settings),save=useSettingsStore(s=>s.save);
 const [adapters,setAdapters]=useState([]),[config,setConfig]=useState(settings.vpnKillSwitch||EMPTY),[native,setNative]=useState(null),[selected,setSelected]=useState(settings.vpnKillSwitch?.interfaceLuid||""),[busy,setBusy]=useState(false),[confirmEnable,setConfirmEnable]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const up=useMemo(()=>adapters.filter(x=>x.isUp),[adapters]);
 async function load(){
  setError("");
  try{
   const [items,state]=await Promise.all([api.invoke("vpn:interfaces"),api.invoke("vpn:status")]);
   setAdapters(items);
   const next=state.config||EMPTY;setConfig(next);setNative(state.native||null);
   setSelected(next.interfaceLuid||items.find(x=>x.isUp&&likelyTunnel(x))?.luid||"");
   if(next.enabled&&state.native?.available===false)setError(state.native.error||"The installed WFP filters could not be inspected.");
  }catch(e){setError(String(e.message||e))}
 }
 useEffect(()=>{void load()},[]);
 async function action(fn,message){
  setBusy(true);setError("");setNotice("");setConfirmEnable(false);
  try{
   const result=await fn();const next=result.config||config;setConfig(next);setNative(result.native||null);
   // The dedicated IPC route owns the persisted configuration.
   setNotice(next.enabled&&!(result.native?.available&&result.native.enabled&&result.native.complete&&result.native.interfaceLuid===next.interfaceLuid)?"Windows filter state could not be verified. Do not rely on protection.":message);
  }catch(e){setError(String(e.message||e))}
  finally{setBusy(false)}
 }
 async function enable(){
  const adapter=up.find(x=>x.luid===selected);
  if(!adapter){setError("Choose an active VPN tunnel adapter.");return}
  await action(()=>api.invoke("vpn:enable",{luid:adapter.luid,guid:adapter.guid,name:adapter.name}),"VPN protection installed. Windows Filtering Platform is enforcing the selected interface.");
 }
 async function disable(){
  await action(()=>api.invoke("vpn:disable"),"VPN protection removed. Downbound networking is no longer restricted to the VPN adapter.");
 }
 async function refresh(){
  await action(()=>api.invoke("vpn:refresh"),"VPN protection refreshed for the current media-tool paths.");
 }
 const selectedAdapter=up.find(x=>x.luid===selected);
 const nativeMismatch=config.enabled&&native?.available===true&&native.enabled&&native.interfaceLuid!==config.interfaceLuid;
 const verified=config.enabled&&native?.available===true&&native.enabled===true&&native.complete===true&&!nativeMismatch;
 const nativeIncomplete=config.enabled&&!verified;
 return <section className="settings-panel vpn-kill-switch-card" data-setting-target="vpn" tabIndex={-1}>
  <div className="settings-section-heading">
   <h2>VPN kill switch</h2>
   <p>Windows Filtering Platform enforcement is under isolated leak validation. Activation is unavailable in this build.</p>
  </div>
  {error&&<ErrorBanner>{error}</ErrorBanner>}
  {notice&&<p className="setting-description" role="status">{notice}</p>}
  {config.enabled?<>
   <div className="setting-row">
    <div><strong>{verified?"Protection filters verified":"Protection not verified"}</strong><p>{config.interfaceName} · {config.interfaceLuid}</p></div>
    <span>{verified?"Verified":"Check filters"}</span>
   </div>
   {native?.available===true&&<p className="setting-description">{native.filterCount} / {native.expectedFilterCount} persistent filters verified{native.interfaceLuid?" · interface "+native.interfaceLuid:""}.</p>}
   {native?.available===false&&<ErrorBanner>Filter status could not be inspected: {native.error||"unknown WFP status"}</ErrorBanner>}
   {nativeIncomplete&&<ErrorBanner>Protection is incomplete. Refresh the filters to include newly installed media tools.</ErrorBanner>}
   {nativeMismatch&&<ErrorBanner>The installed filters target a different network adapter. Refresh protection before downloading.</ErrorBanner>}
   <div className="setting-actions settings-form-actions">
    <Button disabled={busy} onClick={refresh}>Refresh protection</Button>
    <Button disabled={busy} onClick={disable} variant="secondary">Disable kill switch</Button>
   </div>
  </>:<>
   <div className="setting-row">
    <label className="settings-form-field"><span>VPN tunnel adapter</span>
    <select id="vpn-killswitch-adapter" value={selected} onChange={e=>{setSelected(e.target.value);setConfirmEnable(false)}} disabled={busy||!up.length}>
     <option value="">Select an active VPN adapter</option>
     {up.map(adapter=><option key={adapter.luid} value={adapter.luid}>{adapter.name} — {adapter.description}{likelyTunnel(adapter)?" · likely VPN":""}</option>)}
    </select></label>
   </div>
   {selectedAdapter&&!likelyTunnel(selectedAdapter)&&<p className="setting-description">This adapter does not look like a known VPN tunnel. Verify its name and description carefully; selecting ordinary Ethernet or Wi-Fi will not provide VPN protection.</p>}
   {!up.length&&<p className="setting-description">No active network adapters were found. Connect your VPN first.</p>}
   {confirmEnable?<div className="vpn-confirmation">
    <p><strong>Confirm network protection</strong></p>
    <p>Downbound, yt-dlp, FFmpeg and FFprobe will be blocked from outbound connections unless Windows routes them through this adapter. Windows DNS Client UDP/TCP port 53 queries are also restricted to this adapter, which affects DNS resolution for other apps. Loopback stays available. Other apps' general traffic and browser DNS-over-HTTPS are not blocked.</p>
    <p>Rules persist after Downbound closes and across restarts. You can remove them here before uninstalling. Administrator approval is required.</p>
    <div className="setting-actions settings-form-actions">
     <Button disabled={busy} onClick={enable}>Approve and enable</Button>
     <Button disabled={busy} onClick={()=>setConfirmEnable(false)} variant="secondary">Cancel</Button>
    </div>
   </div>:<Button disabled={true} onClick={()=>{setError("");setConfirmEnable(true)}}>Validation pending</Button>}
  </>}
  <div className="setting-description">
   <p><strong>Coverage:</strong> Downbound's own transfers, torrent engine and listed media executables. Browser traffic, other apps' non-DNS traffic and browser DoH are outside this app-scoped rule set.</p>
   <p><strong>Fail-closed behaviour:</strong> If the chosen VPN adapter disappears or changes, new Downbound connections on other interfaces are blocked. Re-select the tunnel after a VPN adapter change.</p>
  </div>
  <button type="button" className="text-button" onClick={()=>void load()} disabled={busy}>Refresh adapters and status</button>
 </section>
}
