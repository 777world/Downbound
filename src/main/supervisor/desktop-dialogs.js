"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{MAX_BYTES}=require("./torrent-admission-wire");
// Only the actual native picker may stage metadata. Renderer paths are not read.
function createDesktopDialogs({dialog,mainWindow,now=Date.now,defaultFolder}){
 let selected=null,active=false,closed=false,timer;const folders=new Map();
 function clear(){clearTimeout(timer);selected?.bytes.fill(0);selected=null;}
 async function selectTorrent(){
  if(closed||active)throw Error("File picker unavailable.");
  active=true;clear();
  try{
   const choice=await dialog.showOpenDialog(mainWindow(),{properties:["openFile"],filters:[{name:"BitTorrent files",extensions:["torrent"]}]});
   if(closed||choice.canceled)return null;
   if(choice.filePaths?.length!==1)throw Error("Select one torrent file.");
   const file=choice.filePaths[0];
   if(typeof file!=="string"||!path.isAbsolute(file)||path.extname(file).toLowerCase()!==".torrent")throw Error("Choose a valid torrent file.");
   const info=await fs.lstat(file);
   if(!info.isFile()||info.isSymbolicLink()||info.size<1||info.size>MAX_BYTES)throw Error("Invalid torrent metadata.");
   const handle=await fs.open(file,"r");let bytes;
   try{
    const st=await handle.stat();
    if(!st.isFile()||st.dev!==info.dev||st.ino!==info.ino||st.size!==info.size)throw Error("Selected file changed.");
    bytes=Buffer.alloc(st.size);
    let bytesRead=0;while(bytesRead<bytes.length){const r=await handle.read(bytes,bytesRead,bytes.length-bytesRead,bytesRead);if(!r.bytesRead)break;bytesRead+=r.bytesRead;}
    const extra=await handle.read(Buffer.alloc(1),0,1,bytes.length);
    const after=await handle.stat();
    if(bytesRead!==bytes.length||extra.bytesRead||after.size!==st.size||after.mtimeMs!==st.mtimeMs)throw Error("Selected file changed.");
   }catch(e){bytes?.fill(0);throw e;}finally{await handle.close();}
   if(closed){bytes.fill(0);return null;}
   selected={file,bytes,expires:now()+120000};timer=setTimeout(clear,120000);timer.unref?.();
   return file;
  }catch{clear();throw Error("Could not read the selected torrent file.");}
  finally{active=false;}
 }
 async function readApprovedMetadata(file){
  if(closed||!selected||selected.expires<=now()||file!==selected.file){if(selected?.expires<=now())clear();throw Error("Select the torrent using the native file picker.");}
  const bytes=Buffer.from(selected.bytes);clear();return bytes;
 }
 async function selectFolder(){
  if(closed||active)throw Error("Folder picker unavailable.");
  active=true;
  try{
   const result=await dialog.showOpenDialog(mainWindow(),{...(defaultFolder?{defaultPath:defaultFolder}:{}),properties:["openDirectory","createDirectory"]});
   if(closed||result.canceled)return null;
   const folder=result.filePaths?.[0];
   if(result.filePaths?.length!==1||typeof folder!=="string"||!path.isAbsolute(folder)||!(await fs.stat(folder)).isDirectory())throw Error("Choose a valid folder.");
   for(const [key,expiry] of folders)if(expiry.expires<=now())folders.delete(key);
   if(folders.size>=16)folders.delete(folders.keys().next().value);
   const identity=await require("./file-access").verifyDirectory(folder);folders.set(folder,{identity,expires:now()+120000});return folder;
  }finally{active=false;}
 }
 async function freeSpace(folder){
  if(closed||typeof folder!=="string"||!path.isAbsolute(folder)||(folder!==defaultFolder&&!(folders.get(folder)?.expires>now())))throw Error("Choose a folder using the native picker.");
  try{const s=await fs.statfs(folder);return Number(s.bavail)*Number(s.bsize);}catch{throw Error("Destination storage is unavailable.");}
 }
 async function consumeFolder(folder){
  const grant=folders.get(folder);if(closed||!grant||grant.expires<=now())throw Error("Choose a folder using the native picker.");
  folders.delete(folder);
  const identity=await require("./file-access").verifyDirectory(folder);
  if(identity.dev!==grant.identity.dev||identity.ino!==grant.identity.ino||identity.folder!==grant.identity.folder)throw Error("Selected folder changed.");
  return identity.folder;
 }
 return{selectTorrent,readApprovedMetadata,selectFolder,freeSpace,consumeFolder,close(){closed=true;clear();folders.clear();}};
}
module.exports={createDesktopDialogs};