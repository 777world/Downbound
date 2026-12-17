"use strict";
const {SupervisorError,STATES,validResult}=require("./protocol");
const ACTIVE=new Set(["connecting","downloading","processing","seeding"]);
const visible=(item,manager)=>item && !item.privateSession && !item.sessionRequired && item.networkPolicy!=="debrid-private" && (!require("./browser-transfer-policy").isBrowser(item)||require("./browser-transfer-policy").eligibleBrowser(item,manager));
const number=value=>typeof value==="number"&&Number.isFinite(value)&&value>=0?value:0;
const {createLibrary,MAX_ROWS}=require("./library");
function display(item,manager){
 if(!visible(item,manager)||!STATES.has(item.status))return null;
 const row={id:item.id,status:item.status,downloadedSize:number(item.downloadedSize),totalSize:number(item.totalSize),speed:number(item.speed),filename:item.filename,createdAt:item.createdAt,kind:item.kind,category:item.category};
 return validResult("transfers.display",row)?row:null;
}
function createReadModel(manager,{enableUnified=false,listQueues=null,enableIncremental=false}={}) {
  if (!(manager?.items instanceof Map)) throw new TypeError("Transfer manager required");
  const unified=enableUnified?require("./unified-library").createUnifiedLibrary(manager,SupervisorError,{listQueues}):null;
  const sync=enableUnified&&enableIncremental?require("./incremental-library").createIncrementalLibrary(manager,SupervisorError):null;
  const library=createLibrary({ErrorType:SupervisorError,readRows:()=>{
    const rows=[];
    for(const item of manager.items.values()){const row=display(item,manager);if(row){rows.push(row);if(rows.length>MAX_ROWS)throw new SupervisorError("UNAVAILABLE");}}
    return rows.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  }});
  const read=request=>{
    if(request.op.startsWith("sync.")){if(!sync)throw new SupervisorError("NOT_FOUND");return sync(request);}
    if(request.op.startsWith("unified.")){if(!unified)throw new SupervisorError("NOT_FOUND");return unified(request);}
    if(request.op.startsWith("control.")||request.op.startsWith("media.")||request.op.startsWith("torrent.")||request.op.startsWith("rss.")||request.op.startsWith("queues.")||request.op.startsWith("actions.")||request.op.startsWith("browser.")||request.op.startsWith("preferences.")||request.op.startsWith("review.")||request.op.startsWith("files.")||request.op.startsWith("background.")||request.op.startsWith("destinations.")||request.op.startsWith("compat."))throw new SupervisorError("NOT_FOUND");
    if(["library.open","library.page","library.close"].includes(request.op))return library(request);
    if(request.op==="health") return {ready:true};
    if(request.op==="transfers.summary"){
      const result={total:0,active:0,paused:0,completed:0,failed:0};
      for(const item of manager.items.values()){
        if(!visible(item,manager))continue;
        result.total++;
        if(ACTIVE.has(item.status))result.active++;
        else if(["paused","completed","failed"].includes(item.status))result[item.status]++;
      }
      return result;
    }
    const item=manager.items.get(request.args.id);
    if(!visible(item,manager)||!STATES.has(item.status))throw new SupervisorError("NOT_FOUND");
    const progress={id:request.args.id,status:item.status,downloadedSize:number(item.downloadedSize),totalSize:number(item.totalSize),speed:number(item.speed)};
    if(request.op==="transfers.display"){
      const row={...progress,filename:item.filename,createdAt:item.createdAt,kind:item.kind,category:item.category};
      if(!validResult(request.op,row))throw new SupervisorError("NOT_FOUND");
      return row;
    }
    return progress;
  };
  read.close=()=>sync?.close();
  return read;
}
module.exports={createReadModel};
