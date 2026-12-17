"use strict";
const {app,safeStorage}=require("electron"),fs=require("node:fs/promises"),path=require("node:path");
const {BrowserSessionVault}=require("../../src/main/browser-integration/BrowserSessionVault");
const {MegaKeyVault}=require("../../src/main/engine/MegaKeyVault");
const {createProvider}=require("./dpapi-provider.cjs");
const profile=path.resolve(process.argv[2]);app.setPath("userData",profile);
app.disableHardwareAcceleration();
(async()=>{
 const cfg=JSON.parse(Buffer.from(process.argv[3],"base64url").toString("utf8"));
 const hash=id=>require("node:crypto").createHash("sha256").update("synthetic-test-only:"+id).digest("base64url");
 cfg.cookie="fixture="+hash(cfg.browserId);cfg.megaKey=hash(cfg.megaId);await app.whenReady();
 if(!await safeStorage.isAsyncEncryptionAvailable())throw Error("Electron protection unavailable");
 const browser=new BrowserSessionVault({userDataPath:profile,safeStorage}),mega=new MegaKeyVault({userDataPath:profile,safeStorage});
 if(cfg.mode==="store"){
  if(!await browser.store(cfg.browserId,cfg.url,{Cookie:cfg.cookie})||!await mega.store(cfg.megaId,cfg.megaUrl,cfg.megaKey))throw Error("Legacy store failed");
 }else if(cfg.mode==="migrate"){
  const headers=await browser.restore(cfg.browserId,cfg.url),key=await mega.restore(cfg.megaId,cfg.megaUrl);
  if(headers?.Cookie!==cfg.cookie||key!==cfg.megaKey)throw Error("Legacy restoration failed");
  const provider=createProvider(cfg.provider);
  const target=path.resolve(cfg.target);if(target===profile)throw Error("Separate vault required");
  const newBrowser=new BrowserSessionVault({userDataPath:target,safeStorage:provider}),newMega=new MegaKeyVault({userDataPath:target,safeStorage:provider});
  if(!await newBrowser.store(cfg.browserId,cfg.url,headers,cfg.expires)||!await newMega.store(cfg.megaId,cfg.megaUrl,key))throw Error("Synthetic migration failed");
 }else throw Error("Invalid fixture mode");
 console.log(JSON.stringify({passed:true,mode:cfg.mode,electron:process.versions.electron}));app.exit(0);
})().catch(error=>{console.error("Synthetic fixture: "+error.name+" "+error.message);app.exit(1);});
