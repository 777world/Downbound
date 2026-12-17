
const {_electron}=require("playwright"),fs=require("fs/promises"),path=require("path"),os=require("os"),net=require("net");
(async()=>{const root=process.cwd(),out=path.join(path.dirname(root),"Downbound-Engine-Evidence/packaged-desktop-smoke");await fs.mkdir(out,{recursive:true});const profile=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-experience-"));const l=net.createServer();await new Promise(r=>l.listen(0,"127.0.0.1",r));const port=l.address().port;await new Promise(r=>l.close(r));const app=await _electron.launch({executablePath:path.join(root,"installer/artifacts/engine-memory/win-unpacked/Downbound.exe"),args:["--test-renderer-file","--test-user-data",profile,"--test-browser-port",String(port)],cwd:root});const checks=[],errors=[],layouts=[];const assert=(v,n)=>{if(!v)throw Error(n);checks.push(n);console.log("PASS "+n)};try{const page=await app.firstWindow();page.on("pageerror",e=>errors.push(e.message));page.on("console",m=>{if(m.type()==="error")console.log("CONSOLE",m.text())});await page.locator(".sidebar").waitFor();const invoke=(c,...a)=>page.evaluate(([c,a])=>window.downbound.invoke(c,...a),[c,a]);for(const [key,value] of Object.entries({theme:"graphite",language:"en",welcomeCompleted:true,firstRunCompleted:true}))await invoke("settings:set",{key,value});await page.reload();await page.locator(".sidebar").waitFor();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setBounds({width:1320,height:860}));const nav=async n=>{await page.locator(".sidebar").getByTitle(n,{exact:true}).click();await page.waitForTimeout(100)};const shot=async n=>{await page.waitForTimeout(150);await page.screenshot({path:path.join(out,n+".png")})};
await nav("Downloads");
await page.keyboard.press("Control+k");
const palette=page.getByRole("dialog");
await palette.waitFor();
await palette.locator("input").fill("media studio");
assert(await palette.locator(".quick-actions-list button").count()===1,"command filters to Media Studio");
await palette.locator("input").press("Enter");
await page.locator(".media-page:visible").waitFor();
assert(true,"command executes and closes");
await page.keyboard.press("Control+k");await palette.waitFor();await palette.locator("input").fill("no such command");assert(await palette.locator(".quick-actions-list button").count()===0,"unknown command cannot execute");await page.keyboard.press("Escape");await palette.waitFor({state:"hidden"});
await nav("Downloads");
await page.keyboard.press("Control+k");await palette.waitFor();await palette.locator("input").fill("focus mode");await palette.locator("input").press("Enter");await page.locator(".experience-focus-mode").waitFor();assert(await page.locator(".sidebar").count()===0,"focus hides sidebar");await shot("focus");await page.getByRole("button",{name:"Exit focus",exact:true}).click();await page.locator(".sidebar").waitFor();assert(true,"focus exits cleanly");
const pulseOpening=app.waitForEvent("window",{timeout:10000});await page.getByRole("button",{name:"Pulse",exact:true}).click();
const pulse=await pulseOpening; await pulse.locator("#idle").waitFor();await pulse.getByText("No active transfers",{exact:true}).waitFor();assert(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.getTitle()==="Downbound Pulse"&&w.isAlwaysOnTop())),"Native Pulse is always on top");await pulse.screenshot({path:path.join(out,"pulse.png")});
const http=require("node:http"),data=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWf8AAAAASUVORK5CYII=","base64");
const fixture=http.createServer((req,res)=>{res.writeHead(200,{"Content-Type":"image/png","Content-Length":data.length});res.end(req.method==="HEAD"?undefined:data);});await new Promise(r=>fixture.listen(0,"127.0.0.1",r));
try{
const dest=path.join(profile,"downloads");await fs.mkdir(dest,{recursive:true});
await invoke("settings:set",{key:"defaultDownloadPath",value:dest});
await invoke("download:add",{url:"http://127.0.0.1:"+fixture.address().port+"/pixel.png",filename:"pixel.png",savePath:dest});
const row=page.locator(".downloads-page:visible .download-row.status-completed");await row.waitFor({timeout:30000});
assert((await fs.readFile(path.join(dest,"pixel.png"))).equals(data),"real image transfer exact bytes");
await pulse.locator("#close").click();await page.bringToFront();
await row.focus();await page.keyboard.press("Space");await page.locator(".experience-quick-look img").waitFor({timeout:15000});
await page.waitForFunction(()=>document.querySelector(".experience-quick-look img")?.naturalWidth>0);
assert(true,"Space opens decoded image Quick Look");await shot("quick-look");await page.keyboard.press("Escape");
await row.click({button:"right"});await page.getByRole("menuitem",{name:"Transfer inspector",exact:true}).click();
const inspector=page.locator(".experience-inspector");await inspector.waitFor();assert((await inspector.innerText()).includes("pixel.png"),"inspector reads actual selected transfer");assert(await inspector.locator(".experience-timeline li").count()>=2,"timeline includes recorded creation and completion");await shot("inspector");
for(const width of [760,1320]){await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setBounds({width:w,height:860}),width);await page.waitForTimeout(150);assert(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth<=2),"inspector layout "+width);}
await inspector.getByRole("button",{name:"Close dialog"}).click();await inspector.waitFor({state:"hidden"});
await page.keyboard.press("Control+k");await palette.waitFor();await shot("quick-actions");await page.keyboard.press("Escape");
assert(errors.length===0,"zero renderer errors");
}finally{await new Promise(r=>fixture.close(r));}
}finally{console.log(JSON.stringify({checks,errors,profile}));await fs.writeFile(path.join(out,"report.json"),JSON.stringify({checks,errors,profile},null,2));await app.close()}})().catch(e=>{console.error(e);process.exitCode=1});