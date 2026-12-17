"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),{randomUUID,randomBytes,createHash}=require("node:crypto"),{spawnSync}=require("node:child_process");
const {createProvider}=require("./fixtures/dpapi-provider.cjs");
const {BrowserSessionVault}=require("../src/main/browser-integration/BrowserSessionVault"),{MegaKeyVault}=require("../src/main/engine/MegaKeyVault");
const {temporary}=require("./helpers");
const dotnet=process.env.QA_VAULT_DOTNET,dll=process.env.QA_VAULT_DLL;
const enabled=process.platform==="win32"&&!!dotnet&&!!dll;
const digest=b=>createHash("sha256").update(b).digest("hex");
test("DPAPI synthetic supervisor key survives separate processes and rejects wrong binding and tamper",{skip:!enabled},async()=>{
 const binding=randomUUID(),p=createProvider({dotnet,dll,binding}),q=createProvider({dotnet,dll,binding}),other=createProvider({dotnet,dll,binding:randomUUID()});
 const secret=randomBytes(32).toString("base64url");
 assert.equal(await p.isAsyncEncryptionAvailable(),true);
 const sealed=await p.encryptStringAsync(secret);assert.ok(!sealed.includes(secret));assert.equal((await q.decryptStringAsync(sealed)).result,secret);
 await assert.rejects(other.decryptStringAsync(sealed),/protection rejected/);
 const changed=Buffer.from(sealed);changed[changed.length-1]^=1;await assert.rejects(q.decryptStringAsync(changed),/protection rejected/);
 await assert.rejects(q.decryptStringAsync(Buffer.from("not a native credential")),/Unsupported credential format/);
});
test("actual Electron vaults restore after restart and explicitly copy synthetic secrets into a separate native vault",{skip:!enabled,timeout:60000},async t=>{
 const root=await temporary(t),profile=path.join(root,"electron"),target=path.join(root,"native");await fs.mkdir(profile);await fs.mkdir(target);
 const cfg={browserId:randomUUID(),megaId:randomUUID(),url:"https://example.test/file",megaUrl:"https://mega.nz/file/FIXTURE",provider:{dotnet,dll,binding:randomUUID()},target,expires:Date.now()+60000};
 const hash=id=>createHash("sha256").update("synthetic-test-only:"+id).digest("base64url");
 const cookie="fixture="+hash(cfg.browserId),megaKey=hash(cfg.megaId);
 const electron=require("electron");
 function run(mode){const proc=spawnSync(electron,[path.join(__dirname,"fixtures/electron-vault-probe.cjs"),profile,Buffer.from(JSON.stringify({...cfg,mode})).toString("base64url")],{encoding:"utf8",windowsHide:true,timeout:20000,maxBuffer:65536});assert.equal(proc.status,0,"Synthetic Electron fixture failed: "+mode+" "+(proc.error?.code||"")+" "+proc.stderr);assert.match(proc.stdout,/"passed":true/);}
 run("store");
 const legacy=[path.join(profile,"browser-session-vault",cfg.browserId+".sealed"),path.join(profile,"mega-key-vault",cfg.megaId+".sealed")];
 const before=await Promise.all(legacy.map(async p=>digest(await fs.readFile(p))));
 run("migrate");
 assert.deepEqual(await Promise.all(legacy.map(async p=>digest(await fs.readFile(p)))),before);
 const p=createProvider(cfg.provider),browser=new BrowserSessionVault({userDataPath:target,safeStorage:p}),mega=new MegaKeyVault({userDataPath:target,safeStorage:p});
 const native=[await fs.readFile(browser.entry(cfg.browserId)),await fs.readFile(mega.entry(cfg.megaId))];
 assert.ok(native.every(b=>!b.includes(cookie)&&!b.includes(megaKey)));
 assert.equal((await browser.restore(cfg.browserId,cfg.url)).Cookie,cookie);
 assert.equal(await mega.restore(cfg.megaId,cfg.megaUrl),megaKey);
 assert.equal(await mega.restore(cfg.megaId,"https://mega.nz/file/OTHER"),null);
 // The native format must not silently accept an Electron ciphertext.
 await assert.rejects(p.decryptStringAsync(await fs.readFile(legacy[0])),/Unsupported credential format/);
 const wrong=new BrowserSessionVault({userDataPath:target,safeStorage:createProvider({...cfg.provider,binding:randomUUID()})});
 assert.equal(await wrong.restore(cfg.browserId,cfg.url),null);
 assert.deepEqual(await fs.readFile(browser.entry(cfg.browserId)),native[0]);
 const expired=new BrowserSessionVault({userDataPath:target,safeStorage:p,now:()=>cfg.expires+1});
 assert.equal(await expired.restore(cfg.browserId,cfg.url),null);
 await assert.rejects(fs.access(browser.entry(cfg.browserId)),{code:"ENOENT"});
 t.diagnostic(JSON.stringify({electronRestart:true,legacyUnchanged:true,nativeRestoration:true,wrongBindingRejected:true,expiredRemoved:true,syntheticOnly:true}));
});
