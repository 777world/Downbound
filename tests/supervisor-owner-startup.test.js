"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {temporary}=require("./helpers"),{startIsolatedOwner,MARKER,LOCK}=require("../src/main/supervisor/owner-startup"),{assertDesktopProfile}=require("../src/main/settings/profile-path");
test("reserved supervisor profiles cannot be opened by ordinary desktop, exclusive lock survives failed close",async t=>{
 const root=await temporary(t),profile=path.join(root,"owner"),ordinary=path.join(root,"ordinary");await fs.mkdir(ordinary);
 let starts=0,closes=0,failed=false;
 const config={profile,downloadPath:root,binPath:root,extensionPath:root,createServices:async()=>{starts++;return{close:async()=>{closes++;if(failed)throw Error("shutdown failed");}};},createRuntime:async()=>({close:async()=>{}})};
 await assert.rejects(startIsolatedOwner({...config,profile:ordinary}),/not a reserved/);assert.equal(starts,0);
 const first=await startIsolatedOwner(config);assert.throws(()=>assertDesktopProfile(profile),{code:"SUPERVISOR_PROFILE_RESERVED"});
 await assert.rejects(startIsolatedOwner(config),/already locked/);assert.equal(starts,1);
 const close=first.close();assert.equal(first.close(),close);await close;assert.equal(closes,1);
 await assert.rejects(fs.stat(path.join(profile,LOCK)),{code:"ENOENT"});
 const second=await startIsolatedOwner(config);failed=true;await assert.rejects(second.close(),/shutdown failed/);
 assert.equal(await fs.readFile(path.join(profile,LOCK),"utf8"),String(process.pid));await assert.rejects(startIsolatedOwner(config),/already locked/);
});
test("uncertain service initialization retains the lock and prevents automatic recovery",async t=>{
 const root=await temporary(t),profile=path.join(root,"owner"),config={profile,downloadPath:root,binPath:root,extensionPath:root,createServices:async()=>{throw Error("initialization failed");}};
 await assert.rejects(startIsolatedOwner(config),/initialization failed/);assert.equal(await fs.readFile(path.join(profile,LOCK),"utf8"),String(process.pid));
 await assert.rejects(startIsolatedOwner(config),/already locked/);assert.throws(()=>assertDesktopProfile(profile),{code:"SUPERVISOR_PROFILE_RESERVED"});
});