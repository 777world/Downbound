"use strict";
const path=require("node:path"),{startIsolatedOwner}=require("./owner-startup"),{serve}=require("./channel");
async function run(root,resources){
 if(!process.connected||typeof process.send!=="function"||!path.isAbsolute(root||"")||!path.isAbsolute(resources||""))throw Error("Inherited candidate startup required.");
 const startup=await startIsolatedOwner({profile:path.join(root,"owner"),downloadPath:path.join(root,"downloads"),binPath:path.join(resources,"bin"),extensionPath:path.join(resources,"extension")});
 const {EventEmitter}=require("node:events"),link=new EventEmitter();link.send=process.send.bind(process);const channel=serve(link,startup.runtime.handle);
 let closing;
 const close=()=>closing??=(async()=>{channel.close();try{await startup.close();process.exitCode=0;}catch{process.exitCode=1;}finally{if(process.connected)process.disconnect();}})();
 process.once("disconnect",()=>void close());
 process.on("message",m=>{if(m?.type==="candidate-stop"&&Object.keys(m).length===1)void close();else link.emit("message",m);});
 // No extra privileged request namespace. Bootstrap is signaled before normal requests.
 process.send({type:"candidate-ready"});
 return {close};
}
module.exports={run};