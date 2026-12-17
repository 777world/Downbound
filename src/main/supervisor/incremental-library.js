"use strict";
const {randomUUID}=require("node:crypto"),{MAX_ROWS,MAX_PAGE}=require("./library");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const count=(x,max=MAX_ROWS*2)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const modes=["full","delta"];
const same=(a,b)=>!!a&&!!b&&Object.keys(a).every(k=>a[k]===b[k]);
const change=c=>exact(c,["id","row"])&&uuid(c.id)&&(c.row===null||require("./unified-library").validRow(c.row)&&c.row.id===c.id);
function validRequest(op,a){
 if(op==="sync.open")return exact(a,["revision"])&&(a.revision===null||uuid(a.revision));
 if(op==="sync.page")return exact(a,["token","offset"])&&uuid(a.token)&&count(a.offset);
 if(op==="sync.close")return exact(a,["token"])&&uuid(a.token);
 return false;
}
function validResult(op,r){
 if(op==="sync.open")return exact(r,["token","revision","base","mode","total","changes"])&&uuid(r.token)&&uuid(r.revision)&&modes.includes(r.mode)&&(r.mode==="full"?r.base===null&&r.changes===r.total:uuid(r.base))&&count(r.total,MAX_ROWS)&&count(r.changes);
 if(op==="sync.close")return exact(r,["closed"])&&r.closed===true;
 if(op==="sync.page")return exact(r,["token","offset","next","changes","rows"])&&uuid(r.token)&&[r.offset,r.next,r.changes].every(n=>count(n))&&r.offset<=r.next&&r.next<=r.changes&&Array.isArray(r.rows)&&r.rows.length<=MAX_PAGE&&r.next===r.offset+r.rows.length&&(r.next>r.offset||r.next===r.changes)&&r.rows.every(change);
 return false;
}
function matches(op,r,a){return op==="sync.open"?r.mode==="full"||r.base===a.revision:op==="sync.page"?r.token===a.token&&r.offset===a.offset:true;}
function createIncrementalLibrary(manager,ErrorType,{now=Date.now,ttl=120000}={}){
 const snapshots=new Map();let latest=null,lease=null,timer=null,closed=false;
 const fail=code=>{throw new ErrorType(code);};
 function clear(){clearTimeout(timer);timer=null;lease=null;}
 function collect(){
  const rows=new Map(),project=require("./unified-library").project;
  for(const item of manager.items.values()){
   const row=project(item,manager);if(!row)continue;
   if(rows.size>=MAX_ROWS||rows.has(row.id))fail("UNAVAILABLE");
   const old=latest?.rows.get(row.id);rows.set(row.id,same(old,row)?old:row);
  }
  if(latest&&latest.rows.size===rows.size&&[...rows].every(([id,r])=>latest.rows.get(id)===r))return latest;
  latest={revision:randomUUID(),rows};snapshots.set(latest.revision,latest);
  while(snapshots.size>2)snapshots.delete(snapshots.keys().next().value);
  return latest;
 }
 function handle(req){
  const {op,args}=req;if(!validRequest(op,args))fail("INVALID_REQUEST");if(closed)fail("NOT_FOUND");
  if(op==="sync.open"){
   // One authorized desktop reader; a new open supersedes an abandoned lease.
   const base=args.revision===null?null:snapshots.get(args.revision)||null,current=collect(),changes=[];
   for(const [id,row] of current.rows)if(!base||!same(base.rows.get(id),row))changes.push({id,row});
   if(base)for(const id of base.rows.keys())if(!current.rows.has(id))changes.push({id,row:null});
   clear();const token=randomUUID();lease={token,changes,expires:now()+ttl};
   timer=setTimeout(clear,ttl);timer.unref?.();
   return{token,revision:current.revision,base:base?.revision||null,mode:base?"delta":"full",total:current.rows.size,changes:changes.length};
  }
  if(!lease||lease.expires<=now()){clear();fail("NOT_FOUND");}
  if(lease.token!==args.token)fail("NOT_FOUND");
  if(op==="sync.close"){clear();return{closed:true};}
  if(args.offset>lease.changes.length)fail("INVALID_REQUEST");
  const rows=[];let next=args.offset;
  while(next<lease.changes.length&&rows.length<MAX_PAGE){
   const candidate={token:lease.token,offset:args.offset,next:next+1,changes:lease.changes.length,rows:[...rows,lease.changes[next]]};
   if(Buffer.byteLength(JSON.stringify({v:1,id:req.id,ok:true,result:candidate}))>7900)break;
   rows.push(lease.changes[next++]);
  }
  if(next===args.offset&&next<lease.changes.length)fail("UNAVAILABLE");
  return{token:lease.token,offset:args.offset,next,changes:lease.changes.length,rows};
 }
 handle.close=()=>{closed=true;clear();snapshots.clear();latest=null;};
 return handle;
}
function createDesktopIncrementalLibrary({request}){
 let revision=null,rows=new Map(),tail=Promise.resolve(),closed=false;
 const order=(a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id);
 const copy=r=>({...r});
 async function refresh(){
  if(closed)throw Error("Library client closed");
  const args={revision},o=await request("sync.open",args);
  if(!validResult("sync.open",o)||!matches("sync.open",o,args))throw Error("Invalid library revision");
  const next=o.mode==="full"?new Map():o.changes===0?rows:new Map(rows),seen=new Set();let failed=false;
  try{
   for(let offset=0;offset<o.changes;){
    const a={token:o.token,offset},p=await request("sync.page",a);
    if(!validResult("sync.page",p)||!matches("sync.page",p,a)||p.changes!==o.changes)throw Error("Inconsistent library page");
    for(const c of p.rows){
     if(seen.has(c.id))throw Error("Duplicate library change");seen.add(c.id);
     if(c.row===null){if(o.mode==="full"||!next.delete(c.id))throw Error("Invalid library removal");}
     else next.set(c.id,copy(c.row));
    }offset=p.next;
   }
   if(next.size!==o.total)throw Error("Inconsistent library total");
  }catch(e){failed=true;throw e;}
  finally{try{await request("sync.close",{token:o.token});}catch(e){if(!failed)throw e;}}
  if(closed)throw Error("Library client closed");
  rows=next;revision=o.revision;
  return{mode:o.mode,changes:o.changes,total:rows.size,revision};
 }
 function serial(fn){const task=tail.then(fn);tail=task.catch(()=>{});return task;}
 return{refresh:()=>serial(refresh),snapshot:()=>[...rows.values()].sort(order).map(copy),get:id=>rows.has(id)?copy(rows.get(id)):null,async close(){closed=true;await tail;rows.clear();revision=null;}};
}
module.exports={validRequest,validResult,matches,createIncrementalLibrary,createDesktopIncrementalLibrary};