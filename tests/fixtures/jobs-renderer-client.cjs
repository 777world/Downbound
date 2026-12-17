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
 const session=process.env.QA_PERSISTENT_SESSION==="1"?require("./persistent-pipe-client.cjs").openSession(cfg,key):null;
 const request=async(op,args)=>{const result=await (session?session.request(op,args):query(cfg,key,op,args));if(op==="control.job-status")receiptQueries++;if(op==="control.add"&&!lost){lost=true;throw Error("Injected lost acknowledgement");}return result;};
 let rows=await readLibrary(request);
 const initial=rows.filter(x=>cfg.transferIds.includes(x.id));
 if(!rows.length||rows.length>2)throw Error("Library count mismatch");
 const settings={...defaults(path.join(profile,"unused-downloads")),firstRunCompleted:true,welcomeCompleted:true,clipboardMonitoring:false,theme:"graphite",notifications:false,completionSound:false,autoStartDownloads:false};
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
 const jobs=require("../../src/main/supervisor/desktop-jobs").createDesktopJobs({request,epoch,autoStart:false,refresh:async()=>{rows=await readLibrary(request);win.webContents.send("downloads:changed",rows);}});
 const methods={"download:add":jobs.add,"download:pause-all":options=>jobs.bulk("pause",options),"download:resume-all":options=>jobs.bulk("resume",options)};
 for(const [name,fn] of Object.entries(methods))ipcMain.handle(name,(event,...args)=>{if(!isTrustedRendererSender(event,win)||args.length!==1)throw Error("Invalid library request");return fn(args[0]);});
 await win.loadFile(target);
 const execute=js=>win.webContents.executeJavaScript(js);
 const id=cfg.transferIds[0],other=cfg.transferIds[1];
 const firstLaunch=report.endsWith("client-1.json");debug=()=>JSON.stringify({rows:rows.map(r=>({id:r.id,status:r.status,bytes:r.downloadedSize})),lost,receiptQueries,errors});
 const status=(id,expected)=>until(()=>execute("!!document.querySelector("+JSON.stringify('[data-download-row="'+id+'"].status-'+expected)+")"),expected+" row");
 const clickRow=async(id,word)=>until(()=>execute("(()=>{const r=document.querySelector("+JSON.stringify('[data-download-row="'+id+'"]')+");const b=r&&[...r.querySelectorAll('button')].find(x=>!x.disabled&&new RegExp("+JSON.stringify("^"+word)+",'i').test(x.getAttribute('aria-label')||''));if(!b)return false;b.click();return true})()"),word+" button");
 const clickText=async(selector,word)=>until(()=>execute("(()=>{const b=[...document.querySelectorAll("+JSON.stringify(selector)+")].find(x=>!x.disabled&&new RegExp("+JSON.stringify(word)+",'i').test(x.innerText.trim()));if(!b)return false;b.click();return true})()"),word+" button");
 const nav=word=>until(()=>execute("(()=>{const b=[...document.querySelectorAll('.nav-item')].find(x=>new RegExp("+JSON.stringify("^"+word)+",'i').test(x.title));if(!b)return false;b.click();return true})()"),word+" tab");
 const clickLabel=label=>until(()=>execute("(()=>{const b=[...document.querySelectorAll('button')].find(x=>!x.disabled&&x.getAttribute('aria-label')==="+JSON.stringify(label)+");if(!b)return false;b.click();return true})()"),label);
 const fill=(selector,value)=>until(()=>execute("(()=>{const e=document.querySelector("+JSON.stringify(selector)+");if(!e)return false;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}));return true})()"),selector);
 let pausedBytes=0,bulkVerified=false;
 if(firstLaunch){
  step="add";await until(()=>execute("(()=>{const b=document.querySelector('.sidebar-add');if(!b)return false;b.click();return true})()"),"new download");
  await fill("#download-url",cfg.fixtureUrl);await fill("#download-name","added-fixture.bin");
  await until(()=>execute("(()=>{const b=document.querySelector('button[type=submit]');if(!b||b.disabled)return false;b.click();return true})()"),"submit download");
  await until(()=>rows.length===2&&rows.every(r=>r.status==="paused"),"two owner records");await nav("Paused");
  const added=rows.find(r=>r.filename==="added-fixture.bin");if(!added)throw Error("Missing newly added record");
  await status(id,"paused");await status(added.id,"paused");
  step="resume all";await clickLabel("Resume all");await until(()=>rows.every(r=>["queued","connecting","downloading"].includes(r.status)),"two resumed");await nav("Downloads");
  await sleep(850);
  step="pause all";await clickLabel("Pause all");await until(()=>rows.every(r=>r.status==="paused"),"two paused");await nav("Paused");
  await status(id,"paused");await status(added.id,"paused");pausedBytes=rows.reduce((n,r)=>n+r.downloadedSize,0);
  step="resume all again";await clickLabel("Resume all");await until(()=>rows.every(r=>["queued","connecting","downloading"].includes(r.status)),"two resumed again");await nav("Downloads");
  bulkVerified=true;if(!lost||receiptQueries<1)throw Error("Lost add acknowledgement was not reconciled");
 }else{await nav("Downloads");for(const row of rows)await status(row.id,"completed");}
 if(session&&await session.close()!==0)throw Error("Persistent session close failed");
 key.fill(0);
 if(errors.length)throw Error("Renderer console errors: "+errors.join("; "));
 const screenshot=await win.webContents.capturePage();fs.writeFileSync(report+".png",screenshot.toPNG(),{flag:"wx"});
 fs.writeFileSync(report,JSON.stringify({pid:process.pid,ready:true,ownerPid:cfg.ownerPid,pipePid:cfg.pipePid,transfers:rows,initial,renderer:true,firstLaunch,lostAcknowledgementRecovered:lost,receiptQueries,pausedBytes,bulkVerified,errors}),{flag:"wx"});
 app.exit(0);
}).catch(error=>{try{fs.writeFileSync(report+".error",step+": "+String(error.message)+" "+debug());}catch{}app.exit(1);});
setTimeout(()=>app.exit(2),25000).unref();
