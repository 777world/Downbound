"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes,randomUUID}=require("node:crypto"),path=require("node:path"),fs=require("node:fs/promises");
const {temporary,fixtureServer,waitFor,checksum}=require("./helpers");
const {createServices}=require("../src/main/services"),{createControl}=require("../src/main/supervisor/control"),{createReadModel}=require("../src/main/supervisor/read-model"),{parseRequest,parseReply,validResult}=require("../src/main/supervisor/protocol");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET||process.env.QA_TRAY_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(v){const b=Buffer.isBuffer(v)?v:Buffer.from(JSON.stringify(v));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(4+n);cb(m);}});}
function done(child){const p=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",resolve)});p.catch(()=>{});return p;}
test("authenticated native clients pause, reconnect, resume and cancel real isolated downloads",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:55000},async t=>{
 const root=await temporary(t,"downbound-control-"),fixture=await fixtureServer(t,{size:32*1024*1024,delay:65});
 const services=await createServices({userDataPath:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0,publishDownloadSnapshots:false});
 const manager=services.manager,control=createControl(manager),read=createReadModel(manager);
 const name="downbound-test-"+randomBytes(16).toString("hex"),key=randomBytes(32);
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true});
 const stopped=done(helper);helper.stdin.on("error",()=>{});helper.stderr.resume();let ready,quit=false,requestId=0;
 parse(helper.stdout,msg=>{
  if(msg.ready){ready=msg;return;}if(msg.event==="quit-request"){quit=true;return;}
  let reply;
  try{const req=parseRequest(msg);const result=req.op.startsWith("control.")?control.handle(req):read(req);if(!validResult(req.op,result))throw Error("Invalid reply");reply={v:1,id:req.id,ok:true,result};}
  catch(e){reply={v:1,id:msg.id,ok:false,code:["INVALID_REQUEST","BUSY","NOT_FOUND"].includes(e.code)?e.code:"UNAVAILABLE"};}
  helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(reply))])));
 });
 helper.stdin.write(frame(key));
 const clients=new Set();
 async function call(op,args={},secret=key){
  const request={v:1,id:++requestId,op,args};
  const c=spawn(dotnet,[dll,"client",name,String(ready.pid),"request"],{stdio:["pipe","pipe","pipe"],windowsHide:true});clients.add(c.pid);
  const finished=done(c);let response;parse(c.stdout,m=>response=m);c.stderr.resume();c.stdin.on("error",()=>{});
  const input=Buffer.concat([frame(secret),frame(request)]);c.stdin.end(input,()=>input.fill(0));
  const timer=setTimeout(()=>c.kill(),8000);
  try{const code=await finished;if(code!==0)throw Error("Pipe rejected");return parseReply(response,request);}finally{clearTimeout(timer);}
 }
 try{
  await waitFor(()=>ready||helper.exitCode!==null,5000,"native control ready");assert.equal(ready.pid,helper.pid);
  const id=await manager.addDownload({url:fixture.url+"/file.bin",startImmediately:true});
  const cancelId=await manager.addDownload({url:fixture.url+"/cancel.bin",filename:"cancel-fixture.bin",startImmediately:false});
  const {epoch}=await call("control.info");
  await waitFor(()=>manager.requireItem(id).status==="downloading"&&manager.requireItem(id).downloadedSize>0,10000,"partial transfer");
  const pause={epoch,commandId:randomUUID(),id,action:"pause",expected:"downloading"};
  await assert.rejects(call("control.submit",pause,randomBytes(32)),/Pipe rejected/);
  assert.equal(manager.requireItem(id).status,"downloading");
  const ack=await call("control.submit",pause);assert.equal(ack.state,"pending");
  // The next client is a distinct process: treat the original acknowledgement as lost.
  const readReceipt=async args=>{let result;await waitFor(async()=>{result=await call("control.status",{epoch,commandId:args.commandId});return result.state!=="pending";},10000,"control receipt");assert.equal(result.state,"applied");return result;};
  await readReceipt(pause);
  const paused=await call("transfers.get",{id});assert.equal(paused.status,"paused");assert.ok(paused.downloadedSize>0&&paused.downloadedSize<fixture.state.data.length);
  assert.equal((await call("control.submit",pause)).state,"applied");
  await assert.rejects(call("control.submit",{...pause,action:"cancel"}),{code:"INVALID_REQUEST"});
  const resume={epoch,commandId:randomUUID(),id,action:"resume",expected:"paused"};
  assert.equal((await call("control.submit",resume)).state,"pending");await readReceipt(resume);
  // A delayed replay of pause must not stop the resumed job.
  assert.equal((await call("control.submit",pause)).state,"applied");
  const cancel={epoch,commandId:randomUUID(),id:cancelId,action:"cancel",expected:"paused"};
  assert.equal((await call("control.submit",cancel)).state,"pending");await readReceipt(cancel);
  assert.equal((await call("transfers.get",{id:cancelId})).status,"cancelled");
  await waitFor(()=>["completed","failed"].includes(manager.requireItem(id).status),23000,"resumed transfer completion");
  const item=manager.requireItem(id);assert.equal(item.status,"completed");
  const output=await fs.readFile(item.filePath);assert.equal(checksum(output),checksum(fixture.state.data));
  assert.ok(fixture.state.requests.some(x=>x.range&&/^bytes=[1-9]\d*-/.test(x.range)),"Expected nonzero range request");
  await assert.rejects(call("control.submit",{...cancel,commandId:randomUUID(),id,expected:"completed"}),{code:"INVALID_REQUEST"});
  const activeId=await manager.addDownload({url:fixture.url+"/active-cancel.bin",filename:"active-cancel.bin",startImmediately:true});
  await waitFor(()=>manager.requireItem(activeId).status==="downloading"&&manager.requireItem(activeId).downloadedSize>0,10000,"active cancellation target");
  const activeCancel={epoch,commandId:randomUUID(),id:activeId,action:"cancel",expected:"downloading"};
  assert.equal((await call("control.submit",activeCancel)).state,"pending");await readReceipt(activeCancel);
  assert.equal((await call("transfers.get",{id:activeId})).status,"cancelled");
  await assert.rejects(fs.access(path.join(root,"out","active-cancel.bin")),{code:"ENOENT"});
  await control.close();require("./fixtures/native-tray-command.cjs").requestQuit(helper);await waitFor(()=>quit,5000,"native quit request");assert.equal(helper.exitCode,null);helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await stopped,0);assert.equal(quit,true);
  t.diagnostic(JSON.stringify({bytes:output.length,sha256:checksum(output),pausedBytes:paused.downloadedSize,cancelled:true,activeCancel:true,replaySafe:true,authenticated:true,clientProcesses:clients.size}));
 }finally{await control.close();if(helper.exitCode===null)helper.kill();await stopped.catch(()=>{});key.fill(0);await services.close();}
});
