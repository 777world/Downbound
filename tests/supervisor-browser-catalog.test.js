"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto"),fs=require("node:fs/promises"),path=require("node:path"),http=require("node:http"),WebSocket=require("ws");
const {browsers,CHROMIUM_ID,FIREFOX_ID}=require("../src/main/browser-integration/catalog"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{parseRequest,parseReply}=require("../src/main/supervisor/protocol"),{temporary,waitFor,checksum}=require("./helpers");
function message(socket,payload){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.off("message",receive);reject(Error("Bridge response timed out"));},5000);function receive(raw){const m=JSON.parse(raw);if(m.type==="theme"||m.type==="pong")return;clearTimeout(timer);socket.off("message",receive);resolve(m);}socket.on("message",receive);socket.send(JSON.stringify(payload));});}
async function connect(port){const socket=new WebSocket("ws://127.0.0.1:"+port);await new Promise((r,j)=>{socket.once("open",r);socket.once("error",j);});return socket;}
test("all nine catalog identities authenticate independently, admit real files, and share a source-free library",async t=>{
 const root=await temporary(t,"db-catalog-"),data=Buffer.alloc(128*1024,7);const server=http.createServer((req,res)=>{res.writeHead(200,{"content-type":"application/octet-stream","content-length":data.length});res.end(req.method==="HEAD"?undefined:data);});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 let owner,desktop;const sockets=[];
 try{
  owner=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false});
  const s=owner.services,port=s.wsServer.status().port,base="http://127.0.0.1:"+server.address().port;
  let seq=0;desktop=await createDesktopRuntime({heartbeatMs:0,request:async(op,args={})=>owner.runtime.handle(parseRequest({v:1,id:++seq,op,args}))});
  const start=performance.now(),jobIds=[];
  for(const b of browsers){
   const socket=await connect(port);sockets.push(socket);
   assert.equal((await message(socket,{type:"authenticate",token:s.identity.clientTokens[b.id]})).success,true,b.id);
   const other=browsers.find(x=>x.id!==b.id&&x.family===b.family)||browsers[0];
   const bad=await message(socket,{type:"hello",browserId:other.id,extensionId:other.family==="firefox"?FIREFOX_ID:CHROMIUM_ID,protocol:2});assert.equal(bad.success,false);
   const hello=await message(socket,{type:"hello",browserId:b.id,extensionId:b.family==="firefox"?FIREFOX_ID:CHROMIUM_ID,protocol:2,version:"1.0.10"});assert.equal(hello.connected,true,b.id);
   const result=await message(socket,{type:"download",requestId:randomUUID(),url:base+"/"+b.id+".bin",filename:b.id+".bin",kind:"file"});assert.equal(result.success,true,b.id);assert.equal(result.action,"queued");jobIds.push(result.id);
  }
  await waitFor(()=>jobIds.every(id=>s.manager.items.get(id)?.status==="completed"),20000,"nine completed jobs");
  assert.equal(s.manager.items.size,9);const delta=await desktop.refresh();assert.equal(delta.changes,9);assert.equal(desktop.library.snapshot().length,9);
  for(const id of jobIds){const item=s.manager.items.get(id);assert.equal(checksum(await fs.readFile(item.filePath)),checksum(data));assert.equal(desktop.library.get(id).status,"completed");}
  const status=await desktop.browser.status();assert.equal(status.clients,9);assert.deepEqual(status.sessions.map(s=>s.browserId),browsers.map(b=>b.id));
  for(const token of Object.values(s.identity.clientTokens))assert.ok(!JSON.stringify(status).includes(token));
  assert.doesNotMatch(JSON.stringify(desktop.library.snapshot()),/browserTransferId|browserSource|http:|filePath|headers/);
  t.diagnostic(JSON.stringify({catalog:browsers.map(b=>b.id),completed:jobIds.length,bytes:jobIds.length*data.length,elapsedMs:performance.now()-start,hashMatch:true}));
 }finally{for(const socket of sockets)socket.terminate();await desktop?.close();await owner?.close();await new Promise(r=>server.close(r));}
});
test("browser policy excludes sensitive or retained jobs and invalidates rows when cookie state changes",async()=>{
 const {eligibleBrowser}=require("../src/main/supervisor/browser-transfer-policy"),{createReadModel}=require("../src/main/supervisor/read-model"),{createDesktopIncrementalLibrary}=require("../src/main/supervisor/incremental-library"),{eligible}=require("../src/main/supervisor/transfer-actions");
 const item={id:randomUUID(),kind:"file",url:"https://example.test/file.bin",filename:"file.bin",createdAt:new Date().toISOString(),status:"paused",browserSource:"comet",browserTransferId:"secret-id",browserPage:"https://example.test/private-page"};
 const manager={items:new Map([[item.id,item]]),cookieJars:new Map(),rememberedSessions:new Set()};
 for(const b of browsers)assert.equal(eligibleBrowser({...item,browserSource:b.id},manager),true);
 for(const flags of [{privateSession:true},{sessionRequired:true},{sessionHeaders:{}},{headers:{"X-Api-Key":"secret"}},{retainsBrowserCopy:true},{pendingBrowserReconciliation:true},{browserPayloadPath:"private"},{browserSource:"unknown"},{url:"https://example.test/file?token=secret"},{returnedToBrowser:true}])assert.equal(eligible({...item,...flags},manager),false);
 const read=createReadModel(manager,{enableUnified:true,enableIncremental:true});let seq=0;
 const request=async(op,args)=>{const req=parseRequest({v:1,id:++seq,op,args});return parseReply({v:1,id:req.id,ok:true,result:read(req)},req);};
 const client=createDesktopIncrementalLibrary({request});try{
  await client.refresh();assert.equal(client.snapshot().length,1);assert.equal(eligible(item,manager),true);
  manager.cookieJars.set(item.id,{secret:"private"});assert.equal((await client.refresh()).changes,1);assert.equal(client.snapshot().length,0);assert.equal(eligible(item,manager),false);assert.throws(()=>read({op:"transfers.get",args:{id:item.id}}),{code:"NOT_FOUND"});
 }finally{await client.close();read.close();}
});
test("browser detector never claims Helium's registered chrome.exe as Google Chrome",async()=>{
 const {BrowserDetector}=require("../src/main/browser-integration/BrowserDetector"),candidate="C:\\Users\\Fixture\\AppData\\Local\\imput\\Helium\\Application\\chrome.exe";
 const detector=new BrowserDetector({platform:"win32",env:{LOCALAPPDATA:"C:\\Users\\Fixture\\AppData\\Local",PROGRAMFILES:"C:\\Program Files","PROGRAMFILES(X86)":"C:\\Program Files (x86)"},exists:async p=>p===candidate,appPathLookup:async()=>({stdout:"REG_SZ    "+candidate})});
 const found=await detector.detect(true);assert.equal(found.find(b=>b.id==="helium").installed,true);assert.equal(found.find(b=>b.id==="chrome").installed,false);
});

test("browser status aggregates only catalog identities, rejects extra fields and strips internal connection details",()=>{
 const {projectStatus,validResult}=require("../src/main/supervisor/browser-status");
 const value=projectStatus({status:()=>({running:true,enabled:true,port:12345,error:"C:\\private\\secret",sessions:[{browserId:"helium",credential:"token",sessionId:"secret"},{browserId:"helium",version:"secret"},{browserId:"comet"},{browserId:"unknown",secret:"secret"}]})});
 assert.deepEqual(value,{running:true,enabled:true,protocol:2,clients:3,sessions:[{browserId:"helium",count:2},{browserId:"comet",count:1}],error:"Browser bridge unavailable."});assert.equal(validResult(value),true);
 for(const bad of [{...value,port:12345},{...value,clients:2},{...value,sessions:[{browserId:"helium",count:3,token:"secret"}]}])assert.equal(validResult(bad),false);
});
