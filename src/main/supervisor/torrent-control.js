"use strict";
const {randomUUID}=require("node:crypto"),{SupervisorError}=require("./protocol"),wire=require("./torrent-wire");
const MAX_COMMANDS=1024,MAX_QUERIES=32,MAX_ACTIVE=8;
const transitions={pause:new Set(["queued","connecting","downloading","retrying"]),resume:new Set(["paused"]),cancel:new Set(["queued","connecting","downloading","retrying","paused","failed"]),"finish-seeding":new Set(["seeding","processing","downloading"])};
const eligible=i=>i&&i.kind==="torrent"&&!i.privateSession&&!i.sessionRequired&&!i.sessionHeaders&&!i.networkPolicy&&!i.playbackRequired&&!i.browserPayloadPath&&!i.browserTransferId&&!i.browserSource&&!Object.keys(i.headers||{}).some(k=>/^(authorization|cookie|proxy-authorization)$/i.test(k));
function row(item,epoch){
 const n=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER?x:0;
 const name=typeof item.filename==="string"&&item.filename.length<=255&&!/[\\/\x00-\x1f\x7f]|magnet:|https?:|[?&](?:token|sig|key)=/i.test(item.filename)?item.filename:"Torrent";
 return {epoch,id:item.id,kind:"torrent",category:"Torrents",filename:name||"Torrent",createdAt:item.createdAt,status:item.status,downloadedSize:n(item.downloadedSize),totalSize:n(item.totalSize),speed:n(item.speed),uploadSpeed:n(item.uploadSpeed),peers:Math.floor(n(item.peers)),seeds:Math.floor(n(item.seeds)),stage:["metadata","seeding","verifying","publishing"].includes(item.stage)?item.stage:null,seedRemaining:Math.floor(n(item.seedRemaining))};
}
function createTorrentControl(manager,{now=Date.now,enableAdmission=false,resolveSource=null}={}){
 const epoch=randomUUID(),ledger=new Map(),queries=new Map(),busy=new Map();let closing=false;
 const fail=code=>{throw new SupervisorError(code);};const admission=enableAdmission?require("./torrent-admission").createTorrentAdmission(manager,{epoch,now,resolveSource}):null;
 const receipt=e=>({epoch,id:e.id,commandId:e.commandId,action:e.action,state:e.state});
 const mapReceipt=e=>({epoch,id:e.id,queryId:e.queryId,state:e.state,map:e.map});
 function handle({op,args}){
  if(!wire.validRequest(op,args))fail("INVALID_REQUEST");
  if(op==="torrent.info")return{epoch};
  if(args.epoch!==epoch)fail("NOT_FOUND");if(op.startsWith("torrent.admission-")){if(!admission)fail("NOT_FOUND");return admission.handle({op,args});}
  if(op==="torrent.status"){const e=ledger.get(args.commandId);if(!e)fail("NOT_FOUND");return receipt(e);}
  if(op==="torrent.submit"){
   const prior=ledger.get(args.commandId);
   if(prior){if(prior.id!==args.id||prior.action!==args.action||prior.expected!==args.expected)fail("INVALID_REQUEST");return receipt(prior);}
  }
  const item=manager.items.get(args.id);
  if(!eligible(item))fail("NOT_FOUND");
  if(op==="torrent.get"){const result=row(item,epoch);if(!wire.validResult(op,result))fail("UNAVAILABLE");return result;}
  if(op==="torrent.pieces"){
   for(const [key,e] of queries)if(e.state==="ready"&&now()-e.finishedAt>10000)queries.delete(key);
   const old=queries.get(args.queryId);
   if(old){if(old.id!==args.id)fail("INVALID_REQUEST");return mapReceipt(old);}
   if(closing||queries.size>=MAX_QUERIES||[...queries.values()].filter(e=>e.state==="pending").length>=MAX_ACTIVE)fail("BUSY");
   const engine=manager.running.get(args.id)||manager.pausedEngines.get(args.id);
   const e={id:args.id,queryId:args.queryId,state:"pending",map:null};queries.set(e.queryId,e);
   e.task=Promise.resolve().then(async()=>{
    try{const map=await engine?.pieceMap?.();if(manager.items.get(e.id)===item&&eligible(item)&&wire.validMap(map))e.map=map;}catch{}
    finally{e.state="ready";e.finishedAt=now();}
   });
   return mapReceipt(e);
  }
  if(closing||busy.size>=MAX_ACTIVE||busy.has(args.id)||ledger.size>=MAX_COMMANDS)fail("BUSY");
  if(item.status!==args.expected||!transitions[args.action]?.has(item.status)||(args.action==="finish-seeding"&&(item.stage!=="seeding"||!manager.running.get(args.id)?.finishSeeding))||(args.action!=="finish-seeding"&&item.stage==="seeding"))fail("INVALID_REQUEST");
  const e={...args,state:"pending"};ledger.set(e.commandId,e);
  const task=Promise.resolve().then(async()=>{
   const current=manager.items.get(e.id);
   if(current!==item||!eligible(current)||current.status!==e.expected||(e.action==="finish-seeding"?current.stage!=="seeding":current.stage==="seeding")){e.state="rejected";return;}
   try{
    const result=e.action==="finish-seeding"?await manager.running.get(e.id)?.finishSeeding?.():await manager[e.action](e.id);
    if(result===false){e.state="rejected";return;}
    const status=manager.items.get(e.id)?.status;
    e.state=e.action==="finish-seeding"?(result===true||status==="completed"?"applied":"uncertain"):result===true&&(e.action==="pause"?status==="paused":e.action==="cancel"?status==="cancelled":true)?"applied":"uncertain";
   }catch{e.state="uncertain";}
  }).finally(()=>busy.delete(e.id));busy.set(e.id,task);
  return receipt(e);
 }
 return {handle,approveDestination:admission?.approveDestination,async close(){closing=true;await admission?.close();await Promise.all([...busy.values(),...Array.from(queries.values(),e=>e.task)]);queries.clear();}};
}
module.exports={createTorrentControl,eligible,row};