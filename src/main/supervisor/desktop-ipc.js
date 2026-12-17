"use strict";
const {isTrustedRendererSender}=require("../renderer-security");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const bad=()=>Error("Unsupported action or invalid options in the isolated background candidate.");
function object(x,keys){if(!x||Object.getPrototypeOf(x)!==Object.prototype||Object.keys(x).some(k=>!keys.includes(k)))throw bad();return x;}
function oneId(id){if(!uuid(id))throw bad();return id;}
function createSupervisorHandlers({runtime,dialogs,bootstrap,localHandlers={}}){
 const {actions,jobs,intake,media,torrent,queues,rss,library}=runtime;
 const change=async fn=>{const value=await fn();await runtime.refresh();return value;};
 function bulk(kind,options={}){
  object(options,["ids","kind"]);
  const filter=options.kind??"all";if(!["all","file","media","torrent"].includes(filter))throw bad();
  if(options.ids!==undefined&&(!Array.isArray(options.ids)||options.ids.length>64||!options.ids.every(uuid)||new Set(options.ids).size!==options.ids.length))throw bad();
  const selected=options.ids?new Set(options.ids):null;
  const rows=library.snapshot().filter(r=>(!selected||selected.has(r.id))&&(filter==="all"||r.kind===filter));
  if(selected&&rows.length!==selected.size)throw bad();
  const ids=rows.filter(r=>kind==="pause"?["queued","connecting","downloading","retrying","processing"].includes(r.status)&&r.stage!=="seeding":r.status==="paused").map(r=>r.id);
  if(ids.length>64)throw Error("Select at most 64 eligible transfers.");
  if(!ids.length)return{count:0,total:0,failed:0};
  return actions[kind==="pause"?"pauseMany":"resumeMany"](ids);
 }
 const getSettings=async()=>({...((await bootstrap()).settings),...(runtime.preferences?await runtime.preferences.get():{})});
 const handlers={
  "app:bootstrap":async()=>{const base=await bootstrap();return {...base,...(runtime.browser?{bridge:await runtime.browser.status()}:{}),downloads:runtime.compatibility?await runtime.compatibility.invoke("download:get-all"):library.snapshot(),...(runtime.review?{pendingRequests:(await runtime.review.list()).rows}:{}),settings:{...base.settings,...(runtime.preferences?await runtime.preferences.get():{})}};},
  "download:get-all":()=>library.snapshot(),
  "download:add":options=>jobs.add(options),
  "download:add-torrent":options=>intake.add(options),
  "torrent:inspect":options=>intake.inspect(options),
  "torrent:finish-seeding":id=>actions.finishSeeding(oneId(id)),
  "torrent:piece-map":id=>torrent.pieces(oneId(id)),
  "download:pause":async id=>(await actions.pause(oneId(id))).paused,
  "download:pause-undoable":id=>actions.pause(oneId(id)),
  "download:undo-pause":token=>actions.undo(oneId(token)),
  "download:resume":id=>actions.resume(oneId(id)),
  "download:cancel":id=>actions.cancel(oneId(id)),
  "download:retry":id=>actions.retry(oneId(id)),
  "download:pause-all":options=>bulk("pause",options),
  "download:resume-all":options=>bulk("resume",options),
  "media:get-formats":(url,requestId)=>media.analyze(url,requestId),
  "media:cancel-analysis":id=>media.cancel(id),
  "media:download":options=>change(()=>media.download(options)),
  "media:download-clips":options=>change(()=>media.downloadClips(options)),
  "media:download-subtitle":options=>change(()=>media.downloadSubtitle(options)),
  "download-queues:list":queues.list,
  "download-queues:create":options=>queues.create(object(options,["name"])),
  "download-queues:rename":options=>queues.rename(object(options,["id","name"])),
  "download-queues:update":options=>change(()=>queues.update(object(options,["id","settings"]))),
  "download-queues:delete":id=>change(()=>queues.delete(id)),
  "download-queues:move":options=>change(()=>queues.move(object(options,["downloadIds","queueId"]))),
  "download-queues:pause":id=>change(()=>queues.pause(id)),
  "download-queues:resume":id=>change(()=>queues.resume(id)),
  "download-queues:start-next":id=>change(()=>queues.startNext(id)),
  "rss:list":rss.list,"rss:add":rss.add,"rss:enable":rss.enable,"rss:remove":rss.remove,"rss:preview":rss.preview,
  "rss:poll":id=>change(()=>rss.poll(oneId(id))),
  "dialog:select-torrent":()=>{if(!dialogs)throw bad();return dialogs.selectTorrent();},
  "dialog:select-folder":()=>{if(!dialogs)throw bad();return dialogs.selectFolder();},
  "storage:free-space":folder=>{if(!dialogs)throw bad();return dialogs.freeSpace(folder);},
  "settings:get-all":getSettings,
  "updates:get-state":async()=>(await bootstrap()).update
 };
 // These are local desktop-only capabilities; no generic fallback to the old
 // services handlers, and no override of remote mutations.
 const local=new Set(["clipboard:read-text","app:window-state","app:quit","browser:bridge-status","download-tags:list","updates:get-state","updates:check","updates:download","updates:install"]);
 if(runtime.preferences)handlers["settings:set"]=async options=>{object(options,["key","value"]);const values=await runtime.preferences.set(options.key,options.value);return {...(await bootstrap()).settings,...values};};
 if(runtime.files){
  handlers["download:open-file"]=id=>runtime.files.open(oneId(id));
  handlers["download:open-folder"]=id=>runtime.files.reveal(oneId(id));
  handlers["download:remove"]=options=>{object(options,["id","deleteFile"]);if(options.deleteFile!==undefined&&options.deleteFile!==false)throw bad();return runtime.files.forget(oneId(options.id));};
 }
 if(runtime.review)handlers["browser:ack-request"]=id=>runtime.review.ack(oneId(id));
 if(runtime.browser){local.delete("browser:bridge-status");handlers["browser:bridge-status"]=runtime.browser.status;}
 for(const [key,fn] of Object.entries(localHandlers)){if(!local.has(key)||typeof fn!=="function")throw bad();handlers[key]=fn;}
 if(runtime.compatibility){
  for(const [channel,[min,max]] of Object.entries(runtime.compatibility.channels)){
   handlers[channel]=(...args)=>{if(args.length<min||args.length>max)throw bad();return runtime.compatibility.invoke(channel,...args);};
  }
 }
 if(runtime.compatibility?.channels["app:bootstrap"]){
  handlers["app:bootstrap"]=async()=>{const data=await runtime.compatibility.invoke("app:bootstrap"),update=await handlers["updates:get-state"]();return{...data,installMediaToolsOnLaunch:(await bootstrap()).installMediaToolsOnLaunch===true,update,capabilities:{...data.capabilities,updates:update?.status!=="unavailable"}};};
 }
 return Object.freeze(handlers);
}
function registerSupervisorIpc({ipcMain,mainWindow,...options}){
 const handlers=createSupervisorHandlers(options),registered=[],listeners=[];let disposed=false;
 try{for(const [channel,fn] of Object.entries(handlers)){
  ipcMain.handle(channel,(event,...args)=>{if(disposed||!isTrustedRendererSender(event,mainWindow()))throw Error("Untrusted IPC sender.");const optionalBulk=channel==="download:pause-all"||channel==="download:resume-all";
  const compatible=options.runtime.compatibility&&Object.hasOwn(options.runtime.compatibility.channels,channel);
  if(!compatible&&args.length!==fn.length&&!(optionalBulk&&(args.length===0||args.length===1)))throw bad();
  return fn(...args);});registered.push(channel);
 }
 if(typeof ipcMain.on==="function")for(const action of ["minimize","maximize","close"]){
  const channel="window:"+action,fn=event=>{const win=mainWindow();if(disposed||!isTrustedRendererSender(event,win))return;if(action==="maximize")win.isMaximized()?win.unmaximize():win.maximize();else win[action]();};
  ipcMain.on(channel,fn);listeners.push([channel,fn]);
 }
 }catch(e){for(const channel of registered)ipcMain.removeHandler(channel);for(const [channel,fn] of listeners)ipcMain.removeListener(channel,fn);throw e;}
 return()=>{if(disposed)return;disposed=true;for(const channel of registered)ipcMain.removeHandler(channel);for(const [channel,fn] of listeners)ipcMain.removeListener(channel,fn);};
}
module.exports={createSupervisorHandlers,registerSupervisorIpc};