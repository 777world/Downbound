"use strict";
const fs=require("node:fs"),path=require("node:path");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const exact=(v,k)=>v!==null&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const local=x=>typeof x==="string"&&x.length<=1024&&path.isAbsolute(x)&&!x.includes("\0")&&(process.platform!=="win32"||/^[a-z]:[\\/]/i.test(x)&&!x.slice(2).includes(":"));
function validRequest(op,a){
 if(op!=="destinations.torrent"&&op!=="destinations.queue")return false;
 return exact(a,op==="destinations.queue"?["folder","queueId"]:["folder"])&&local(a.folder)&&(op!=="destinations.queue"||uuid(a.queueId));
}
function validResult(op,r){return ["destinations.torrent","destinations.queue"].includes(op)&&exact(r,["grant"])&&uuid(r.grant);}
function createDestinationBroker({approveTorrentDestination,approveQueueDestination}){
 return {handle({op,args}){
  const {SupervisorError}=require("./protocol");
  if(!validRequest(op,args))throw new SupervisorError("INVALID_REQUEST");
  // Authenticated desktop main only. Never dispatch this operation from renderer IPC.
  let folder;try{
   folder=fs.realpathSync.native(args.folder);const stat=fs.lstatSync(args.folder);
   if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(args.folder,folder)!=="")throw Error("Changed folder");
  }catch{throw new SupervisorError("NOT_FOUND");}
  const grant=op==="destinations.torrent"?approveTorrentDestination(folder):approveQueueDestination(args.queueId,folder);
  return{grant};
 }};
}
module.exports={validRequest,validResult,createDestinationBroker};