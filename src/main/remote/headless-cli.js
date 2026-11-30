"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
const {startHeadless}=require("./HeadlessRuntime");
async function run(configPath,resourcesPath=process.resourcesPath){
 if(!path.isAbsolute(configPath||""))throw Error("Supply an absolute path to a headless configuration file.");
 const raw=await fs.readFile(configPath);
 if(raw.length>16384)throw Error("Headless configuration too large.");
 const cfg=JSON.parse(raw.toString("utf8").replace(/^\uFEFF/,""));
 if(!cfg||Object.keys(cfg).some(k=>!["profile","downloadPath","keyFile","certFile","tokenFile","port","lan"].includes(k)))throw Error("Invalid headless configuration.");
 if(![cfg.profile,cfg.downloadPath,cfg.keyFile,cfg.certFile,cfg.tokenFile].every(v=>typeof v==="string"&&path.isAbsolute(v)))throw Error("Headless configuration requires absolute paths.");
 if(cfg.port!==undefined&&(!Number.isInteger(cfg.port)||cfg.port<0||cfg.port>65535))throw Error("Invalid control port.");
 const [key,cert,tokenRaw]=await Promise.all([fs.readFile(cfg.keyFile),fs.readFile(cfg.certFile),fs.readFile(cfg.tokenFile,"utf8")]);
 const runtime=await startHeadless({profile:cfg.profile,downloadPath:cfg.downloadPath,key,cert,token:tokenRaw.trim(),port:cfg.port??0,lan:cfg.lan??null,binPath:resourcesPath?path.join(resourcesPath,"bin"):path.resolve(__dirname,"../../../bin"),extensionPath:resourcesPath?path.join(resourcesPath,"extension"):path.resolve(__dirname,"../../../dist-extension")});
 let stopping=false;
 const stop=async()=>{if(stopping)return;stopping=true;try{await runtime.close();process.exitCode=0}catch{process.exitCode=1}finally{process.stdin.pause();if(process.connected)process.disconnect()}};
 process.once("SIGINT",stop);process.once("SIGTERM",stop);
 // Interactive terminal command, never interpreted as a shell command.
 if(process.stdin.isTTY){process.stdin.setEncoding("utf8");process.stdin.on("data",chunk=>{if(chunk.trim()==="stop")void stop()});process.stdin.resume()}
 if(process.connected)process.on("message",m=>{if(m?.type==="stop")void stop()});
 console.log(JSON.stringify({ready:true,...runtime.address}));
 return runtime;
}
if(require.main===module)run(process.argv[2]).catch(()=>{console.error("Headless startup failed. Check the configuration, TLS files and dedicated profile lock.");process.exitCode=1});
module.exports={run};
