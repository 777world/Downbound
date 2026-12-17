"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{EventEmitter}=require("node:events"),{randomUUID}=require("node:crypto"),{fork}=require("node:child_process"),path=require("node:path"),fs=require("node:fs/promises");
const {createClient,serve}=require("../src/main/supervisor/channel");
const {createReadModel}=require("../src/main/supervisor/read-model");
const {parseRequest,MAX_PENDING}=require("../src/main/supervisor/protocol");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers");
function pair(){const a=new EventEmitter(),b=new EventEmitter();a.connected=b.connected=true;a.send=(m,cb)=>setImmediate(()=>{b.emit("message",structuredClone(m));cb?.();});b.send=(m,cb)=>setImmediate(()=>{a.emit("message",structuredClone(m));cb?.();});return [a,b];}
test("strict operation allowlist, schema, frame size and protocol version",()=>{
 const base={v:1,id:1,op:"health",args:{}};
 for(const value of [{...base,v:2},{...base,id:-1},{...base,op:"download:cancel"},{...base,args:{password:"x"}},{...base,extra:"x"},{...base,op:"transfers.get",args:{id:"x".repeat(9000)}}])assert.throws(()=>parseRequest(value),{code:"INVALID_REQUEST"});
 assert.deepEqual(parseRequest(base),base);
});
test("read-only projection excludes private sessions and never sends URLs or credentials",async()=>{
 const [a,b]=pair(),id=randomUUID(),privateId=randomUUID(),sessionId=randomUUID(),debridId=randomUUID();
 const manager={items:new Map([[id,{status:"downloading",downloadedSize:5,totalSize:10,speed:1,url:"https://example.test/?secret",sessionHeaders:{Cookie:"secret"}}],[privateId,{privateSession:true,status:"completed"}],[sessionId,{sessionRequired:true,status:"paused"}],[debridId,{networkPolicy:"debrid-private",status:"completed"}]])};
 const server=serve(b,createReadModel(manager)),client=createClient(a);
 try{assert.deepEqual(await client.request("health"),{ready:true});
 assert.deepEqual(await client.request("transfers.summary"),{total:1,active:1,paused:0,completed:0,failed:0});
 assert.deepEqual(await client.request("transfers.get",{id}),{id,status:"downloading",downloadedSize:5,totalSize:10,speed:1});
 for(const id of [privateId,sessionId,debridId,randomUUID()])await assert.rejects(client.request("transfers.get",{id}),{code:"NOT_FOUND"});
 await assert.rejects(client.request("download.cancel",{id}),{code:"INVALID_REQUEST"});
 }finally{client.close();server.close();}
 assert.equal(a.listenerCount("message"),0);assert.equal(b.listenerCount("message"),0);
});
test("bounded pending requests, deadline retirement, disconnect and malformed reply",async()=>{
 const [a,b]=pair();const c=createClient(a,{timeoutMs:50});
 const requests=Array.from({length:MAX_PENDING},()=>c.request("health").catch(e=>e.code));
 await assert.rejects(c.request("health"),{code:"BUSY"});
 const codes=await Promise.all(requests);assert.ok(codes.includes("TIMEOUT"));assert.ok(codes.every(x=>["TIMEOUT","DISCONNECTED"].includes(x)));
 await assert.rejects(c.request("health"),{code:"DISCONNECTED"});
 const [x,y]=pair();const d=createClient(x);
 y.on("message",m=>y.send({v:1,id:m.id,ok:true,result:{ready:true,secret:"bad"}}));
 await assert.rejects(d.request("health"),{code:"PROTOCOL_ERROR"});
 await assert.rejects(d.request("health"),{code:"DISCONNECTED"});
 const [u]=pair();const e=createClient(u);const request=e.request("health");u.emit("disconnect");await assert.rejects(request,{code:"DISCONNECTED"});
});
test("real inherited IPC observes an actual isolated download without mutation authority",{timeout:45000},async t=>{
 const root=await temporary(t),fixture=await fixtureServer(t,{size:4*1024*1024,delay:3});
 const child=fork(path.join(__dirname,"fixtures/supervisor-child.cjs"),[root,fixture.url+"/file.bin"],{silent:true,execArgv:[]});
 let stderr="";child.stderr.on("data",b=>{stderr=(stderr+b).slice(-4096)});child.stdout.resume();
 let client;
 try{
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("Child startup timed out")),12000);child.once("message",m=>{clearTimeout(timer);resolve(m)});child.once("error",e=>{clearTimeout(timer);reject(e)});child.once("exit",code=>{clearTimeout(timer);reject(Error("Child exited "+code))});});
  assert.equal(ready.ready,true);
  client=createClient(child);
  assert.deepEqual(await client.request("health"),{ready:true});
  await assert.rejects(client.request("download.pause",{id:ready.id}),{code:"INVALID_REQUEST"});
  let row;await waitFor(async()=>{row=await client.request("transfers.get",{id:ready.id});return ["completed","failed"].includes(row.status)},20000,"isolated transfer");
  assert.equal(row.status,"completed",stderr);assert.equal(row.downloadedSize,fixture.state.data.length);
  assert.equal((await client.request("transfers.summary")).completed,1);
  const output=await fs.readFile(path.join(root,"out","server-file.bin"));assert.equal(checksum(output),checksum(fixture.state.data));
  t.diagnostic(JSON.stringify({bytes:output.length,sha256:checksum(output),readOnly:true}));
 }finally{client?.close();if(child.exitCode===null){await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error("Child shutdown deadline exceeded"))},12000);child.once("exit",code=>{clearTimeout(timer);code===0?resolve():reject(Error("Child shutdown failed "+code))});if(child.connected)child.disconnect();});}}
});

test("server rejects replayed request IDs and retires a congested reply channel",()=>{
 const channel=new EventEmitter(),sent=[],callbacks=[];
 channel.send=(message,cb)=>{sent.push(message);callbacks.push(cb);};
 const server=serve(channel,()=>({ready:true}));
 channel.emit("message",{v:1,id:1,op:"health",args:{}});
 assert.equal(sent.length,1);
 channel.emit("message",{v:1,id:1,op:"health",args:{}});
 assert.equal(channel.listenerCount("message"),0);
 channel.emit("message",{v:1,id:2,op:"health",args:{}});
 assert.equal(sent.length,1);server.close();
 const other=new EventEmitter(),out=[];
 other.send=(message,cb)=>out.push({message,cb});
 const busy=serve(other,()=>({ready:true}));
 for(let i=1;i<=MAX_PENDING+1;i++)other.emit("message",{v:1,id:i,op:"health",args:{}});
 assert.equal(out.length,MAX_PENDING);assert.equal(other.listenerCount("message"),0);
 for(const x of out)x.cb();busy.close();
});
test("client rejects a response for a different transfer ID",async()=>{
 const [a,b]=pair(),client=createClient(a),id=randomUUID();
 b.on("message",m=>b.send({v:1,id:m.id,ok:true,result:{id:randomUUID(),status:"completed",downloadedSize:1,totalSize:1,speed:0}}));
 await assert.rejects(client.request("transfers.get",{id}),{code:"PROTOCOL_ERROR"});
 await assert.rejects(client.request("health"),{code:"DISCONNECTED"});
});


test("display requests expose only a validated file row, never private metadata or mismatched IDs",async()=>{
 const {parseReply,validResult}=require("../src/main/supervisor/protocol");
 const id=randomUUID(),other=randomUUID(),priv=randomUUID();
 const record={id,status:"downloading",downloadedSize:123,totalSize:1024,speed:10,filename:"fixture.bin",createdAt:"2026-12-12T12:00:00.000Z",kind:"file",category:"Other",url:"https://example.test/?secret",filePath:"C:\\private\\fixture.bin",headers:{Authorization:"secret"},sessionHeaders:{Cookie:"secret"}};
 const model=createReadModel({items:new Map([[id,record],[priv,{...record,id:priv,sessionRequired:true}]])});
 const request=parseRequest({v:1,id:1,op:"transfers.display",args:{id}});
 const expected={id,status:"downloading",downloadedSize:123,totalSize:1024,speed:10,filename:"fixture.bin",createdAt:record.createdAt,kind:"file",category:"Other"};
 assert.deepEqual(model(request),expected);assert.equal(validResult(request.op,expected),true);
 const reply={v:1,id:1,ok:true,result:expected};assert.deepEqual(parseReply(reply,request),expected);
 for(const result of [{...expected,id:other},{...expected,url:"https://secret.test"},{...expected,filename:"../private.bin"},{...expected,filename:"bad\nfile"},{...expected,kind:"torrent"},{...expected,createdAt:"invalid"}])assert.throws(()=>parseReply({...reply,result},request),{code:"PROTOCOL_ERROR"});
 assert.throws(()=>model({...request,args:{id:priv}}),{code:"NOT_FOUND"});
 for(const filename of ["..\\secret.bin","x".repeat(256),""]) {record.filename=filename;assert.throws(()=>model(request),{code:"NOT_FOUND"});}
});

