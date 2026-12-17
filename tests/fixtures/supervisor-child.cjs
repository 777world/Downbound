"use strict";
const path=require("node:path");
const {serve}=require("../../src/main/supervisor/channel");
const {createReadModel}=require("../../src/main/supervisor/read-model");
const {createServices}=require("../../src/main/services");
(async()=>{
 if(!process.connected)throw Error("An inherited test IPC channel is required");
 const root=path.resolve(process.argv[2]);
 const services=await createServices({userDataPath:path.join(root,"profile"),downloadPath:path.join(root,"out"),binPath:path.resolve("bin"),extensionPath:path.resolve("dist-extension"),port:0});
 let server;
 process.once("disconnect",async()=>{server?.close();try{await services.close();process.exitCode=0;}catch{process.exitCode=1;}});
 try{
  const id=await services.manager.addDownload({url:process.argv[3],startImmediately:true});
  server=serve(process,createReadModel(services.manager));
  process.send({ready:true,id},error=>{if(error&&process.connected)process.disconnect();});
 }catch(error){if(process.connected)process.disconnect();process.exitCode=1;}
})().catch(()=>{process.exitCode=1;if(process.connected)process.disconnect();});
