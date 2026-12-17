"use strict";
const {app,BrowserWindow}=require("electron"),fs=require("node:fs"),path=require("node:path"),{spawnSync}=require("node:child_process");
const {createProvider}=require("./dpapi-provider.cjs");
const {parseReply}=require("../../src/main/supervisor/protocol");
const profile=path.resolve(process.argv[2]),report=path.resolve(process.argv[3]),root=path.dirname(report);
app.setPath("userData",profile);
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
app.whenReady().then(async()=>{
 const cfg=JSON.parse(fs.readFileSync(path.join(root,"connection.json"),"utf8"));
 const provider=createProvider(cfg.protection),sealed=fs.readFileSync(path.join(root,"connection.sealed"));
 const clear=await provider.decryptStringAsync(sealed);
 const key=Buffer.from(clear.result,"base64url");
 if(key.length!==32)throw Error("Invalid synthetic key");
 const request={v:1,id:1,op:"transfers.get",args:{id:cfg.transferId}};
 const input=Buffer.concat([frame(key),frame(request)]);
 let result;
 try{
  const child=spawnSync(cfg.dotnet,[cfg.pipeDll,"client",cfg.pipeName,String(cfg.pipePid),"request"],{input,timeout:8000,maxBuffer:16384,windowsHide:true});
  if(child.status!==0||child.error||child.stdout.length<5||child.stdout.readUInt32LE(0)!==child.stdout.length-4)throw Error("Pipe query failed");
  result=parseReply(JSON.parse(child.stdout.subarray(4).toString("utf8")),request);
 }finally{input.fill(0);key.fill(0);}
 const win=new BrowserWindow({show:false,width:400,height:250,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 await win.loadURL("data:text/html;charset=utf-8,%3Ctitle%3EDownbound%20integrated%20test%3C%2Ftitle%3E");
 fs.writeFileSync(report,JSON.stringify({pid:process.pid,ready:true,pipePid:cfg.pipePid,ownerPid:cfg.ownerPid,transfer:result}),{flag:"wx"});
 setTimeout(()=>app.quit(),800);
}).catch(()=>app.exit(1));
setTimeout(()=>app.exit(2),15000).unref();
