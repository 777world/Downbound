"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),http=require("node:http");
const {chromium}=require("@playwright/test"),{temporary,waitFor,checksum}=require("./helpers");
const {startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{extensionConfig}=require("../src/main/browser-integration/ExtensionInstaller");
const {browsers}=require("../src/main/browser-integration/catalog"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{parseRequest}=require("../src/main/supervisor/protocol");
const browser=browsers.find(b=>b.id==="chromium");
if(!browser)throw new Error("Chromium browser catalog entry is missing.");
const executable=chromium.executablePath();
// Pin this smoke test to Playwright's installed Chromium. Hosted Windows
// runners may include unrelated Chrome builds with different extension
// policies. Browser identity behavior is covered by the catalog protocol tests.
test("real Chromium isolated explicit download and unified library",{skip:process.platform!=="win32",timeout:180000},async t=>{
 const root=await temporary(t,"db-brave-handoff-"),out=path.join(root,"out"),ext=path.join(root,"extension"),profile=path.join(root,"browser");
 await fs.mkdir(out);await fs.cp(path.resolve("dist-extension/chromium"),ext,{recursive:true});await fs.copyFile(path.resolve("src/extension/content.js"),path.join(ext,"content.js"));
 const data=Buffer.alloc(2*1024*1024);for(let i=0;i<data.length;i++)data[i]=i%251;
 let gets=0,controlGets=0;const requests=[];
 const server=http.createServer((req,res)=>{
  if(req.url==="/"){res.writeHead(200,{"content-type":"text/html"});res.end('<!doctype html><a id="capture" href="/capture.bin" download="capture.bin">Download file</a><a id="native" href="/native.bin" download="native.bin">Native file</a>');return;}
  if(req.url==="/capture.bin"||req.url==="/native.bin"){
   requests.push({url:req.url,method:req.method,range:req.headers.range||null,fetchMode:req.headers["sec-fetch-mode"]||null});if(req.method==="GET"){if(req.url==="/capture.bin")gets++;else controlGets++;}
   res.writeHead(200,{"content-type":"application/octet-stream","content-disposition":'attachment; filename="'+req.url.slice(1)+'"',"content-length":data.length});
   res.end(req.method==="HEAD"?undefined:data);return;
  }res.writeHead(404);res.end();
 });
 // Windows may return ports that Chromium intentionally blocks (e.g. IRC
 // 6697); bind the fixture in the IANA dynamic range without relaxing the
 // browser's restricted-port policy.
 for(let i=0;;i++){
  try{await new Promise((resolve,reject)=>{const error=e=>{server.off("listening",ready);reject(e);},ready=()=>{server.off("error",error);resolve();};server.once("error",error);server.once("listening",ready);server.listen(require("node:crypto").randomInt(49152,65536),"127.0.0.1");});break;}
  catch(e){if(i>=15||!["EADDRINUSE","EACCES"].includes(e.code))throw e;}
 }
 let owner,context,runtime;
 try{
  owner=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:out,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false});
  const s=owner.services,port=s.wsServer.status().port;
  let seq=0;runtime=await createDesktopRuntime({heartbeatMs:0,request:async(op,args={})=>owner.runtime.handle(parseRequest({v:1,id:++seq,op,args}))});
  assert.equal(runtime.library.snapshot().length,0);
  await fs.writeFile(path.join(ext,"config.js"),extensionConfig(browser.id,s.identity.clientTokens[browser.id],port));
  await fs.mkdir(path.join(profile,"Default"),{recursive:true});await fs.writeFile(path.join(profile,"Default","Preferences"),JSON.stringify({download:{prompt_for_download:true}}));
  context=await chromium.launchPersistentContext(profile,{executablePath:executable,headless:true,timeout:60000,acceptDownloads:true,ignoreDefaultArgs:["--disable-extensions"],args:["--disable-extensions-except="+ext,"--load-extension="+ext,"--no-first-run","--no-default-browser-check","--disable-background-networking"]});
  await waitFor(()=>s.wsServer.status().sessions.some(x=>x.browserId===browser.id&&x.protocol>=2),15000,"authenticated browser session");
  let worker=context.serviceWorkers().find(w=>w.url().endsWith("background.js"));assert.ok(worker,"extension service worker");
  await worker.evaluate(()=>chrome.storage.local.set({downboundExtensionEnabled:true,downboundAutomaticHandoff:true}));
  const page=await context.newPage(),url="http://127.0.0.1:"+server.address().port+"/";let downloadEvents=0;page.on("download",()=>downloadEvents++);
  // Some Helium first-run tabs interrupt an initial navigation. Retry only
  // before any handoff; transfer and duplicate-download assertions are unchanged.
  try{await page.goto(url);}catch(e){if(!String(e.message).includes("ERR_ABORTED")||gets!==0||s.manager.items.size!==0)throw e;await page.waitForTimeout(500);await page.goto(url);}
  await page.waitForTimeout(600);
  const started=performance.now();await page.locator("#capture").click();
  await waitFor(()=>[...s.manager.items.values()].some(i=>i.url===url+"capture.bin"&&i.status==="completed"),15000,"completed owner transfer");
  const elapsed=performance.now()-started;const job=[...s.manager.items.values()].find(i=>i.url===url+"capture.bin");
  assert.equal(s.manager.items.size,1);assert.equal(checksum(await fs.readFile(job.filePath)),checksum(data));
  const refreshStart=performance.now(),delta=await runtime.refresh(),refreshMs=performance.now()-refreshStart;
  assert.equal(delta.changes,1,JSON.stringify({source:job.browserSource,kind:job.kind,sessionRequired:!!job.sessionRequired,sessionHeaders:!!job.sessionHeaders,retainsCopy:!!job.retainsBrowserCopy,cookieJar:s.manager.cookieJars.has(job.id),headerNames:Object.keys(job.headers||{})}));
  const row=runtime.library.get(job.id);assert.equal(row.status,"completed");assert.equal(row.filename,"capture.bin");assert.equal(row.totalSize,data.length);
  assert.ok(!Object.hasOwn(row,"url")&&!Object.hasOwn(row,"browserSource")&&!Object.hasOwn(row,"browserTransferId")&&!Object.hasOwn(row,"headers")&&!Object.hasOwn(row,"filePath"));
  const bridge=await runtime.browser.status();assert.ok(bridge.sessions.some(x=>x.browserId===browser.id));assert.ok(!JSON.stringify(bridge).includes(s.identity.clientTokens[browser.id]));
  await page.waitForTimeout(400);
  const nativeItems=await worker.evaluate(()=>chrome.downloads.search({}));
  assert.equal(nativeItems.filter(i=>i.url.endsWith("/capture.bin")).length,0);assert.equal(downloadEvents,0);assert.equal(gets,2);assert.deepEqual(requests.filter(r=>r.url==="/capture.bin"),[{url:"/capture.bin",method:"GET",range:"bytes=0-0",fetchMode:null},{url:"/capture.bin",method:"GET",range:null,fetchMode:null}]);
  await worker.evaluate(()=>chrome.storage.local.set({downboundExtensionEnabled:false}));await page.reload();await page.waitForTimeout(600);
  const event=page.waitForEvent("download",{timeout:10000});await page.locator("#native").click();const native=await event;
  const target=path.join(root,"native.bin");await native.saveAs(target);assert.equal(await native.failure(),null);assert.equal(checksum(await fs.readFile(target)),checksum(data));assert.equal(s.manager.items.size,1);assert.equal(downloadEvents,1);assert.equal(controlGets,1);
  t.diagnostic(JSON.stringify({browser:browser.name,automationBinary:true,refreshMs,delta:delta.changes,ownerTransferMs:elapsed,bytes:data.length,ownerJobs:s.manager.items.size,ownerGets:gets,capturedNativeItems:0,capturedDownloadEvents:0,disabledNativeEvents:downloadEvents,disabledNativeGets:controlGets,hashMatch:true,promptPreference:true,headless:true}));
 }finally{await context?.close();await runtime?.close();await owner?.close();await new Promise(r=>server.close(r));}
});
}