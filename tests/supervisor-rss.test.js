"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {temporary}=require("./helpers"),{TorrentFeedService}=require("../src/main/engine/TorrentFeedService"),{createRssControl}=require("../src/main/supervisor/rss-control"),{createDesktopRss}=require("../src/main/supervisor/desktop-rss"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{createReadModel}=require("../src/main/supervisor/read-model");
const config={url:"https://feeds.example.org/linux.xml",rule:{include:["linux"],exclude:["beta"],maxPerPoll:1},intervalMinutes:15};
const h=n=>String(n).padStart(40,"0");
test("RSS supervisor uses bounded previews, strict receipts, and no read-model mutation authority",async t=>{
 const root=await temporary(t),items=new Map();let checks=0;
 const service=new TorrentFeedService({storagePath:root,manager:{getAll:()=>[],addTorrent:async()=>{throw Error("Not enabled");}},fetchEntries:async()=>{checks++;return Array.from({length:100},(_,i)=>({key:h(i),magnet:"magnet:?xt=urn:btih:"+h(i),title:i===1?"https://private.example/?token=secret":"Linux "+i+" "+ "界".repeat(280)}));}});
 const owner=createRssControl(service);let seq=0,lost=false,pages=0;
 const request=async(op,args={})=>{const req=parseRequest({v:1,id:++seq,op,args}),reply={v:1,id:req.id,ok:true,result:owner.handle(req)};assert.ok(Buffer.byteLength(JSON.stringify(reply))<=8192);if(op==="rss.preview-page")pages++;return parseReply(reply,req);};
 try{
 const {epoch}=await request("rss.info"),desktop=createDesktopRss({epoch,request:async(op,args)=>{const r=await request(op,args);if(op==="rss.submit"&&args.action==="add"&&!lost){lost=true;throw Error("lost acknowledgment");}return r;}});
 await assert.rejects(desktop.add({...config,url:config.url+"?token=secret"}),/Invalid/);
 const id=await desktop.add(config);assert.ok(id&&lost);assert.equal(checks,0);assert.equal((await desktop.list()).length,1);
 const rows=await desktop.preview(id);assert.equal(rows.length,100);assert.ok(pages>1);assert.equal(rows[1].title,"Feed entry");assert.doesNotMatch(JSON.stringify(rows),/secret|magnet:/);
 const args={epoch,commandId:randomUUID(),action:"remove",id};
 await request("rss.submit",args);await owner.close(); // drain and then verify persisted removal
 assert.equal(service.getAll().length,0);
 assert.throws(()=>createReadModel({items})({op:"rss.info",args:{}}),{code:"NOT_FOUND"});
 await desktop.close();
 }finally{await owner.close();await service.close();}
});
test("corrupt saved RSS configuration fails closed and cannot overwrite saved subscriptions",async t=>{
 const root=await temporary(t),file=path.join(root,"subscriptions.json"),raw=JSON.stringify({version:1,subscriptions:[{...config,id:randomUUID(),enabled:true},{...config,id:randomUUID(),enabled:true}]});
 await fs.writeFile(file,raw);let fetched=0;
 const service=new TorrentFeedService({storagePath:root,manager:{getAll:()=>[]},fetchEntries:async()=>{fetched++;return[];}});
 try{await assert.rejects(service.initialize(),/Duplicate/);assert.equal(fetched,0);assert.equal(service.entries.size,0);assert.throws(()=>service.getAll(),/needs review/);await assert.rejects(service.add(config),/needs review/);assert.equal(await fs.readFile(file,"utf8"),raw);}finally{await service.close();}
});
test("RSS command replay rejects changes and uncertain result does not leak exception text",async()=>{
 let attempts=0;const id=randomUUID(),owner=createRssControl({getAll:()=>[{id}],poll:async()=>{attempts++;throw Error("C:\\private\\secret");}});
 try{
 const {epoch}=owner.handle({op:"rss.info",args:{}}),args={epoch,commandId:randomUUID(),action:"poll",id};
 assert.equal(owner.handle({op:"rss.submit",args}).state,"pending");await new Promise(setImmediate);
 const r=owner.handle({op:"rss.submit",args});assert.equal(r.state,"uncertain");assert.equal(r.value,null);assert.equal(attempts,1);
 assert.throws(()=>owner.handle({op:"rss.submit",args:{...args,id:randomUUID()}}),{code:"INVALID_REQUEST"});
 assert.throws(()=>owner.handle({op:"rss.status",args:{epoch:randomUUID(),commandId:args.commandId}}),{code:"NOT_FOUND"});
 }finally{await owner.close();}
});

test("completed preview release drops preview data but keeps command replay receipt",async()=>{
 const id=randomUUID(),owner=createRssControl({getAll:()=>[{id}],preview:async()=>[{title:"Linux ISO",key:h(1),matched:true}]});
 try{
 const {epoch}=owner.handle({op:"rss.info",args:{}}),args={epoch,commandId:randomUUID(),action:"preview",id},status={epoch,commandId:args.commandId};
 owner.handle({op:"rss.submit",args});await new Promise(setImmediate);
 assert.equal(owner.handle({op:"rss.preview-page",args:{...status,offset:0}}).rows.length,1);
 assert.equal(owner.handle({op:"rss.preview-release",args:status}).released,true);
 assert.equal(owner.handle({op:"rss.submit",args}).value,1);
 assert.throws(()=>owner.handle({op:"rss.preview-page",args:{...status,offset:0}}),{code:"NOT_FOUND"});
 }finally{await owner.close();}
});
