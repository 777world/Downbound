"use strict";
const {_electron}=require("playwright"),fs=require("fs/promises"),path=require("path"),os=require("os"),net=require("net"),assert=require("node:assert/strict"),{performance}=require("node:perf_hooks");
const {Database}=require("../src/main/database/database"),{DownloadsRepo}=require("../src/main/database/downloads-repo"),{SettingsRepo}=require("../src/main/database/settings-repo");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function trial(root,mode,count){
 const profile=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-idle-bench-"));let app;
 try {
 const downloads=path.join(profile,"downloads");await fs.mkdir(downloads);
 const db=new Database(profile);await db.initialize();
 try{new SettingsRepo(db).setAll({defaultDownloadPath:downloads,firstRunCompleted:true,welcomeCompleted:true,resumeOnStartup:false,closeToTray:true,startMinimized:false,clipboardMonitoring:false,browserIntegrationEnabled:false,launchAtLogin:false,language:"en",completionSound:false,notifications:false});
 const repo=new DownloadsRepo(db);for(let i=0;i<count;i+=1000)repo.saveProgressBatch(Array.from({length:Math.min(1000,count-i)},(_,j)=>({id:"fixture-"+(i+j),filename:"fixture-"+(i+j)+".bin",url:"https://example.test/file/"+(i+j),savePath:downloads,status:"completed",kind:"file",totalSize:1024,downloadedSize:1024,headers:{Accept:"*/*"},createdAt:new Date(1700000000000+(i+j)*1000).toISOString(),sessionRequired:false,eta:null})));if(count)repo.saveProgressBatch(repo.getAll());
 }finally{db.close();}
 const server=net.createServer();await new Promise(r=>server.listen(0,"127.0.0.1",r));const port=server.address().port;await new Promise(r=>server.close(r));
 const start=performance.now();app=await _electron.launch({executablePath:root,cwd:path.dirname(root),args:["--test-renderer-file","--test-user-data",profile,"--test-browser-port",String(port)],timeout:60000});
 let page;const deadline=Date.now()+30000;while(!page&&Date.now()<deadline){for(const candidate of app.windows()){if(!candidate.isClosed()&&await candidate.locator(".statusbar").isVisible().catch(()=>false)){page=candidate;break;}}if(!page)await sleep(100);}assert(page,"No ready main window");const readyMs=performance.now()-start;
 assert.equal(await page.evaluate(()=>window.downbound.invoke("download:get-all").then(a=>a.length)),count);
 const metrics=()=>app.evaluate(({app})=>app.getAppMetrics().map(m=>({type:m.type,pid:m.pid,workingSetKiB:m.memory.workingSetSize,privateKiB:m.memory.privateBytes,cpuPercent:m.cpu.percentCPUUsage})));
 const sample=async()=>{const m=await metrics();return {processes:m,workingSetMiB:m.reduce((n,v)=>n+(v.workingSetKiB||0),0)/1024,privateMiB:m.reduce((n,v)=>n+(v.privateKiB||0),0)/1024};};
 await sleep(1800);const foreground=await sample();
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
 let gone=false;for(let i=0;i<80;i++){if(!(await metrics()).some(x=>x.type==="Tab")){gone=true;break;}await sleep(100);}assert(gone,"renderer must release to tray");
 await sleep(10000);const tray=await sample();
 const output={mode,count,readyMs,foreground,tray};console.log(JSON.stringify(output));return output;
 }finally{if(app)await app.close();await sleep(1000);for(let i=0;i<5;i++){try{await fs.rm(profile,{recursive:true,force:true});break;}catch(e){if(i===4)throw e;await sleep(500);}}}
}
(async()=>{const [base,candidate,out]=process.argv.slice(2);const rows=[];for(const count of [20000])for(const [mode,root] of [["after",candidate],["before",base],["before",base],["after",candidate]]){rows.push(await trial(root,mode,count));await fs.writeFile(out,JSON.stringify(rows,null,2));}})().catch(e=>{console.error(e);process.exitCode=1});
