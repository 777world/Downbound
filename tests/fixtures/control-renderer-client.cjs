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
let step="startup",debug=()=>"";
app.whenReady().then(async()=>{
 const cfg=JSON.parse(fs.readFileSync(path.join(root,"connection.json"),"utf8"));
 const provider=createProvider(cfg.protection),clear=await provider.decryptStringAsync(fs.readFileSync(path.join(root,"connection.sealed")));
 const key=Buffer.from(clear.result,"base64url");if(key.length!==32)throw Error("Invalid test key");
 let lost=false,receiptQueries=0;
 const request=async(op,args)=>{const result=await query(cfg,key,op,args);if(op==="control.status")receiptQueries++;if(op==="control.submit"&&args.action==="pause"&&!lost){lost=true;throw Error("Injected lost acknowledgement");}return result;};
 let rows=await readLibrary(request);
 const initial=rows.filter(x=>cfg.transferIds.includes(x.id));
 if(rows.length!==2||initial.length!==2)throw Error("Library count mismatch");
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

 const {epoch}=await request("control.info",{});
 const controls=require("../../src/main/supervisor/desktop-controls").createDesktopControls({request,epoch,refresh:async id=>{
  const row=await request("transfers.display",{id});
  rows=rows.map(r=>r.id===id?row:r);win.webContents.send("downloads:changed",rows);
 }});
 const methods={"download:pause-undoable":controls.pause,"download:resume":controls.resume,"download:cancel":async id=>{if(!await controls.cancel(id))throw Error("Transfer action unavailable");return true;},"download:undo-pause":controls.undo};
 for(const [name,fn] of Object.entries(methods))ipcMain.handle(name,(event,...args)=>{if(!isTrustedRendererSender(event,win)||args.length!==1||typeof args[0]!=="string"||!/^[0-9a-f-]{36}$/i.test(args[0]))throw Error("Invalid control request");return fn(args[0]);});
 await win.loadFile(target);
 const execute=js=>win.webContents.executeJavaScript(js);
 const id=cfg.transferIds[0],other=cfg.transferIds[1];
 const firstLaunch=report.endsWith("client-1.json");debug=()=>JSON.stringify({rows:rows.map(r=>({id:r.id,status:r.status,bytes:r.downloadedSize})),lost,receiptQueries,errors});
 const status=(id,expected)=>until(()=>execute("!!document.querySelector("+JSON.stringify('[data-download-row="'+id+'"].status-'+expected)+")"),expected+" row");
 const clickRow=async(id,word)=>until(()=>execute("(()=>{const r=document.querySelector("+JSON.stringify('[data-download-row="'+id+'"]')+");const b=r&&[...r.querySelectorAll('button')].find(x=>!x.disabled&&new RegExp("+JSON.stringify("^"+word)+",'i').test(x.getAttribute('aria-label')||''));if(!b)return false;b.click();return true})()"),word+" button");
 const clickText=async(selector,word)=>until(()=>execute("(()=>{const b=[...document.querySelectorAll("+JSON.stringify(selector)+")].find(x=>!x.disabled&&new RegExp("+JSON.stringify(word)+",'i').test(x.innerText.trim()));if(!b)return false;b.click();return true})()"),word+" button");
 const nav=word=>until(()=>execute("(()=>{const b=[...document.querySelectorAll('.nav-item')].find(x=>new RegExp("+JSON.stringify("^"+word)+",'i').test(x.title));if(!b)return false;b.click();return true})()"),word+" tab");
 let pausedBytes=0;
 if(firstLaunch){
  step="initial paused";await nav("Paused");await status(id,"paused");await status(other,"paused");
  step="resume";await clickRow(id,"Resume");await nav("Downloads");
  await until(()=>execute("!!document.querySelector("+JSON.stringify('[data-download-row="'+id+'"].status-downloading')+")||!!document.querySelector("+JSON.stringify('[data-download-row="'+id+'"].status-connecting')+")"),"resume");
  await sleep(1000);
  const partial=await request("transfers.display",{id});rows=rows.map(r=>r.id===id?partial:r);win.webContents.send("downloads:changed",rows);
  step="pause";await clickRow(id,"Pause");await nav("Paused");await status(id,"paused");
  pausedBytes=rows.find(x=>x.id===id).downloadedSize;
  step="undo";await clickText(".toast button","^Undo$");await nav("Downloads");
  await until(()=>execute("!!document.querySelector("+JSON.stringify('[data-download-row="'+id+'"].status-downloading')+")||!!document.querySelector("+JSON.stringify('[data-download-row="'+id+'"].status-connecting')+")"),"undo resume");
  step="cancel";await nav("Paused");await status(other,"paused");await until(()=>execute("(()=>{const r=document.querySelector("+JSON.stringify('[data-download-row="'+other+'"]')+");const b=r?.querySelector('button[aria-haspopup=menu]');if(!b)return false;b.click();return true})()"),"row menu");
  await clickText('[role=menu] button',"cancel");
  await clickText(".dialog-footer button","cancel");await nav("Downloads");
  await status(other,"cancelled");
  if(!lost||receiptQueries<1)throw Error("Lost acknowledgement was not reconciled");
 }else{await status(id,"completed");await status(other,"cancelled");}
 await controls.close();
 key.fill(0);
 if(errors.length)throw Error("Renderer console errors: "+errors.join("; "));
 const screenshot=await win.webContents.capturePage();fs.writeFileSync(report+".png",screenshot.toPNG(),{flag:"wx"});
 fs.writeFileSync(report,JSON.stringify({pid:process.pid,ready:true,ownerPid:cfg.ownerPid,pipePid:cfg.pipePid,transfers:rows,initial,renderer:true,firstLaunch,lostAcknowledgementRecovered:lost,receiptQueries,pausedBytes,errors}),{flag:"wx"});
 app.exit(0);
}).catch(error=>{try{fs.writeFileSync(report+".error",step+": "+String(error.message)+" "+debug());}catch{}app.exit(1);});
setTimeout(()=>app.exit(2),25000).unref();
