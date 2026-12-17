"use strict";
const {app,BrowserWindow,ipcMain,protocol}=require("electron"),fs=require("node:fs"),path=require("node:path"),{pathToFileURL}=require("node:url");
const {createProvider}=require("./dpapi-provider.cjs"),{openSession}=require("./persistent-pipe-client.cjs"),{createDesktopRuntime}=require("../../src/main/supervisor/desktop-runtime"),{registerPreviewScheme,installDesktopPreview}=require("../../src/main/supervisor/desktop-preview"),{installRendererSecurity,isTrustedRendererSender}=require("../../src/main/renderer-security"),{defaults}=require("../../src/main/settings/schema");
const profile=path.resolve(process.argv[2]),report=path.resolve(process.argv[3]),root=path.dirname(report);
app.setPath("userData",profile);registerPreviewScheme(protocol);
let session,runtime,win,step="startup";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
 const cfg=JSON.parse(fs.readFileSync(path.join(root,"connection.json"),"utf8")),provider=createProvider(cfg.protection),clear=await provider.decryptStringAsync(fs.readFileSync(path.join(root,"connection.sealed")));
 const key=Buffer.from(clear.result,"base64url");session=openSession(cfg,key);key.fill(0);await session.initialized;
 let rows=[],queries=0;const start=performance.now();
 runtime=await createDesktopRuntime({request:async(op,args)=>{queries++;return session.request(op,args);},preview:installDesktopPreview(protocol),heartbeatMs:cfg.longSession?0:1000,onRows:next=>{rows=next;if(win&&!win.isDestroyed())win.webContents.send("downloads:changed",rows);}});
 const startupMs=performance.now()-start;
 const initial=runtime.library.get(cfg.transferId);if(!initial)throw Error("Missing transfer");
 step="queue and RSS";
 const queues=await runtime.queues.list(),feeds=await runtime.rss.list();
 if(feeds.length!==0)throw Error("Unexpected feed");
 let queue=queues.find(q=>q.name==="Runtime fixture");
 if(!queue){queue=await runtime.queues.create({name:"Runtime fixture"});}
 const settings={...defaults(path.join(profile,"unused-downloads")),firstRunCompleted:true,welcomeCompleted:true,clipboardMonitoring:false,theme:"graphite",notifications:false,completionSound:false},bridge={running:false,clients:0};
 win=new BrowserWindow({show:false,paintWhenInitiallyHidden:true,width:1320,height:860,webPreferences:{preload:path.resolve("src/main/preload.js"),sandbox:true,contextIsolation:true,nodeIntegration:false}});
 const target=path.resolve("dist-renderer/index.html");installRendererSecurity(win.webContents,pathToFileURL(target).href);
 const errors=[];win.webContents.on("console-message",(_e,d)=>{if(d.level==="error")errors.push(String(d.message).slice(0,250));});
 const dispose=require("../../src/main/supervisor/desktop-ipc").registerSupervisorIpc({ipcMain,mainWindow:()=>win,runtime,dialogs:null,bootstrap:()=>({version:require("../../package.json").version,platform:process.platform,desktop:true,settings,bridge,pendingRequests:[],tools:{available:false},installMediaToolsOnLaunch:false,capabilities:{login:false,scheduledWake:false,dialogs:false,updates:false},update:{status:"unavailable"}}),localHandlers:{"download-tags:list":()=>[]}});
 step="renderer";await win.loadFile(target);
 const selector='[data-download-row="'+cfg.transferId+'"]';
 const deadline=Date.now()+7000;let visible=false;
 while(Date.now()<deadline){visible=await win.webContents.executeJavaScript("!!document.querySelector("+JSON.stringify(selector)+")");if(visible)break;await sleep(80);}
 if(!visible)throw Error("Transfer row missing");
 step="refresh";await runtime.refresh();
 const transfer=runtime.library.get(cfg.transferId);if(errors.length)throw Error("Renderer errors: "+errors.join(";"));
 fs.writeFileSync(report,JSON.stringify({pid:process.pid,ready:true,ownerPid:cfg.ownerPid,pipePid:cfg.pipePid,transfer,queueId:queue.id,queueCount:queues.length,startupMs,queries,errors}),{flag:"wx"});
 dispose();await runtime.close();runtime=null;await session.close();session=null;app.exit(0);
}).catch(async e=>{try{fs.writeFileSync(report+".error",step+": "+e.message);}catch{}await runtime?.close().catch(()=>{});await session?.close();app.exit(1);});
setTimeout(()=>app.exit(2),25000).unref();