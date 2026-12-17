"use strict";
// Isolated read-only client; never creates services or opens the owner database.
const {app,BrowserWindow,ipcMain}=require("electron"),fs=require("node:fs"),path=require("node:path"),{spawn}=require("node:child_process"),{pathToFileURL}=require("node:url");
const {createProvider}=require("./dpapi-provider.cjs"),{parseReply}=require("../../src/main/supervisor/protocol"),{readLibrary}=require("../../src/main/supervisor/library");
const {installRendererSecurity,isTrustedRendererSender}=require("../../src/main/renderer-security");
const {defaults}=require("../../src/main/settings/schema");
const profile=path.resolve(process.argv[2]),report=path.resolve(process.argv[3]),root=path.dirname(report);
app.setPath("userData",profile);
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function query(cfg,key,op,args){
 const request={v:1,id:1,op,args};
 const input=Buffer.concat([frame(key),frame(request)]);
 return new Promise((resolve,reject)=>{
  const proc=spawn(cfg.dotnet,[cfg.pipeDll,"client",cfg.pipeName,String(cfg.pipePid),"request"],{stdio:["pipe","pipe","pipe"],windowsHide:true});
  let parts=[],size=0,failed=false;
  const deadline=setTimeout(()=>{failed=true;proc.kill();},7000);
  proc.stdout.on("data",b=>{size+=b.length;if(size>8196){failed=true;proc.kill();}else parts.push(b);});proc.stderr.resume();
  proc.stdin.on("error",()=>{failed=true;proc.kill();});
  proc.once("error",()=>{failed=true;});
  proc.once("close",code=>{clearTimeout(deadline);input.fill(0);try{if(failed||code!==0)throw Error("Authenticated query failed");const b=Buffer.concat(parts);if(b.length<5||b.readUInt32LE(0)!==b.length-4)throw Error("Invalid response frame");resolve(parseReply(JSON.parse(b.subarray(4).toString("utf8")),request));}catch(e){reject(e);}});
  proc.stdin.end(input);
 });
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label){const deadline=Date.now()+7000;while(Date.now()<deadline){const value=await fn();if(value)return value;await sleep(80);}throw Error("Renderer did not show "+label);}
app.whenReady().then(async()=>{
 const cfg=JSON.parse(fs.readFileSync(path.join(root,"connection.json"),"utf8"));
 const provider=createProvider(cfg.protection),clear=await provider.decryptStringAsync(fs.readFileSync(path.join(root,"connection.sealed")));
 const key=Buffer.from(clear.result,"base64url");if(key.length!==32)throw Error("Invalid test key");
 const request=(op,args)=>query(cfg,key,op,args);
 let rows=await readLibrary(request);
 const initial=rows.filter(x=>cfg.transferIds.includes(x.id));
 if(rows.length!==53||initial.length!==2)throw Error("Library count mismatch");
 const settings={...defaults(path.join(profile,"unused-downloads")),firstRunCompleted:true,welcomeCompleted:true,clipboardMonitoring:false,theme:"graphite",notifications:false,completionSound:false};
 const bridge={running:false,clients:0};
 const win=new BrowserWindow({show:false,paintWhenInitiallyHidden:true,width:1320,height:860,title:"Downbound isolated supervisor test",webPreferences:{preload:path.resolve("src/main/preload.js"),sandbox:true,contextIsolation:true,nodeIntegration:false}});
 const target=path.resolve("dist-renderer/index.html");installRendererSecurity(win.webContents,pathToFileURL(target).href);
 const errors=[];win.webContents.on("console-message",(_event,details)=>{if(details.level==="error")errors.push(String(details.message).slice(0,200));});
 const handlers={
 "app:bootstrap":()=>({version:require("../../package.json").version,platform:process.platform,desktop:true,settings,downloads:rows,bridge,pendingRequests:[],tools:{available:false},installMediaToolsOnLaunch:false,capabilities:{login:false,scheduledWake:false,dialogs:false,updates:false},update:{status:"unavailable"}}),
 "download:get-all":()=>rows,
 "browser:bridge-status":()=>bridge,
 "download-tags:list":()=>[],
 "download-queues:list":()=>[],
 };
 for(const [channel,fn] of Object.entries(handlers))ipcMain.handle(channel,(event,...args)=>{if(!isTrustedRendererSender(event,win)||args.length)throw Error("Untrusted read-only request");return fn();});
 // Deliberate rejection, no handler reaches transfer owner for a mutation.
 ipcMain.handle("download:cancel",()=>{throw Error("Read-only experiment");});
 await win.loadFile(target);
 const inspect=id=>win.webContents.executeJavaScript("(()=>{const e=document.querySelector('.download-row[data-download-row='+JSON.stringify("+JSON.stringify(id)+")+']');return e?{text:e.innerText,status:e.className,numbers:e.querySelector('.transfer-numbers')?.innerText||''}:null})()");
 const first=[];
 for(const row of initial)first.push(await until(async()=>{const x=await inspect(row.id);return x?.text.includes(row.filename)&&x.status.includes("status-"+row.status)?x:null;},"real transfer row"));
 const rejected=await win.webContents.executeJavaScript("window.downbound.invoke('download:cancel','test-only').then(()=>false,()=>true)");if(!rejected)throw Error("Mutation accepted");
 let changed=0;
 if(initial.some(r=>r.status==="downloading")){
  await sleep(600);
  const latest=await readLibrary(request);
  if(latest.length!==rows.length)throw Error("Library count changed unexpectedly");
  const updates=latest.filter(x=>cfg.transferIds.includes(x.id));
  rows=latest;
  win.webContents.send("downloads:changed",rows);
  for(let i=0;i<updates.length;i++){
   const row=updates.find(x=>x.id===initial[i].id);
   if(row.downloadedSize>initial[i].downloadedSize){await until(async()=>{const x=await inspect(row.id);return x?.numbers&&x.numbers!==first[i].numbers?x:null;},"live library refresh");changed++;}
  }
  if(changed<1)throw Error("No live progress observed");
 }
 const historyVisible=await win.webContents.executeJavaScript("(()=>{const input=document.querySelector('.downloads-page input[type=search]')||[...document.querySelectorAll('.downloads-page input')].find(x=>x.placeholder&&/search/i.test(x.placeholder));if(!input)return false;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'history-000.bin');input.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
 if(!historyVisible)throw Error("Search field not found");
 await until(()=>win.webContents.executeJavaScript("Array.from(document.querySelectorAll('.download-row')).some(x=>x.innerText.includes('history-000.bin'))"),"old history via search");
 key.fill(0);
 if(errors.length)throw Error("Renderer console errors: "+errors.join("; "));
 const screenshot=await win.webContents.capturePage();fs.writeFileSync(report+".png",screenshot.toPNG(),{flag:"wx"});
 fs.writeFileSync(report,JSON.stringify({pid:process.pid,ready:true,ownerPid:cfg.ownerPid,pipePid:cfg.pipePid,transfers:rows.filter(x=>cfg.transferIds.includes(x.id)),initial,libraryCount:rows.length,historySearch:true,renderer:true,liveProgress:changed,mutationRejected:rejected,errors}),{flag:"wx"});
 app.exit(0);
}).catch(error=>{try{fs.writeFileSync(report+".error",String(error.message));}catch{}app.exit(1);});
setTimeout(()=>app.exit(2),25000).unref();
