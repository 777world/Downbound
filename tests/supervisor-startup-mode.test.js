"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{selectStartup}=require("../src/main/supervisor/startup-mode");
test("ordinary packaged Windows startup retains full-feature runtime until parity is verified",()=>{
 const appData=path.resolve("fixture-appdata"),args=["Downbound.exe"];
 const result=selectStartup({platform:"win32",packaged:true,args,appData});
 assert.equal(result.mode,"legacy");assert.deepEqual(result.args,args);assert.deepEqual(args,["Downbound.exe"]);
});
test("maintenance commands and explicit legacy recovery never open background profile",()=>{
 for(const flag of ["--legacy-desktop","--setup-browser-hosts","--unregister-browser-hosts","--self-test","--test-user-data","--scheduled-downloads","--tray-self-test"]){
 const args=["Downbound.exe",flag];assert.equal(selectStartup({platform:"win32",packaged:true,args,appData:path.resolve("fixture")}).mode,"legacy",flag);}
});
test("explicit isolated profiles and unpackaged development keep their existing routing",()=>{
 const args=["Downbound.exe","--supervisor-background",path.resolve("fixture")];assert.equal(selectStartup({platform:"win32",packaged:true,args}).mode,"explicit");
 assert.equal(selectStartup({platform:"win32",packaged:false,args:[]}).mode,"legacy");
 assert.equal(selectStartup({platform:"linux",packaged:true,args:[]}).mode,"legacy");
});

test("release gate accounts for actual registered IPC channels, not optimistic feature names",()=>{
 const fs=require("node:fs"),{auditChannels,readyForDefault}=require("../src/main/supervisor/release-parity"),{createSupervisorHandlers}=require("../src/main/supervisor/desktop-ipc");
 const noop=()=>{},runtime={library:{snapshot:()=>[]},actions:{},jobs:{},intake:{},media:{},torrent:{},queues:{list:noop},rss:{list:noop,add:noop,enable:noop,remove:noop,preview:noop},preferences:{get:noop,set:noop},review:{list:noop,ack:noop},files:{open:noop,reveal:noop,forget:noop},browser:{status:noop}};
 const handlers=createSupervisorHandlers({runtime,bootstrap:noop,localHandlers:{"clipboard:read-text":noop,"app:window-state":noop,"app:quit":noop,"download-tags:list":noop}});
 const report=auditChannels(fs.readFileSync(require.resolve("../src/main/preload.js"),"utf8"),handlers);
 assert.equal(report.ready,false);assert.equal(readyForDefault(),false);
 for(const channel of ["browser:prepare","browser:pairing-key","media:download-captured","media:get-playlist","download:recover","vpn:enable","app:toggle-pulse"])assert.ok(report.missing.includes(channel),channel);
 console.log(JSON.stringify(report));
});

test("local full-owner installer routes normal launch and maintenance to the same reserved root",()=>{
 const appData=path.resolve("fixture-appdata"),opts={platform:"win32",packaged:true,appData,localFull:true};
 const root=path.join(appData,"downbound","background-engine-v1");
 assert.deepEqual(selectStartup({...opts,args:["Downbound.exe"]}),{mode:"background",root,args:["Downbound.exe","--supervisor-background",root]});
 for(const flag of ["--setup-browser-hosts","--unregister-browser-hosts","--stop-background-owner","--scheduled-downloads"])assert.deepEqual(selectStartup({...opts,args:["Downbound.exe",flag]}),{mode:"maintenance",root,args:["Downbound.exe",flag]});
 assert.equal(selectStartup({...opts,args:["Downbound.exe","--legacy-desktop"]}).mode,"legacy");
});
test("full compatibility routes every original preload channel without exposing internal event operation",()=>{
 const fs=require("node:fs"),{auditChannels}=require("../src/main/supervisor/release-parity"),{allChannels}=require("../src/main/supervisor/compatibility"),{createSupervisorHandlers}=require("../src/main/supervisor/desktop-ipc");
 const noop=()=>{},runtime={library:{snapshot:()=>[]},actions:{},jobs:{},intake:{},media:{},torrent:{},queues:{list:noop},rss:{list:noop,add:noop,enable:noop,remove:noop,preview:noop},preferences:{get:noop,set:noop},review:{list:noop,ack:noop},files:{open:noop,reveal:noop,forget:noop},browser:{status:noop},compatibility:{channels:allChannels,invoke:noop}};
 const handlers=createSupervisorHandlers({runtime,bootstrap:noop,localHandlers:{"clipboard:read-text":noop,"app:window-state":noop,"app:quit":noop,"download-tags:list":noop,"updates:get-state":noop,"updates:check":noop,"updates:download":noop,"updates:install":noop}});
 const report=auditChannels(fs.readFileSync(require.resolve("../src/main/preload.js"),"utf8"),handlers);assert.equal(report.required,123);assert.equal(report.wired,123);assert.deepEqual(report.missing,[]);assert.equal(handlers["owner:events"],undefined);assert.equal(report.ready,false);
 console.log(JSON.stringify({required:report.required,wired:report.wired,missing:report.missing}));
});