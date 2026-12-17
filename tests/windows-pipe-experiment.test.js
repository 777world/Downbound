"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {createServices}=require("../src/main/services"),{parseRequest,validResult}=require("../src/main/supervisor/protocol"),{createReadModel}=require("../src/main/supervisor/read-model");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const dotnet=process.env.QA_PIPE_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(value){const b=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));const head=Buffer.alloc(4);head.writeUInt32LE(b.length);return Buffer.concat([head,b]);}
function reader(stream,onFrame){let pending=Buffer.alloc(0);stream.on("data",chunk=>{pending=Buffer.concat([pending,chunk]);while(pending.length>=4){const n=pending.readUInt32LE(0);assert.ok(n>0&&n<=8192);if(pending.length<n+4)break;const data=pending.subarray(4,n+4);pending=pending.subarray(n+4);onFrame(JSON.parse(data.toString("utf8")));}});}
function exited(proc){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{proc.kill();reject(Error("Probe exit deadline exceeded"));},15000);proc.once("error",error=>{clearTimeout(timer);reject(error)});proc.once("close",code=>{clearTimeout(timer);resolve(code)});});}
test("Windows current-user pipe reconnects independent clients to the same transfer owner",{skip:process.platform!=="win32"||!dotnet||!dll,timeout:65000},async t=>{
 const root=await temporary(t),fixture=await fixtureServer(t,{size:16*1024*1024,delay:35});
 const services=await createServices({userDataPath:path.join(root,"profile"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0});
 const key=randomBytes(32),name="downbound-test-"+randomBytes(16).toString("hex"),readModel=createReadModel(services.manager);
 const launch=args=>spawn(dotnet,[dll,...args],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const server=launch(["server",name,"6"]);let ready,forwarded=0,serverError="";
 const serverDone=exited(server);serverDone.catch(()=>{});server.stderr.on("data",c=>serverError=(serverError+c).slice(-4096));
 server.stdin.on("error",()=>{});server.stdin.write(frame(key));
 reader(server.stdout,message=>{if(message.ready===true){ready=message;return;}forwarded++;let reply;try{const request=parseRequest(message),result=readModel(request);assert.ok(validResult(request.op,result));reply={v:1,id:request.id,ok:true,result};}catch(error){reply={v:1,id:message.id,ok:false,code:error.code==="INVALID_REQUEST"?"INVALID_REQUEST":"UNAVAILABLE"};}server.stdin.write(frame(reply));});
 async function client({secret=key,pid=ready.pid,mode="request",request={v:1,id:1,op:"health",args:{}}}={}){
  const child=launch(["client",name,String(pid),mode]);let reply,stderr="";const done=exited(child);child.stderr.on("data",b=>stderr=(stderr+b).slice(-4096));child.stdin.on("error",()=>{});
  reader(child.stdout,message=>{reply=message});child.stdin.end(Buffer.concat([frame(secret),frame(request)]));return{code:await done,reply,stderr,pid:child.pid};
 }
 try{
  await waitFor(()=>ready,5000,"persistent pipe ready");assert.equal(ready.pid,server.pid);
  const id=await services.manager.addDownload({url:fixture.url+"/file.bin",startImmediately:true});
  await waitFor(()=>services.manager.requireItem(id).status==="downloading",10000,"active transfer");
  const request={v:1,id:1,op:"transfers.get",args:{id}};
  const first=await client({request});assert.equal(first.code,0,first.stderr);assert.equal(first.reply.result.status,"downloading");assert.equal(first.reply.result.id,id);
  // No client remains connected. The same service owner continues writing.
  await waitFor(()=>["completed","failed"].includes(services.manager.requireItem(id).status),25000,"completion with no connected desktop");
  assert.equal(services.manager.requireItem(id).status,"completed");
  const wrongKey=await client({secret:randomBytes(32)});assert.equal(wrongKey.code,3);assert.equal(wrongKey.reply,undefined);
  const wrongPid=await client({pid:ready.pid+1});assert.equal(wrongPid.code,3);assert.equal(wrongPid.reply,undefined);
  const large=await client({mode:"oversize"});assert.equal(large.code,3);assert.equal(large.reply,undefined);
  const second=await client({request});assert.equal(second.code,0,second.stderr);assert.notEqual(first.pid,second.pid);assert.equal(second.reply.result.status,"completed");assert.equal(second.reply.result.downloadedSize,fixture.state.data.length);
  const mutation=await client({request:{v:1,id:1,op:"download.cancel",args:{id}}});assert.equal(mutation.code,0);assert.equal(mutation.reply.code,"INVALID_REQUEST");
  assert.equal(forwarded,3,"unauthenticated or oversized requests must not reach the supervisor");
  assert.equal(await serverDone,0,serverError);
  const output=await fs.readFile(services.manager.requireItem(id).filePath);assert.equal(checksum(output),checksum(fixture.state.data));
  t.diagnostic(JSON.stringify({bytes:output.length,sha256:checksum(output),sameServer:ready.pid,distinctClients:true,wrongKeyRejected:true,wrongPidRejected:true,oversizedRejected:true,mutationRejected:true,forwarded}));
 }finally{key.fill(0);if(server.exitCode===null)server.kill();await serverDone.catch(()=>{});await services.close();}
});
