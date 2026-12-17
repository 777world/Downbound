"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomBytes}=require("node:crypto");
const {Database}=require("../src/main/database/database");
const {assertDesktopProfile,resolveProfilePath}=require("../src/main/settings/profile-path");
const {startHeadless}=require("../src/main/remote/HeadlessRuntime");
const {temporary,createTestCertificate}=require("./helpers");
const marker="Downbound dedicated headless profile\n";
test("desktop discovery excludes reserved headless profiles, including an explicit preferred profile",async t=>{
 const root=await temporary(t),headless=path.join(root,"headless"),normal=path.join(root,"normal"),preferred=path.join(root,"preferred");
 const identity={version:2,nativeToken:"a".repeat(64),recoveryToken:"b".repeat(64),clientTokens:{}};
 for(const dir of [headless,normal]){const db=new Database(dir);await db.initialize();db.close();await fs.writeFile(path.join(dir,"browser-bridge.json"),JSON.stringify(identity));}
 await fs.writeFile(path.join(headless,"headless-profile-v1"),marker);
 assert.equal(resolveProfilePath(root,preferred),normal);
 assert.throws(()=>resolveProfilePath(root,headless),{code:"HEADLESS_PROFILE_RESERVED"});
 assert.throws(()=>assertDesktopProfile(headless),{code:"HEADLESS_PROFILE_RESERVED"});
 assert.doesNotThrow(()=>assertDesktopProfile(normal));
});
test("headless ownership is exclusive, close is coalesced, and failed shutdown keeps its lock",async t=>{
 const root=await temporary(t),{key,cert}=await createTestCertificate();
 const profile=path.join(root,"profile");let closes=0,fail=false;
 const cfg={profile,downloadPath:root,binPath:root,extensionPath:root,key,cert,token:randomBytes(32).toString("base64url"),createServices:async()=>({manager:{getAll:()=>[]},close:async()=>{closes++;if(fail)throw Error("fixture shutdown failed")}})};
 const runtime=await startHeadless(cfg);
 try{await assert.rejects(startHeadless(cfg),/already locked/);const first=runtime.close();assert.equal(runtime.close(),first);await first;assert.equal(closes,1);await assert.rejects(fs.stat(path.join(profile,"headless.lock")),{code:"ENOENT"});}finally{await runtime.close();}
 fail=true;const broken=await startHeadless(cfg);
 await assert.rejects(broken.close(),/fixture shutdown failed/);
 assert.equal(await fs.readFile(path.join(profile,"headless.lock"),"utf8"),String(process.pid));
 await assert.rejects(startHeadless(cfg),/already locked/);
});
test("a pre-existing ordinary desktop profile cannot be adopted by headless runtime",async t=>{
 const root=await temporary(t);
 await assert.rejects(startHeadless({profile:root,downloadPath:root,binPath:root,extensionPath:root,token:randomBytes(32).toString("base64url")}),/not a dedicated headless profile/);
});
