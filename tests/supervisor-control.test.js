"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createControl,eligible}=require("../src/main/supervisor/control");
const {parseRequest,parseReply,SupervisorError}=require("../src/main/supervisor/protocol");
const {createReadModel}=require("../src/main/supervisor/read-model");
function item(extra={}){return{id:randomUUID(),kind:"file",url:"https://example.test/file",status:"downloading",...extra};}
function client(control){let id=0;return(op,args={})=>{const req=parseRequest({v:1,id:++id,op,args});return parseReply({v:1,id:req.id,ok:true,result:control.handle(req)},req);};}
test("opt-in controls return pending receipts, deduplicate replay, serialize a transfer and drain on close",async()=>{
 const row=item();let calls=0,release;
 const manager={items:new Map([[row.id,row]]),pause:async()=>{calls++;await new Promise(r=>release=r);row.status="paused";return true;},resume:()=>{row.status="queued";return true;}};
 const control=createControl(manager),call=client(control),{epoch}=call("control.info"),args={epoch,commandId:randomUUID(),id:row.id,action:"pause",expected:"downloading"};
 assert.equal(call("control.submit",args).state,"pending");
 assert.equal(call("control.submit",args).state,"pending");
 assert.throws(()=>call("control.submit",{...args,commandId:randomUUID()}),{code:"BUSY"});
 assert.throws(()=>call("control.submit",{...args,action:"cancel"}),{code:"INVALID_REQUEST"});
 await Promise.resolve();assert.equal(calls,1);
 let closed=false;const done=control.close().then(()=>closed=true);await Promise.resolve();assert.equal(closed,false);
 release();await done;assert.equal(call("control.status",{epoch,commandId:args.commandId}).state,"applied");
 assert.equal(call("control.submit",args).state,"applied");assert.equal(calls,1);
 assert.throws(()=>call("control.submit",{...args,commandId:randomUUID(),action:"resume",expected:"paused"}),{code:"BUSY"});
 const restarted=client(createControl(manager));assert.throws(()=>restarted("control.submit",args),{code:"NOT_FOUND"});
});
test("control admission denies private, authenticated, unsupported and stale-state transfers",async()=>{
 const rows=[item(),item({privateSession:true}),item({sessionRequired:true}),item({kind:"torrent"}),item({url:"ftp://example.test/file"}),item({headers:{Authorization:"secret"}}),item({browserSource:"chrome"}),item({networkPolicy:"debrid-private"}),item({playbackRequired:true}),item({url:"https://a:b@example.test/file"})];
 let calls=0;const manager={items:new Map(rows.map(r=>[r.id,r])),pause:()=>{calls++;return true;}};
 const c=createControl(manager),call=client(c),{epoch}=call("control.info");
 const args={epoch,commandId:randomUUID(),id:rows[0].id,action:"pause",expected:"paused"};
 assert.throws(()=>call("control.submit",args),{code:"INVALID_REQUEST"});
 for(const row of rows.slice(1)){assert.equal(eligible(row),false);assert.throws(()=>call("control.submit",{...args,id:row.id,expected:"downloading"}),{code:"NOT_FOUND"});}
 for(const bad of [{...args,extra:"x"},{...args,action:"remove"},{...args,id:"../x"}])assert.throws(()=>call("control.submit",bad),{code:"INVALID_REQUEST"});
 assert.throws(()=>createReadModel(manager)(parseRequest({v:1,id:1,op:"control.submit",args:{...args,expected:"downloading"}})),{code:"NOT_FOUND"});
 assert.equal(calls,0);await c.close();
});
test("failed or ambiguous actions are not reported applied; stale queued work is rejected",async()=>{
 const a=item(),b=item(),c=item(),manager={items:new Map([a,b,c].map(x=>[x.id,x])),pause:async id=>{if(id===a.id)throw Error("internal detail");return false;}};
 const control=createControl(manager),call=client(control),{epoch}=call("control.info");
 const args=[a,b,c].map(x=>({epoch,commandId:randomUUID(),id:x.id,action:"pause",expected:"downloading"}));
 args.forEach(x=>call("control.submit",x));c.status="completed";
 await control.close();assert.deepEqual(args.map(x=>call("control.status",{epoch,commandId:x.commandId}).state),["uncertain","rejected","rejected"]);
});


test("global pending operations are bounded and completed receipts are never silently evicted",async()=>{
 const {MAX_PENDING}=require("../src/main/supervisor/protocol"),{MAX_COMMANDS}=require("../src/main/supervisor/control");
 const rows=Array.from({length:MAX_PENDING+1},()=>item());let releases=[];
 const manager={items:new Map(rows.map(r=>[r.id,r])),pause:async id=>{await new Promise(r=>releases.push(r));manager.items.get(id).status="paused";return true;}};
 const control=createControl(manager),call=client(control),{epoch}=call("control.info");
 const args=rows.map(r=>({epoch,commandId:randomUUID(),id:r.id,action:"pause",expected:"downloading"}));
 args.slice(0,MAX_PENDING).forEach(x=>call("control.submit",x));
 assert.throws(()=>call("control.submit",args[MAX_PENDING]),{code:"BUSY"});
 await Promise.resolve();assert.equal(releases.length,MAX_PENDING);releases.forEach(r=>r());await control.close();
 const row=item(),m={items:new Map([[row.id,row]]),pause:()=>false};
 const ledger=createControl(m),send=client(ledger),generation=send("control.info").epoch;
 let first;
 for(let i=0;i<MAX_COMMANDS;i++){const args={epoch:generation,commandId:randomUUID(),id:row.id,action:"pause",expected:"downloading"};first??=args;send("control.submit",args);await new Promise(setImmediate);}
 assert.equal(send("control.status",{epoch:generation,commandId:first.commandId}).state,"rejected");
 assert.throws(()=>send("control.submit",{...first,commandId:randomUUID()}),{code:"BUSY"});await ledger.close();
});
