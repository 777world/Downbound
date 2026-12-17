"use strict";
const {getBrowser}=require("./catalog");
const active=new Set(["queued","connecting","downloading","retrying","processing"]);
const states=new Set([...active,"paused","completed","failed","error","cancelled"]);
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const clean=(s)=>String(s||"Download").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,"").split(/[\\/]/).pop().replace(/(?:https?:|#|\?).*$/i,"").slice(0,160)||"Download";
const count=n=>Number.isFinite(n)&&n>=0?Math.min(Number.MAX_SAFE_INTEGER,Math.floor(n)):0;
function eligible(item,source){
 return item?.browserSource===source&&!item.privateSession&&!item.returnedToBrowser&&!item.pendingBrowserReconciliation&&!item.retainsBrowserCopy&&!item.awaitingBrowserConfirmation&&idPattern.test(item.id||"")&&states.has(item.status);
}
function createBrowserActivity(manager){
 const pending=new Set();
 function snapshot(source){
  getBrowser(source);
  const items=[...manager.items.values()].filter(i=>eligible(i,source)).sort((a,b)=>(active.has(b.status)||b.status==="paused")-(active.has(a.status)||a.status==="paused")||(Number(b.createdAt)||0)-(Number(a.createdAt)||0));
  let activeCount=0,bytes=0,total=0,speed=0,known=true;
  for(const i of items){if(!active.has(i.status))continue;activeCount++;bytes+=count(i.downloadedSize);total+=count(i.totalSize);speed+=count(i.speed);if(!count(i.totalSize))known=false;}
  return{activeCount,percent:activeCount&&known&&total?Math.min(100,Math.floor(100*bytes/total)):null,speed:count(speed),rows:items.slice(0,20).map(i=>({id:i.id,name:clean(i.filename),status:i.status,bytes:count(i.downloadedSize),total:count(i.totalSize),speed:count(i.speed),canPause:active.has(i.status)&&i.status!=="processing",canResume:i.status==="paused"}))};
 }
 async function control(source,id,action,expected){
  if(!idPattern.test(id||"")||!["pause","resume"].includes(action)||!states.has(expected))throw Error("Invalid transfer action.");
  const item=manager.items.get(id);
  if(!eligible(item,source)||item.status!==expected)throw Error("Transfer changed. Refresh activity.");
  if(action==="pause"&&(!active.has(item.status)||item.status==="processing")||action==="resume"&&item.status!=="paused")throw Error("Action unavailable.");
  if(pending.has(id))throw Error("Transfer action already running.");
  pending.add(id);try{if((await manager[action](id))===false)throw Error("Transfer changed. Refresh activity.");return snapshot(source);}finally{pending.delete(id);}
 }
 return{snapshot,control};
}
module.exports={createBrowserActivity};