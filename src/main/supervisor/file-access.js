"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto"),{project}=require("./unified-library"),{isSensitiveHeader}=require("../utils/sensitive-headers");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(x,k)=>x!==null&&typeof x==="object"&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).length===k.length&&k.every(v=>Object.hasOwn(x,v));
const localPath=x=>typeof x==="string"&&x.length<=1024&&path.isAbsolute(x)&&!x.includes("\0")&&(process.platform!=="win32"||/^[a-z]:[\\/]/i.test(x)&&!x.slice(2).includes(":"));
function inside(root,child){const relative=path.relative(root,child);return !!relative&&relative!==".."&&!relative.startsWith(".."+path.sep)&&!path.isAbsolute(relative);}
async function verifyDirectory(folder){
 if(!localPath(folder))throw Error("Invalid local folder.");
 const real=await fs.realpath(folder),stat=await fs.lstat(folder,{bigint:true});
 if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(folder,real)!=="")throw Error("Choose a regular local folder.");
 return {folder:real,dev:String(stat.dev),ino:String(stat.ino)};
}
async function verifyOutput(item){
 if(!localPath(item.savePath)||!localPath(item.filePath)||!inside(item.savePath,item.filePath))throw Error("Output unavailable.");
 const root=await verifyDirectory(item.savePath),file=await fs.realpath(item.filePath),stat=await fs.lstat(item.filePath,{bigint:true});
 if(!inside(root.folder,file)||path.relative(item.filePath,file)!==""||stat.isSymbolicLink()||!stat.isFile())throw Error("Output unavailable.");
 return {file,dev:String(stat.dev),ino:String(stat.ino)};
}
function validRequest(op,a){
 if(op==="files.info")return exact(a,[]);
 if(op==="files.status")return exact(a,["epoch","commandId"])&&uuid(a.epoch)&&uuid(a.commandId);
 return op==="files.submit"&&exact(a,["epoch","commandId","id","action"])&&uuid(a.epoch)&&uuid(a.commandId)&&uuid(a.id)&&["locate","forget"].includes(a.action);
}
function validResult(op,r){
 if(op==="files.info")return exact(r,["epoch"])&&uuid(r.epoch);
 if(!["files.submit","files.status"].includes(op)||!exact(r,["epoch","commandId","id","action","state","value"])||!uuid(r.epoch)||!uuid(r.commandId)||!uuid(r.id)||!["locate","forget"].includes(r.action)||!["pending","applied","rejected","uncertain"].includes(r.state))return false;
 return r.state!=="applied"?r.value===null:r.action==="forget"?r.value===true:exact(r.value,["file","dev","ino"])&&localPath(r.value.file)&&[r.value.dev,r.value.ino].every(n=>typeof n==="string"&&/^(0|[1-9][0-9]{0,19})$/.test(n)&&BigInt(n)<=18446744073709551615n);
}
function matches(op,r,a){return !a.epoch||r.epoch===a.epoch&&r.commandId===a.commandId&&(!a.id||r.id===a.id&&r.action===a.action);}
function createFileAccess(manager){
 const {SupervisorError}=require("./protocol"),epoch=randomUUID(),ledger=new Map();let active=null,closed=false;
 const fail=code=>{throw new SupervisorError(code);};
 const receipt=e=>({epoch,commandId:e.commandId,id:e.id,action:e.action,state:e.state,value:e.value});
 const eligible=i=>project(i,manager)&&!Object.keys(i.headers||{}).some(isSensitiveHeader)&&!manager.cookieJars?.has(i.id)&&!manager.rememberedSessions?.has(i.id);
 function handle({op,args}){
  if(!validRequest(op,args))fail("INVALID_REQUEST");if(closed)fail("UNAVAILABLE");
  if(op==="files.info")return{epoch};
  if(args.epoch!==epoch)fail("NOT_FOUND");
  const old=ledger.get(args.commandId);
  if(op==="files.status"){if(!old)fail("NOT_FOUND");return receipt(old);}
  if(old){if(old.id!==args.id||old.action!==args.action)fail("INVALID_REQUEST");return receipt(old);}
  if(active||ledger.size>=1024)fail("BUSY");
  const item=manager.items.get(args.id),allowed=()=>manager.items.get(args.id)===item&&eligible(item)&&(args.action==="locate"?item.status==="completed"&&item.kind!=="torrent":["completed","cancelled"].includes(item.status))&&!manager.running?.has(item.id);
  if(!allowed())fail("NOT_FOUND");
  const e={id:args.id,commandId:args.commandId,action:args.action,state:"pending",value:null};ledger.set(e.commandId,e);
  active=Promise.resolve().then(async()=>{
   if(!allowed()){e.state="rejected";return;}
   try{
    if(e.action==="locate"){const v=await verifyOutput(item);if(!allowed()){e.state="rejected";return;}e.value=v;}
    else{if(await manager.remove(item.id,false)!==true||manager.items.has(item.id))throw Error("Removal unconfirmed.");e.value=true;}
    e.state="applied";
   }catch{e.state="uncertain";e.value=null;}
  }).finally(()=>{active=null;});
  return receipt(e);
 }
 return{handle,async close(){closed=true;await active;ledger.clear();}};
}
function createDesktopFileAccess({request,shell,dialog,mainWindow,refresh=async()=>{}}){
 let tail=Promise.resolve(),closed=false;
 function serial(fn){const task=tail.then(()=>{if(closed)throw Error("File action unavailable.");return fn();});tail=task.catch(()=>{});return task;}
 async function submit(action,id){
  if(!uuid(id))throw Error("Invalid transfer ID.");
  const {epoch}=await request("files.info",{}),args={epoch,commandId:randomUUID(),id,action},status={epoch,commandId:args.commandId};let r;
  const deadline=Date.now()+12000;
  try{r=await request("files.submit",args);}catch(e){if(["INVALID_REQUEST","NOT_FOUND","BUSY"].includes(e.code))throw Error("File action unavailable.");}
  while(!r||r.state==="pending"){
   if(Date.now()>=deadline)throw Error("File action outcome uncertain.");
   try{r=await request("files.status",status);}catch(e){if(e.code==="NOT_FOUND")throw Error("File action outcome uncertain.");}
   if(!r||r.state==="pending")await new Promise(resolve=>setTimeout(resolve,50));
  }
  if(!validResult("files.status",r)||!matches("files.submit",r,args)||r.state!=="applied")throw Error("File action unavailable or outcome uncertain.");
  return r.value;
 }
 async function open(id,reveal){
  if(!shell||!dialog||!mainWindow)throw Error("Desktop shell unavailable.");
  const v=await submit("locate",id);
  if(!reveal){
   // Confirm every file type: associations may execute files with unexpected extensions.
   const answer=await dialog.showMessageBox(mainWindow(),{type:"warning",title:"Open downloaded file?",message:"Only open files you trust.",detail:path.basename(v.file),buttons:["Cancel","Open file"],defaultId:0,cancelId:0});
   if(answer.response!==1)return{opened:false};
  }
  const current=await fs.lstat(v.file,{bigint:true}).catch(()=>null);
  if(!current?.isFile()||current.isSymbolicLink()||String(current.dev)!==v.dev||String(current.ino)!==v.ino||path.relative(v.file,await fs.realpath(v.file))!=="")throw Error("Downloaded file changed.");
  if(reveal)shell.showItemInFolder(v.file);else if(await shell.openPath(v.file))throw Error("Could not open downloaded file.");
  return{opened:true};
 }
 return{open:id=>serial(()=>open(id,false)),reveal:id=>serial(()=>open(id,true)),forget:id=>serial(async()=>{const r=await submit("forget",id);await refresh();return r;}),async close(){closed=true;await tail;}};
}
module.exports={verifyDirectory,verifyOutput,validRequest,validResult,matches,createFileAccess,createDesktopFileAccess};