"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,parseReply,SupervisorError}=require("../src/main/supervisor/protocol"),{createLibrary,readLibrary,MAX_ROWS}=require("../src/main/supervisor/library");
function item(i){return {id:randomUUID(),status:"completed",downloadedSize:i,totalSize:i,speed:0,filename:"file-"+i+".bin",createdAt:new Date(1700000000000+Math.floor(i/3)*1000).toISOString(),kind:"file",category:"Other",url:"https://example.test/?secret",headers:{Cookie:"secret"}};}
function transport(model,inspect=()=>{}){let id=0;return async(op,args)=>{const request=parseRequest({v:1,id:++id,op,args});const result=model(request),reply={v:1,id:request.id,ok:true,result};inspect(reply);return parseReply(reply,request);};}
test("20,000-row library yields exact stable ordering, bounded pages and no private metadata",async()=>{
 const items=Array.from({length:20000},(_,i)=>item(i));items[11].privateSession=true;items[12].sessionRequired=true;items[13].networkPolicy="debrid-private";items[14].kind="torrent";items[15].filename="../secret";
 items[16].filename="界".repeat(255);
 const manager={items:new Map(items.map(x=>[x.id,x]))},model=createReadModel(manager);
 let pages=0,maxBytes=0;
 const request=transport(model,reply=>{if(reply.result.rows){pages++;const bytes=Buffer.byteLength(JSON.stringify(reply));maxBytes=Math.max(bytes,maxBytes);assert.ok(bytes<=7900);assert.ok(!JSON.stringify(reply).includes("secret"));}});
 const rows=await readLibrary(request);
 const excluded=new Set([11,12,13,14,15]);
 const expected=items.filter((_,i)=>!excluded.has(i)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(x=>x.id);
 assert.deepEqual(rows.map(x=>x.id),expected);assert.ok(pages>1);
 const reopened=await request("library.open",{});await request("library.close",{token:reopened.token});
 test.diagnostic?.("unused");console.log(JSON.stringify({rows:rows.length,pages,maxBytes}));
});
test("snapshot is consistent across mutations, tokens expire, and close releases the lease",async()=>{
 const a=item(1),b=item(2),manager={items:new Map([[a.id,a],[b.id,b]])},request=transport(createReadModel(manager));
 const open=await request("library.open",{});await assert.rejects(request("library.open",{}),{code:"BUSY"});
 a.status="failed";manager.items.delete(b.id);const c=item(3);manager.items.set(c.id,c);
 const old=await request("library.page",{token:open.token,offset:0});assert.deepEqual(old.rows.map(r=>[r.id,r.status]),[[a.id,"completed"],[b.id,"completed"]]);
 await assert.rejects(request("library.page",{token:randomUUID(),offset:0}),{code:"NOT_FOUND"});
 await assert.rejects(request("library.page",{token:open.token,offset:3}),{code:"INVALID_REQUEST"});
 await request("library.close",{token:open.token});await assert.rejects(request("library.page",{token:open.token,offset:0}),{code:"NOT_FOUND"});
 const fresh=await readLibrary(request);assert.equal(fresh.find(x=>x.id===a.id).status,"failed");assert.ok(fresh.some(x=>x.id===c.id));assert.ok(!fresh.some(x=>x.id===b.id));
 let time=0;const model=createLibrary({readRows:()=>[],ErrorType:SupervisorError,now:()=>time,ttl:1000}),r=transport(model);
 const expired=await r("library.open",{});time=1001;await assert.rejects(r("library.page",{token:expired.token,offset:0}),{code:"NOT_FOUND"});
});
test("client rejects inconsistent and duplicate pages without publishing partial rows",async()=>{
 const token=randomUUID(),row=item(1);let closed=0;
 const request=async(op,args)=>{if(op==="library.open")return{token,total:2};if(op==="library.close"){closed++;return{closed:true};}return{token,total:2,offset:args.offset,next:args.offset+1,rows:[row]};};
 await assert.rejects(readLibrary(request),/Duplicate library row/);assert.equal(closed,1);
 const m=createLibrary({readRows:()=>Array(MAX_ROWS+1),ErrorType:SupervisorError});assert.throws(()=>m({op:"library.open",args:{}}),{code:"UNAVAILABLE"});
 for(const offset of [-1,1.5,MAX_ROWS+1])assert.throws(()=>parseRequest({v:1,id:1,op:"library.page",args:{token,offset}}),{code:"INVALID_REQUEST"});
});


test("library cleanup preserves the original failure and never publishes on failed close",async()=>{
 const token=randomUUID(),primary=new SupervisorError("TIMEOUT"),cleanup=new SupervisorError("DISCONNECTED");
 let attempts=0;
 await assert.rejects(readLibrary(async(op)=>{
  if(op==="library.open")return{token,total:1};
  if(op==="library.page")throw primary;
  attempts++;throw cleanup;
 }),error=>error===primary);
 assert.equal(attempts,1);
 await assert.rejects(readLibrary(async(op)=>{
  if(op==="library.open")return{token,total:0};
  throw cleanup;
 }),error=>error===cleanup);
});
