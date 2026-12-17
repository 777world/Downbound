"use strict";
const path=require("node:path"),fs=require("node:fs/promises");
const {app,BrowserWindow,ipcMain,screen,nativeTheme,shell,dialog,clipboard,safeStorage,nativeImage,powerMonitor,Notification}=require("electron");
const {createPulseWindow}=require("../pulse/window"),{Logger}=require("../utils/logger");
const {WindowsWakeSchedule,settingKeys}=require("../settings/WindowsWakeSchedule");
const {validateRoot}=require("./background-rendezvous");
function start(root){
 const log=new Logger("BackgroundOwner");let owner,services,closing=false,pulse;
 if(typeof root!=="string"||!path.isAbsolute(root)||root!==path.resolve(root))throw Error("Explicit owner profile required.");
 const marker=require("node:fs");const markerPath=path.join(root,"downbound-candidate-v1");if(!marker.lstatSync(markerPath).isFile()||marker.lstatSync(markerPath).isSymbolicLink()||marker.readFileSync(markerPath,"utf8")!=="Downbound isolated desktop candidate v1\n")throw Error("Reserved profile required.");
 app.setName("Downbound Background Engine");app.setPath("userData",path.join(root,"owner-runtime"));app.setAppUserModelId("com.downbound.background.owner");
 app.disableHardwareAcceleration();
 async function stop(){if(closing)return;closing=true;try{await owner?.close();app.exit(0);}catch{app.exit(1);}}
 app.on("before-quit",e=>{if(!closing){e.preventDefault();void stop();}});
 app.on("window-all-closed",()=>{}); // Pulse and native dialog lifetime is not transfer lifetime.
 app.whenReady().then(async()=>{
  await validateRoot(root);
  const normal=root===require("./production-profile").productionRoot(app.getPath("appData"));
  const wake=normal?new WindowsWakeSchedule({executable:process.execPath}):null;
  owner=await require("./background-owner").run(root,process.resourcesPath,{
   onClosed:()=>{closing=true;app.exit(0);},
   confirmQuit:async()=>{const result=await dialog.showMessageBox({type:"question",title:"Quit Downbound",message:"Stop Downbound and all background transfers?",detail:"Resumable downloads will be saved. Private browser transfers may not be recoverable. Choose Keep running to continue downloading.",buttons:["Keep running","Quit Downbound"],defaultId:0,cancelId:0,noLink:true});return result.response===1;},
   quitBlocked:()=>dialog.showMessageBox({type:"info",title:"Downbound",message:"Downbound could not finish quitting.",detail:"A desktop operation is still being processed. Wait for it to finish, then choose Quit Downbound again.",buttons:["OK"]}),
   startup:{
    serviceOptions:{appPath:process.execPath,isPackaged:true,nativeImage,getFileIcon:app.getFileIcon.bind(app),getSystemIdleTime:()=>powerMonitor.getSystemIdleTime(),port:normal?29615:0,downloadPath:normal?app.getPath("downloads"):path.join(root,"downloads"),mediaToolsUserDataPath:normal?path.dirname(root):undefined,publishDownloadSnapshots:true,logger:log,onBrowserRequest:request=>{if(request?.explicitShow||services?.settings.get("bringToFrontOnCapture")!==false)owner?.show();else if(normal&&Notification.isSupported()){const n=new Notification({title:"Sent to Downbound",body:request?.kind==="media"?"Open Downbound to choose media quality.":"Your download was received.",silent:true});n.on("click",()=>owner?.show());n.show();}},onSettingChange:async(key,value)=>{
     if(wake&&settingKeys.has(key))await wake.configure({...services.settings.getAll(),[key]:value});
     if(normal&&key==="launchAtLogin")app.setLoginItemSettings({openAtLogin:value,path:process.execPath});
    }},
    createCompatibilityDesktop(s){
     services=s;
     const showMainWindow=()=>owner?.show();
     pulse=createPulseWindow({BrowserWindow,ipcMain,screen,nativeTheme,app,manager:s.manager,settings:s.settings,mainWindow:()=>null,showMainWindow,logger:log});
     const ownerWindow={isDestroyed:()=>false,isMaximized:()=>false,webContents:{send:(channel,value)=>s.events.emit("event",channel,value)}};
     // Original dialogs need a real Electron parent or no parent, not the event facade.
     const ownerDialog={showMessageBox:(_win,options)=>dialog.showMessageBox(options),showOpenDialog:(_win,options)=>dialog.showOpenDialog(options),showSaveDialog:(_win,options)=>dialog.showSaveDialog(options)};
     const desktop={app,shell,dialog:ownerDialog,clipboard,mainWindow:()=>ownerWindow,togglePulse:()=>pulse.toggle(),scheduledWake:!!wake,installMediaToolsOnLaunch:false};
     powerMonitor.on("resume",()=>s.manager.pump());
     const {createCompletionBatch}=require("../../shared/completion-batch.mjs"),{completionAlertPolicy}=require("../../shared/completion-alert.mjs"),{translate}=require("../translate");
     let activeNotice;
     const batch=createCompletionBatch(({count,latest})=>{
      const prefs=s.settings.getAll(),alert=completionAlertPolicy({...prefs,rendererReady:false,focused:false,nativeSupported:Notification.isSupported()});
      if(alert.native){activeNotice?.close();const n=new Notification({title:translate(prefs.language,"menu.downloadComplete"),body:count===1?latest:translate(prefs.language,"notifications.completedBatch",{count}),silent:alert.silent,icon:path.resolve(__dirname,"../../../assets/icon.png")});activeNotice=n;n.on("click",showMainWindow);n.show();}
     });
     if(normal)s.events.on("event",(channel,value)=>{if(channel==="download:complete"&&(s.settings.get("notifications")||s.settings.get("completionSound")))batch.add(value.filename||"Download");});
     app.once("before-quit",()=>batch.clear());
     return desktop;
    }
   }
  });
 }).catch(async e=>{await fs.writeFile(path.join(root,"owner-startup-error.json"),JSON.stringify({name:e?.name||"Error",code:e?.code||"STARTUP_ERROR"})).catch(()=>{});await stop();});
}
module.exports={start};