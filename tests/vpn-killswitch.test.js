"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),fsp=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),{spawnSync}=require("node:child_process");
const {VpnKillSwitchService}=require("../src/main/network/VpnKillSwitchService");
test("VPN service validates the helper, adapter ID and UAC cancellation without mutating filters",async t=>{
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),"downbound-vpn-service-"));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
 const helper=path.join(dir,"Downbound.NetworkGuard.exe");await fsp.writeFile(helper,"fixture");
 const calls=[],userData=path.join(dir,"profile");
 const run=async(file,args)=>{calls.push({file,args});if(args[0]==="--list")return{stdout:JSON.stringify({available:true,adapters:[{name:"WireGuard",guid:"{2B276DBD-5AAE-41FF-86FC-2CD6FA5217A4}",luid:"123",isUp:true}]})};if(args[0]==="--status")return{stdout:JSON.stringify({available:true,enabled:false,complete:false,filterCount:0,expectedFilterCount:20,interfaceLuid:"0"})};return{stdout:JSON.stringify({ok:true})}};
 const service=new VpnKillSwitchService({binPath:dir,userDataPath:userData,isPackaged:true,platform:"win32",run});
 assert.equal((await service.listInterfaces())[0].name,"WireGuard");
 assert.equal((await service.status()).available,true);
 await assert.rejects(service.enable("0"),/Invalid VPN adapter/);
 assert.deepEqual(await service.enable("123"),{ok:true});
 assert.deepEqual(await service.disable(),{ok:true});
 assert.deepEqual(calls.map(x=>x.args[0]),["--list","--status","--enable","--disable"]);
 assert.deepEqual(calls[2].args,["--enable","123",userData]);
 const cancelled=new VpnKillSwitchService({binPath:dir,userDataPath:userData,isPackaged:true,platform:"win32",run:async()=>{const e=Error("cancelled");e.code=1223;throw e}});
 await assert.rejects(cancelled.enable("123"),/Administrator approval was cancelled/);
 const dev=new VpnKillSwitchService({binPath:dir,userDataPath:userData,isPackaged:false,platform:"win32",run});
 await assert.rejects(dev.enable("123"),/installed Windows application/);
});
test("native WFP helper enumerates real adapters and builds a deterministic packaged filter plan", {skip:process.platform!=="win32"||!fs.existsSync(path.resolve("bin/Downbound.NetworkGuard.exe"))}, async t=>{
 const helper=path.resolve("bin/Downbound.NetworkGuard.exe");
 const list=spawnSync(helper,["--list"],{encoding:"utf8",windowsHide:true,timeout:10000});
 assert.equal(list.status,0,list.stderr);const parsed=JSON.parse(list.stdout);
 assert.equal(parsed.available,true);assert.ok(Array.isArray(parsed.adapters));
 for(const adapter of parsed.adapters){assert.match(adapter.luid,/^[1-9][0-9]{0,19}$/);assert.match(adapter.guid,/^\{[0-9A-F-]{36}\}$/i);assert.equal(typeof adapter.isUp,"boolean")}
 const root=await fsp.mkdtemp(path.join(os.tmpdir(),"downbound-vpn-plan-"));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
 const bin=path.join(root,"resources","bin"),userData=path.join(root,"profile");
 await fsp.mkdir(bin,{recursive:true});await fsp.mkdir(path.join(userData,"tools"),{recursive:true});
 await fsp.copyFile(helper,path.join(bin,"Downbound.NetworkGuard.exe"));
 for(const file of [path.join(root,"Downbound.exe"),path.join(bin,"ffmpeg.exe"),path.join(bin,"ffprobe.exe"),path.join(bin,"yt-dlp.exe"),path.join(userData,"tools","yt-dlp.exe")])await fsp.writeFile(file,"fixture");
 const plan=spawnSync(path.join(bin,"Downbound.NetworkGuard.exe"),["--plan","123",userData],{encoding:"utf8",windowsHide:true,timeout:10000});
 assert.equal(plan.status,0,plan.stderr);const p=JSON.parse(plan.stdout);
 assert.equal(p.persistent,true);assert.equal(p.loopbackExempt,true);assert.equal(p.interfaceLuid,"123");assert.equal(p.apps.length,5);assert.equal(p.filterCount,28);
 const status=spawnSync(path.join(bin,"Downbound.NetworkGuard.exe"),["--status",userData],{encoding:"utf8",windowsHide:true,timeout:10000});
 assert.equal(status.status,0,status.stderr);const st=JSON.parse(status.stdout);assert.equal(typeof st.available,"boolean");
});


test("native exact filter verifier rejects wrong identities, interface, direction, action and DNS conditions without installing filters",{skip:process.platform!=="win32"||!fs.existsSync(path.resolve("bin/Downbound.NetworkGuard.exe"))},()=>{
 const r=spawnSync(path.resolve("bin/Downbound.NetworkGuard.exe"),["--verify-self-test"],{encoding:"utf8",windowsHide:true,timeout:10000});
 assert.equal(r.status,0,r.stderr);const result=JSON.parse(r.stdout);assert.equal(result.ok,true);assert.equal(result.mutatedFilters,false);assert.equal(result.cases,18);
});