"use strict";
const {randomUUID,createHash}=require("node:crypto"),{SupervisorError}=require("./protocol"),w=require("./rss-wire"),{createLibrary}=require("./library");
function createRssControl(service){
 const epoch=randomUUID(),ledger=new Map();let active=null,closing=false;
 const fail=code=>{throw new SupervisorError(code);};
 const library=createLibrary({ErrorType:SupervisorError,readRows:()=>{
  const rows=service.getAll();if(!Array.isArray(rows)||rows.length>8||!rows.every(w.row))fail("UNAVAILABLE");return rows;
 }});
 const receipt=e=>({epoch,commandId:e.commandId,action:e.action,state:e.state,value:e.value});
 function handle({op,args}){
  if(!w.validRequest(op,args))fail("INVALID_REQUEST");
  if(op==="rss.info")return{epoch};
  if(["rss.open","rss.page","rss.close"].includes(op)){if(closing)fail("UNAVAILABLE");return library({id:1,op:op.replace("rss.","library."),args});}
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const prior=ledger.get(args.commandId);
  if(op==="rss.status"){if(!prior)fail("NOT_FOUND");return receipt(prior);}
  if(op==="rss.preview-release"){if(!prior||prior.action!=="preview"||prior.state!=="applied")fail("NOT_FOUND");prior.rows=null;return{epoch,commandId:args.commandId,released:true};}
  if(op==="rss.preview-page"){
   if(!prior||prior.action!=="preview"||prior.state!=="applied"||!prior.rows)fail("NOT_FOUND");
   const total=prior.rows.length;if(args.offset>total)fail("INVALID_REQUEST");const rows=[];
   for(let i=args.offset;i<total&&rows.length<12;i++){const candidate={epoch,commandId:args.commandId,total,offset:args.offset,next:i+1,rows:[...rows,prior.rows[i]]};if(Buffer.byteLength(JSON.stringify(candidate))>7600)break;rows.push(prior.rows[i]);}
   return{epoch,commandId:args.commandId,total,offset:args.offset,next:args.offset+rows.length,rows};
  }
  const fingerprint=createHash("sha256").update(JSON.stringify(args)).digest("hex");
  if(prior){if(prior.fingerprint!==fingerprint)fail("INVALID_REQUEST");return receipt(prior);}
  if(closing||active||ledger.size>=256)fail("BUSY");
  if(args.action!=="add"&&!service.getAll().some(r=>r.id===args.id))fail("NOT_FOUND");
  // Preview memory is bounded separately; no silent eviction of a mutation receipt.
  if(args.action==="preview"&&[...ledger.values()].filter(e=>e.action==="preview"&&e.rows!==null).length>=16)fail("BUSY");
  const e={commandId:args.commandId,fingerprint,action:args.action,state:"pending",value:null,rows:null};ledger.set(e.commandId,e);
  active=Promise.resolve().then(async()=>{
   try{
    if(e.action==="add")e.value=(await service.add(args.config)).id;
    else if(e.action==="enable")e.value=(await service.setEnabled(args.id,args.enabled)).id;
    else if(e.action==="remove")e.value=(await service.remove(args.id)).removed===true;
    else if(e.action==="poll")e.value=await service.poll(args.id);
    else{
     const rows=await service.preview(args.id);if(!Array.isArray(rows)||rows.length>100)throw Error("Invalid preview");
     e.rows=rows.map(r=>({title:w.safeText(r.title,300)?r.title:"Feed entry",matched:r.matched,key:r.key}));
     if(!e.rows.every(w.preview)||new Set(e.rows.map(r=>r.key)).size!==e.rows.length)throw Error("Invalid preview");
     e.value=e.rows.length;
    }
    e.state="applied";if(!w.validResult("rss.submit",receipt(e)))throw Error("Unconfirmed RSS result");
   }catch{e.value=null;e.rows=null;e.state="uncertain";}finally{active=null;}
  });
  return receipt(e);
 }
 return{handle,async close(){closing=true;await active;ledger.clear();}};
}
module.exports={createRssControl};