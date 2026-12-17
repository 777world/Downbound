(() => {
 "use strict";
 const api=globalThis.browser||globalThis.chrome,byId=id=>document.getElementById(id),list=byId("activity-list"),empty=byId("activity-empty"),summary=byId("activity-summary"),note=byId("activity-note");
 let inflight=false;const cards=new Map(),busy=new Set();
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 const format=n=>{if(!Number.isFinite(n)||n<=0)return "0 B";const units=["B","KB","MB","GB","TB"],i=Math.min(units.length-1,Math.floor(Math.log(n)/Math.log(1024)));return (n/1024**i).toFixed(i===0?0:1)+" "+units[i];};
 const send=async m=>{const r=await api.runtime.sendMessage(m);if(!r||r.success===false)throw Error(r?.error||"Desktop connection unavailable.");return r;};
 function card(row){
  const root=el("article","activity-row"),head=el("div","activity-row-head"),file=el("div","activity-file"),name=el("strong"),status=el("small"),controls=el("div","activity-controls"),button=el("button","icon"),track=el("div","activity-track"),fill=el("div","activity-fill"),meta=el("div","activity-meta"),bytes=el("span"),speed=el("span");
  button.type="button";file.append(name,status);controls.append(button);head.append(file,controls);track.append(fill);meta.append(bytes,speed);root.append(head,track,meta);
  return{root,name,status,button,track,fill,bytes,speed};
 }
 function render(value){
  const rows=Array.isArray(value.rows)?value.rows:[],n=value.activeCount||0;
  summary.textContent=n?n+" active"+(value.speed?" · "+format(value.speed)+"/s":""):"No active transfers";
  empty.hidden=rows.length>0;
  const ids=new Set(rows.map(r=>r.id));for(const [id,c] of cards)if(!ids.has(id)){c.root.remove();cards.delete(id);}
  for(const row of rows){
   let c=cards.get(row.id);if(!c){c=card(row);cards.set(row.id,c);}if(c.root.parentNode!==list)list.append(c.root);
   c.name.textContent=row.name;c.name.title=row.name;c.status.textContent=row.status;
   const percent=row.total?Math.min(100,Math.floor(100*row.bytes/row.total)):null;
   c.track.classList.toggle("indeterminate",percent===null&&["downloading","connecting","processing"].includes(row.status));
   c.fill.style.width=percent===null?(row.status==="completed"?"100%":"28%"):percent+"%";
   c.bytes.textContent=format(row.bytes)+(row.total?" / "+format(row.total):"");
   c.speed.textContent=row.speed?format(row.speed)+"/s":percent!==null?percent+"%":"";
   c.button.hidden=!row.canPause&&!row.canResume;c.button.disabled=busy.has(row.id);
   const action=row.canResume?"resume":"pause",label=action==="resume"?"Resume":"Pause";
   c.button.textContent=action==="resume"?"▶":"Ⅱ";c.button.setAttribute("aria-label",label+" "+row.name);c.button.title=label;
   c.button.onclick=async()=>{if(busy.has(row.id))return;busy.add(row.id);c.button.disabled=true;note.textContent="";try{render(await send({type:"activity-action",id:row.id,action,expected:row.status}));}catch(e){note.textContent=e.message;}finally{busy.delete(row.id);if(cards.has(row.id))cards.get(row.id).button.disabled=false;await refresh();}};
  }
 }
 async function refresh(){
  if(inflight||document.hidden||byId("view-activity").hidden)return;inflight=true;
  try{render(await send({type:"activity"}));if(note.dataset.offline==="true"){note.textContent="";delete note.dataset.offline;}}catch(e){summary.textContent="Desktop unavailable";note.textContent=e.message;note.dataset.offline="true";for(const c of cards.values())c.button.disabled=true;}
  finally{inflight=false;}
 }
 byId("activity-open").onclick=async()=>{try{await send({type:"show-desktop"});note.textContent="Opening Downbound...";}catch(e){note.textContent=e.message;}};
 document.addEventListener("downbound:view",e=>{if(e.detail==="activity")void refresh();});
 setInterval(refresh,1000);void refresh();
})();