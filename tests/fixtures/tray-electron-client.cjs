"use strict";
const {app,BrowserWindow}=require("electron"),fs=require("node:fs"),path=require("node:path");
const profile=path.resolve(process.argv[2]),report=path.resolve(process.argv[3]);
app.setPath("userData",profile);app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:400,height:250,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 await win.loadURL("data:text/html;charset=utf-8,%3Ctitle%3EDownbound%20isolated%20client%3C%2Ftitle%3E");
 fs.writeFileSync(report,JSON.stringify({pid:process.pid,ready:true}),{flag:"wx"});
 setTimeout(()=>app.quit(),1200);
}).catch(()=>app.exit(1));
setTimeout(()=>app.exit(2),12000).unref();
