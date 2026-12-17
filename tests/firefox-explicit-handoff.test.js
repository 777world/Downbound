"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),http=require("node:http");
const {Builder,By}=require("selenium-webdriver"),firefox=require("selenium-webdriver/firefox"),{zipSync}=require("fflate"),{temporary,waitFor,checksum}=require("./helpers"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{extensionConfig}=require("../src/main/browser-integration/ExtensionInstaller"),{createDesktopRuntime}=require("../src/main/supervisor/desktop-runtime"),{parseRequest}=require("../src/main/supervisor/protocol");
const binary=path.join(process.env.ProgramFiles||"C:\\Program Files","Mozilla Firefox","firefox.exe"),gecko=process.env.QA_GECKODRIVER;
test("actual Firefox temporary addon captures explicit file and exposes safe unified history",{skip:process.platform!=="win32"||!gecko||!require("node:fs").existsSync(binary),timeout:90000},async t=>{
 const root=await temporary(t,"db-firefox-handoff-"),out=path.join(root,"out"),nativeDir=path.join(root,"native"),ext=path.join(root,"extension");
 await fs.mkdir(out);await fs.mkdir(nativeDir);await fs.cp(path.resolve("dist-extension/firefox"),ext,{recursive:true});await fs.copyFile(path.resolve("src/extension/content.js"),path.join(ext,"content.js"));
 const data=Buffer.alloc(2*1024*1024);for(let i=0;i<data.length;i++)data[i]=i%251;
 const requests=[];const server=http.createServer((req,res)=>{
  if(req.url==="/"){res.writeHead(200,{"content-type":"text/html"});res.end('<!doctype html><a id="capture" href="/capture.bin" download="capture.bin">Download file</a><a id="native" href="/native.bin" download="native.bin">Native file</a>');return;}
  if(req.url==="/capture.bin"||req.url==="/native.bin"){requests.push({url:req.url,method:req.method,range:req.headers.range||null});res.writeHead(200,{"content-type":"application/octet-stream","content-disposition":'attachment; filename="'+req.url.slice(1)+'"',"content-length":data.length});res.end(req.method==="HEAD"?undefined:data);return;}
  res.writeHead(404);res.end();
 });
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 let owner,runtime,driver;
 try{
  owner=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:out,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false});
  const s=owner.services;await fs.writeFile(path.join(ext,"config.js"),extensionConfig("firefox",s.identity.clientTokens.firefox,s.wsServer.status().port));
  const entries={};for(const file of await fs.readdir(ext,{recursive:true})){const p=path.join(ext,file);if((await fs.stat(p)).isFile())entries[file.replaceAll("\\","/")]=new Uint8Array(await fs.readFile(p));}
  const addon=path.join(root,"temporary-addon.zip");await fs.writeFile(addon,zipSync(entries));
  let seq=0;runtime=await createDesktopRuntime({heartbeatMs:0,request:async(op,args={})=>owner.runtime.handle(parseRequest({v:1,id:++seq,op,args}))});
  const opts=new firefox.Options().setBinary(binary).addArguments("-headless").setPreference("browser.download.folderList",2).setPreference("browser.download.dir",nativeDir).setPreference("browser.download.useDownloadDir",true).setPreference("browser.helperApps.neverAsk.saveToDisk","application/octet-stream");
  driver=await new Builder().forBrowser("firefox").setFirefoxOptions(opts).setFirefoxService(new firefox.ServiceBuilder(gecko).addArguments("--allow-system-access")).build();
  await driver.manage().setTimeouts({pageLoad:15000,script:10000});
  assert.equal(await driver.installAddon(addon,true),"downbound@downbound.app");
  await waitFor(()=>s.wsServer.status().sessions.some(x=>x.browserId==="firefox"&&x.protocol===2),20000,"actual Firefox bridge");
  await driver.setContext(firefox.Context.CHROME);
  const uuid=await driver.executeScript(function(){const prefs=Components.classes["@mozilla.org/preferences-service;1"].getService(Components.interfaces.nsIPrefBranch);return JSON.parse(prefs.getStringPref("extensions.webextensions.uuids"))["downbound@downbound.app"];});
  await driver.setContext(firefox.Context.CONTENT);assert.match(uuid,/^[0-9a-f-]{36}$/i);
  const popup="moz-extension://"+uuid+"/popup.html",url="http://127.0.0.1:"+server.address().port+"/";
  await driver.get(popup);await driver.executeAsyncScript("const done=arguments[arguments.length-1];browser.storage.local.set({downboundExtensionEnabled:true,downboundAutomaticHandoff:true}).then(()=>done(true),e=>done(String(e)));");
  await driver.get(url);await new Promise(r=>setTimeout(r,700));const started=performance.now();await driver.findElement(By.id("capture")).click();
  await waitFor(()=>[...s.manager.items.values()].some(i=>i.url===url+"capture.bin"&&i.status==="completed"),15000,"Firefox completed owner transfer");
  const elapsed=performance.now()-started,job=[...s.manager.items.values()][0];assert.equal(checksum(await fs.readFile(job.filePath)),checksum(data));
  const delta=await runtime.refresh();assert.equal(delta.changes,1);assert.equal(runtime.library.get(job.id).status,"completed");assert.equal(s.manager.items.size,1);
  assert.deepEqual(requests.filter(r=>r.url==="/capture.bin"),[{url:"/capture.bin",method:"GET",range:"bytes=0-0"},{url:"/capture.bin",method:"GET",range:null}]);assert.deepEqual(await fs.readdir(nativeDir),[]);
  assert.ok((await runtime.browser.status()).sessions.some(x=>x.browserId==="firefox"));
  await driver.get(popup);await driver.executeAsyncScript("const done=arguments[arguments.length-1];browser.storage.local.set({downboundExtensionEnabled:false}).then(()=>done(true),e=>done(String(e)));");
  await driver.get(url);await new Promise(r=>setTimeout(r,700));await driver.findElement(By.id("native")).click();
  const native=path.join(nativeDir,"native.bin");await waitFor(async()=>{try{return (await fs.stat(native)).size===data.length;}catch{return false;}},15000,"native Firefox file");assert.equal(checksum(await fs.readFile(native)),checksum(data));assert.equal(s.manager.items.size,1);
  t.diagnostic(JSON.stringify({browser:"Firefox",bytes:data.length,ownerTransferMs:elapsed,delta:delta.changes,ownerJobs:1,nativeCapturedFiles:0,disabledNativeFiles:1,hashMatch:true,headless:true}));
 }finally{await driver?.quit().catch(()=>{});await runtime?.close();await owner?.close();await new Promise(r=>server.close(r));}
});