"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),http=require("node:http");
const {chromium}=require("@playwright/test"),{temporary,waitFor,checksum}=require("./helpers");
const {startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{extensionConfig}=require("../src/main/browser-integration/ExtensionInstaller");
const brave=path.join(process.env.ProgramFiles||"C:\\Program Files","BraveSoftware","Brave-Browser","Application","brave.exe");
test("real Brave explicit download reaches isolated owner once, without browser download item; disabled capture stays native",{skip:process.platform!=="win32"||!require("node:fs").existsSync(brave),timeout:90000},async t=>{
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
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 let owner,context;
 try{
  owner=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:out,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false});
  const s=owner.services,port=s.wsServer.status().port;
  await fs.writeFile(path.join(ext,"config.js"),extensionConfig("brave",s.identity.clientTokens.brave,port));
  await fs.mkdir(path.join(profile,"Default"),{recursive:true});await fs.writeFile(path.join(profile,"Default","Preferences"),JSON.stringify({download:{prompt_for_download:true}}));
  context=await chromium.launchPersistentContext(profile,{executablePath:brave,headless:true,timeout:20000,acceptDownloads:true,ignoreDefaultArgs:["--disable-extensions"],args:["--disable-extensions-except="+ext,"--load-extension="+ext,"--no-first-run","--no-default-browser-check","--disable-background-networking"]});
  await waitFor(()=>s.wsServer.status().sessions.some(x=>x.browserId==="brave"&&x.protocol>=2),15000,"authenticated Brave session");
  let worker=context.serviceWorkers().find(w=>w.url().endsWith("background.js"));assert.ok(worker,"extension service worker");
  await worker.evaluate(()=>chrome.storage.local.set({downboundExtensionEnabled:true,downboundAutomaticHandoff:true}));
  const page=await context.newPage(),url="http://127.0.0.1:"+server.address().port+"/";let downloadEvents=0;page.on("download",()=>downloadEvents++);
  await page.goto(url);await page.waitForTimeout(600);
  const started=performance.now();await page.locator("#capture").click();
  await waitFor(()=>[...s.manager.items.values()].some(i=>i.url===url+"capture.bin"&&i.status==="completed"),15000,"completed owner transfer");
  const elapsed=performance.now()-started;const job=[...s.manager.items.values()].find(i=>i.url===url+"capture.bin");
  assert.equal(s.manager.items.size,1);assert.equal(checksum(await fs.readFile(job.filePath)),checksum(data));
  await page.waitForTimeout(400);
  const nativeItems=await worker.evaluate(()=>chrome.downloads.search({}));
  assert.equal(nativeItems.filter(i=>i.url.endsWith("/capture.bin")).length,0);assert.equal(downloadEvents,0);assert.equal(gets,2);assert.deepEqual(requests.filter(r=>r.url==="/capture.bin"),[{url:"/capture.bin",method:"GET",range:"bytes=0-0",fetchMode:null},{url:"/capture.bin",method:"GET",range:null,fetchMode:null}]);
  await worker.evaluate(()=>chrome.storage.local.set({downboundExtensionEnabled:false}));await page.reload();await page.waitForTimeout(600);
  const event=page.waitForEvent("download",{timeout:10000});await page.locator("#native").click();const native=await event;
  const target=path.join(root,"native.bin");await native.saveAs(target);assert.equal(await native.failure(),null);assert.equal(checksum(await fs.readFile(target)),checksum(data));assert.equal(s.manager.items.size,1);assert.equal(downloadEvents,1);assert.equal(controlGets,1);
  t.diagnostic(JSON.stringify({browser:"Brave",ownerTransferMs:elapsed,bytes:data.length,ownerJobs:s.manager.items.size,ownerGets:gets,capturedNativeItems:0,capturedDownloadEvents:0,disabledNativeEvents:downloadEvents,disabledNativeGets:controlGets,hashMatch:true,promptPreference:true,headless:true}));
 }finally{await context?.close();await owner?.close();await new Promise(r=>server.close(r));}
});