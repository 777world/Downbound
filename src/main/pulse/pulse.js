"use strict";
const el=id=>document.getElementById(id);
let current=null, timer=null, busy=false, disposed=false;
const rate=value=>{
  const units=["B/s","KiB/s","MiB/s","GiB/s"];let n=value,i=0;
  while(n>=1024&&i<units.length-1){n/=1024;i++;}
  return n.toFixed(i?1:0)+" "+units[i];
};
function render(state){
  current=state;
  document.documentElement.lang=state.language;
  document.documentElement.dir=state.direction;
  document.documentElement.style.colorScheme=state.mode;
  for(const [key,value] of Object.entries(state.colors))if(/^#[a-f0-9]{6}$/i.test(value))document.documentElement.style.setProperty(key,value);
  el("title").textContent="Downbound · "+state.labels.title;
  el("close").setAttribute("aria-label",state.labels.close);
  el("open").textContent=state.labels.open;
  el("idle").textContent=state.labels.idle;
  el("idle").hidden=!!state.item;el("transfer").hidden=!state.item;el("action").hidden=!state.item;
  if(!state.item)return;
  const item=state.item;
  el("filename").textContent=item.filename;el("filename").title=item.filename;
  el("status").textContent=state.labels.transfer;el("rate").textContent=rate(item.speed);
  const progress=el("progress");
  progress.setAttribute("aria-label",item.filename);
  if(item.totalSize>0)progress.value=Math.min(100,item.downloadedSize/item.totalSize*100);else progress.removeAttribute("value");
  el("action").textContent=state.labels.action;el("action").title=state.labels.action;el("action").disabled=busy||state.busy;
}
async function refresh(){
  clearTimeout(timer);
  if(disposed)return;
  try{render(await window.pulse.snapshot());}
  catch{el("error").hidden=false;el("error").textContent=current?.labels.failed||"Pulse unavailable";el("action").disabled=true;}
  finally{if(!disposed)timer=setTimeout(refresh,1000);}
}
async function control(action,id){
  if(busy)return;
  busy=true;el("action").disabled=true;el("error").hidden=true;
  try{const result=await window.pulse.control(action,id);if(result===false)throw Error("Unavailable");}
  catch{el("error").hidden=false;el("error").textContent=current?.labels.failed||"Pulse unavailable";}
  finally{busy=false;if(action!=="close")refresh();}
}
el("close").addEventListener("click",()=>control("close"));
el("open").addEventListener("click",()=>control("open"));
el("action").addEventListener("click",()=>{const item=current?.item;if(item)control(item.status==="paused"?"resume":"pause",item.id);});
window.addEventListener("pagehide",()=>{disposed=true;clearTimeout(timer);});
refresh();

