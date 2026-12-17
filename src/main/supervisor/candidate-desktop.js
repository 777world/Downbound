"use strict";
const {app,BrowserWindow,ipcMain,protocol,dialog,shell,clipboard,Menu}=require("electron"),path=require("node:path"),fs=require("node:fs/promises"),fsSync=require("node:fs"),{fork}=require("node:child_process"),{pathToFileURL}=require("node:url");
const {createClient}=require("./channel"),{createDesktopRuntime}=require("./desktop-runtime"),{createDesktopDialogs}=require("./desktop-dialogs"),{registerSupervisorIpc}=require("./desktop-ipc"),{registerPreviewScheme,installDesktopPreview}=require("./desktop-preview"),{installRendererSecurity}=require("../renderer-security"),{defaults}=require("../settings/schema");
const MARKER="downbound-candidate-v1",CONTENT="Downbound isolated desktop candidate v1\n";
function candidateRoot(args){
 const flag=args.includes("--supervisor-background")?"--supervisor-background":"--supervisor-candidate",i=args.indexOf(flag);
 if(i<0||args.indexOf(flag,i+1)>=0||args.includes("--supervisor-background")&&args.includes("--supervisor-candidate")||!path.isAbsolute(args[i+1]||""))throw Error("An absolute candidate directory is required.");
 if(args.some(a=>["--test-user-data","--setup-browser-hosts","--unregister-browser-hosts","--self-test","--scheduled-downloads"].includes(a)))throw Error("Conflicting candidate arguments.");
 const root=path.resolve(args[i+1]);
 if(root===path.parse(root).root)throw Error("Use an isolated candidate directory.");
 let created=false;try{fsSync.mkdirSync(root);created=true;}catch(e){if(e.code!=="EEXIST")throw e;}
 if(!fsSync.lstatSync(root).isDirectory()||path.relative(root,fsSync.realpathSync(root)))throw Error("Invalid candidate directory.");
 const marker=path.join(root,MARKER);
 if(created)fsSync.writeFileSync(marker,CONTENT,{flag:"wx"});
 else{const st=fsSync.lstatSync(marker);if(!st.isFile()||st.isSymbolicLink()||st.size!==Buffer.byteLength(CONTENT)||fsSync.readFileSync(marker,"utf8")!==CONTENT)throw Error("Not a reserved candidate directory.");}
 return root;
}
function launchOwner(root,resources){
 const entry=path.join(resources,"headless-launcher.js");
 const child=fork(entry,["--supervisor-candidate-owner",root],{execPath:process.execPath,execArgv:[],env:{...process.env,ELECTRON_RUN_AS_NODE:"1"},stdio:["ignore","ignore","ignore","ipc"],windowsHide:true});
 const done=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",resolve);});done.catch(()=>{});
 const ready=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>finish(Error("Candidate owner startup timed out.")),15000);
  function finish(error){clearTimeout(timer);child.off("message",receive);child.off("exit",exit);child.off("error",finish);error?reject(error):resolve();}
  function receive(m){if(m?.type==="candidate-ready"&&Object.keys(m).length===1)finish();}
  function exit(){finish(Error("Candidate owner failed to start."));}
  child.on("message",receive);child.once("exit",exit);child.once("error",finish);
 });
 return{child,ready,done,async close(){if(child.connected)child.send({type:"candidate-stop"},()=>{});const timer=setTimeout(()=>{if(child.exitCode===null)child.kill();},15000);try{const code=await done;if(code!==0)throw Error("Candidate owner shutdown not confirmed.");}finally{clearTimeout(timer);}}};
}
function start({args=process.argv,normal=false}={}){
 const root=candidateRoot(args),profile=path.join(root,"desktop");
 normal=normal||root===require("./production-profile").productionRoot(app.getPath("appData"));
 const explicitQuit=require("./explicit-quit");
 if(args.includes("--from-browser")&&explicitQuit.marked(root)){app.exit(0);return;}
 fsSync.mkdirSync(profile,{recursive:true});if(path.relative(profile,fsSync.realpathSync(profile)))throw Error("Invalid desktop candidate profile.");
 app.setPath("userData",profile);app.setName(normal?"Downbound":"Downbound Candidate");app.setAppUserModelId(normal?"com.downbound.background":"com.downbound.candidate");
 if(!app.requestSingleInstanceLock()){app.exit(0);return;}
 if(!args.includes("--from-browser")&&explicitQuit.marked(root))explicitQuit.clear(root);
 registerPreviewScheme(protocol);
 let owner,client,runtime,dialogs,dispose,win,poll,closing=false,shutdown=false,tick,stage="connect",quitOwner=false;
 const resources=process.resourcesPath,fullMarker=path.join(root,"engine-owner-v1");
 let full=normal||args.includes("--full-owner");
 if(fsSync.existsSync(fullMarker)){
  if(!fsSync.lstatSync(fullMarker).isFile()||fsSync.lstatSync(fullMarker).isSymbolicLink()||fsSync.readFileSync(fullMarker,"utf8")!=="Downbound full-feature engine owner v1\n")throw Error("Invalid engine mode marker.");
  full=true;
 }else if(full){
  if(fsSync.existsSync(path.join(root,"background-connection.json"))||fsSync.existsSync(path.join(root,"owner","supervisor-owner.lock")))throw Error("Stop the prior owner before changing engine mode.");
  fsSync.writeFileSync(fullMarker,"Downbound full-feature engine owner v1\n",{flag:"wx"});
 }
 const send=(channel,value)=>{if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send(channel,value);};
 async function stop(){
  if(closing)return;closing=true;clearTimeout(poll);dispose?.();dialogs?.close();
  const trace=async stage=>{if(process.env.QA_CANDIDATE_NO_MODAL==="1")await fs.writeFile(path.join(root,"shutdown-stage.json"),JSON.stringify({stage,pid:process.pid})).catch(()=>{});};await trace("start");let code=0;
  try{await tick;if(full&&!quitOwner&&runtime&&!explicitQuit.marked(root)){const settings=await runtime.compatibility.invoke("settings:get-all");quitOwner=settings.closeToTray===false;}await trace("runtime");await runtime?.close();}catch{code=1;}
  await trace("client");if(full&&quitOwner&&client&&!explicitQuit.marked(root)){try{await client.request("background.quit");}catch{code=1;}}try{await client?.close();}catch{code=1;}try{await owner?.close();}catch{code=1;}
  await trace("exit");shutdown=true;
  app.exit(code);
 }
 app.on("before-quit",e=>{if(!shutdown){e.preventDefault();void stop();}});
 app.on("window-all-closed",()=>app.quit());
 const reveal=()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();if(!win.isFocused())win.flashFrame(true);}};
 app.on("second-instance",reveal);
 app.whenReady().then(async()=>{
  if(args.includes("--supervisor-background"))client=await require("./background-client").connect(root,resources,{full});
  else{owner=launchOwner(root,resources);await owner.ready;client=createClient(owner.child,{timeoutMs:5000});}
  stage="runtime";const target=path.join(app.getAppPath(),"dist-renderer","index.html");
  dialogs=createDesktopDialogs({dialog,mainWindow:()=>win,defaultFolder:path.join(root,"downloads")});
  runtime=await createDesktopRuntime({request:client.request,compatibility:args.includes("--supervisor-background"),fullCompatibility:full,dialogs,readApprovedMetadata:dialogs.readApprovedMetadata,preview:installDesktopPreview(protocol),fileShell:{shell,dialog,mainWindow:()=>win},heartbeatMs:0,onRows:rows=>send("downloads:changed",rows)});
  stage="window";win=new BrowserWindow({width:1320,height:860,minWidth:760,minHeight:560,show:false,frame:false,title:"Downbound — Supervisor Candidate",backgroundColor:"#101418",autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,"../preload.js"),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  if(normal)win.setTitle("Downbound");Menu.setApplicationMenu(null);installRendererSecurity(win.webContents,pathToFileURL(target).href);
  const settings={...defaults(path.join(root,"downloads")),firstRunCompleted:true,welcomeCompleted:true,clipboardMonitoring:false,notifications:false,completionSound:false};
  let updater=null;
  if(full&&normal&&fsSync.existsSync(path.join(resources,"downbound-github-updates")))updater=require("../auto-updater").configureLazyAutoUpdater({mainWindow:()=>win,currentVersion:app.getVersion(),fetchAsset:require("electron").net.fetch.bind(require("electron").net),openRelease:url=>shell.openExternal(url)});
  stage="ipc";dispose=registerSupervisorIpc({ipcMain,mainWindow:()=>win,runtime,dialogs,bootstrap:()=>({version:require("../../../package.json").version,platform:process.platform,desktop:true,settings,pendingRequests:[],tools:{available:false},installMediaToolsOnLaunch:args.includes("--install-media-tools"),capabilities:{login:false,scheduledWake:false,dialogs:true,updates:false},update:{status:"unavailable"}}),localHandlers:{"clipboard:read-text":()=>clipboard.readText(),"app:window-state":()=>({maximized:win.isMaximized()}),"app:quit":()=>{quitOwner=true;app.quit();return true;},"download-tags:list":()=>[],"updates:get-state":()=>updater?.getState()||{status:"unavailable"},"updates:check":()=>updater?.check(),"updates:download":()=>updater?.download(),"updates:install":async()=>{if(!updater)return;await client.request("background.stop");return updater.install();}}});
  win.on("maximize",()=>send("window:state",{maximized:true}));win.on("unmaximize",()=>send("window:state",{maximized:false}));
  let previous=full?new Set():new Set((await runtime.review.list()).rows.map(r=>r.id)),cursor=full?(await runtime.compatibility.invoke("owner:events",Number.MAX_SAFE_INTEGER)).cursor:0;
  stage="renderer";await win.loadFile(target);win.show();
  const schedule=()=>{if(!closing)poll=setTimeout(()=>{tick=(async()=>{if(full){const page=await runtime.compatibility.invoke("owner:events",cursor);cursor=page.cursor;if(page.gap)await runtime.refresh();for(const e of page.events){if(e.channel==="owner:activate")reveal();else send(e.channel,e.value);}return;}
    await runtime.refresh();const status=await runtime.browser.status();send("browser:changed",status);const r=await runtime.review.list();for(const row of r.rows)if(!previous.has(row.id))send("browser:request",row);previous=new Set(r.rows.map(row=>row.id));})().then(schedule,()=>{if(!closing){if(!explicitQuit.marked(root))dialog.showErrorBox("Downbound","The background connection was interrupted. Close and reopen Downbound.");void stop();}});},750);};
  schedule();
 }).catch(async e=>{const summary={stage,code:e?.code||"STARTUP_ERROR",name:e?.name||"Error"};await fs.writeFile(path.join(root,"startup-error.json"),JSON.stringify(summary)).catch(()=>{});console.error("Candidate startup failed",JSON.stringify(summary));if(process.env.QA_CANDIDATE_NO_MODAL!=="1")dialog.showErrorBox("Downbound candidate","The isolated supervisor could not start. Check the candidate directory and ownership lock.");void stop();});
}
module.exports={start,candidateRoot};