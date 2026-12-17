"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {chromium}=require("@playwright/test"),{temporary,fixtureServer,waitFor,checksum}=require("./helpers"),{startIsolatedOwner}=require("../src/main/supervisor/owner-startup"),{extensionConfig}=require("../src/main/browser-integration/ExtensionInstaller"),{createBrowserActivity}=require("../src/main/browser-integration/BrowserActivity");
test("activity exposes only source-owned nonprivate transfers and rejects stale or foreign commands",async()=>{
 const own={id:randomUUID(),filename:"fixture.bin",browserSource:"chromium",status:"downloading",totalSize:100,downloadedSize:25,speed:10,url:"https://example.test/secret",headers:{cookie:"secret"}};
 const items=[own,{...own,id:randomUUID(),browserSource:"firefox"},{...own,id:randomUUID(),privateSession:true},{...own,id:randomUUID(),retainsBrowserCopy:true},{...own,id:randomUUID(),browserSource:undefined}];
 const manager={items:new Map(items.map(i=>[i.id,i])),pause:async id=>{manager.items.get(id).status="paused";return true;},resume:id=>{manager.items.get(id).status="queued";return true;}};
 const panel=createBrowserActivity(manager),value=panel.snapshot("chromium");assert.equal(value.activeCount,1);assert.equal(value.percent,25);assert.equal(value.rows.length,1);
 assert.deepEqual(Object.keys(value.rows[0]).sort(),["bytes","canPause","canResume","id","name","speed","status","total"].sort());
 assert.equal(JSON.stringify(value).includes("secret"),false);
 for(const i of items.slice(1))await assert.rejects(panel.control("chromium",i.id,"pause","downloading"),/changed/);
 await assert.rejects(panel.control("chromium",own.id,"pause","queued"),/changed/);
 assert.equal((await panel.control("chromium",own.id,"pause","downloading")).rows[0].status,"paused");
 assert.equal((await panel.control("chromium",own.id,"resume","paused")).rows[0].status,"queued");
});
test("real Chromium extension panel displays live badge and pauses/resumes the owner's download",{skip:process.platform!=="win32",timeout:60000},async t=>{
 const root=await temporary(t,"db-browser-activity-"),out=path.join(root,"out"),ext=path.join(root,"extension");await fs.mkdir(out);await fs.cp(path.resolve("dist-extension/chromium"),ext,{recursive:true});
 let hold=true,shows=0;
 const f=await fixtureServer(t,{size:4*1024*1024,delay:5,holdAfterBytes:req=>hold&&req.headers.range!=="bytes=0-0"?1024*1024:null});
 let owner,context;
 try{
  owner=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:out,binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),preview:false,serviceOptions:{onBrowserRequest:()=>shows++}});
  const s=owner.services;
  await fs.writeFile(path.join(ext,"config.js"),extensionConfig("chromium",s.identity.clientTokens.chromium,s.wsServer.status().port));
  context=await chromium.launchPersistentContext(path.join(root,"browser"),{executablePath:chromium.executablePath(),headless:true,acceptDownloads:true,ignoreDefaultArgs:["--disable-extensions"],args:["--disable-extensions-except="+ext,"--load-extension="+ext,"--no-first-run","--disable-background-networking"]});
  await waitFor(()=>s.wsServer.status().sessions.some(x=>x.browserId==="chromium"),15000,"paired browser");
  const worker=context.serviceWorkers().find(w=>w.url().endsWith("background.js"));assert.ok(worker);
  const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:400,height:540});await page.goto(new URL("popup.html",worker.url()).href);
  await page.locator("#view-activity").waitFor({state:"visible"});assert.equal(await page.locator("#activity-list").count(),1);
  const size=await page.evaluate(()=>({body:document.body.getBoundingClientRect().height,main:document.querySelector("main").getBoundingClientRect().height}));
  assert.ok(size.body>=530&&size.main>=350,JSON.stringify(size));
  await page.locator("#tab-capture").click();await page.locator("#url").fill(f.url+"/file.bin");await page.locator("#send").click();
  await waitFor(()=>[...s.manager.items.values()].some(i=>i.status==="downloading"),15000,"active download");
  await page.locator("#tab-activity").click();
  await page.getByRole("button",{name:/Pause /}).waitFor({state:"visible",timeout:10000});
  await waitFor(async()=>{const badge=await worker.evaluate(()=>chrome.action.getBadgeText({}));return /^[1-9][0-9]*%$/.test(badge);},10000,"nonzero toolbar progress");
  const badge=await worker.evaluate(()=>chrome.action.getBadgeText({}));
  if(process.env.QA_ACTIVITY_SCREENSHOT)await page.screenshot({path:process.env.QA_ACTIVITY_SCREENSHOT});
  await page.getByRole("button",{name:/Pause /}).click();
  await waitFor(()=>[...s.manager.items.values()].some(i=>i.status==="paused"),10000,"pause");
  await page.getByRole("button",{name:/Resume /}).waitFor({state:"visible",timeout:10000});
  hold=false;await page.getByRole("button",{name:/Resume /}).click();
  await waitFor(()=>[...s.manager.items.values()].some(i=>i.status==="completed"),15000,"resume and finish").catch(async e=>{t.diagnostic(JSON.stringify({states:[...s.manager.items.values()].map(i=>i.status),note:await page.locator("#activity-note").textContent()}));throw e;});
  const item=[...s.manager.items.values()][0];assert.equal(checksum(await fs.readFile(item.filePath)),checksum(f.state.data));assert.equal(s.manager.items.size,1);
  await waitFor(async()=>!(await worker.evaluate(()=>chrome.action.getBadgeText({}))),10000,"cleared badge");
  await page.locator("#activity-open").click();await waitFor(()=>shows>=2,5000,"explicit reveal request");
  for(const tab of ["media","images","settings","capture"]){await page.locator("#tab-"+tab).click();assert.equal(await page.locator("#view-"+tab).isVisible(),true);}
  assert.deepEqual(errors,[]);
  t.diagnostic(JSON.stringify({size,badge,shows,bytes:f.state.data.length,hashMatch:true,pauseResume:true,rendererErrors:errors.length}));
 }finally{await context?.close();await owner?.close();}
});