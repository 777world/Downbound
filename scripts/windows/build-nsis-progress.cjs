"use strict";
// Use an isolated copy of the pinned, installed electron-builder library.
// Standard uninstaller generation, package size checks and signing policy remain
// in the upstream API. This adapter never publishes or modifies node_modules.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),assert=require("node:assert/strict"),{createHash}=require("node:crypto"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"../.."),source=path.join(root,"node_modules/app-builder-lib");
const sha=b=>createHash("sha256").update(b).digest("hex");
function brandPrepackagedExecutable(prepackaged){
 const executable=path.join(prepackaged,"Downbound.exe");
 const icon=path.join(root,"assets/icon.ico");
 const rcedit=path.join(root,"node_modules/electron-winstaller/vendor/rcedit.exe");
 const pkg=require(path.join(root,"package.json"));
 for(const file of [executable,icon,rcedit])assert.ok(fs.existsSync(file),"Missing Windows branding input: "+file);
 const version=pkg.version+".0";
 const args=[
  executable,
  "--set-icon",icon,
  "--set-version-string","CompanyName",pkg.author||"Downbound Team",
  "--set-version-string","ProductName","Downbound",
  "--set-version-string","FileDescription","Downbound Download Manager",
  "--set-version-string","OriginalFilename","Downbound.exe",
  "--set-version-string","InternalName","Downbound",
  "--set-version-string","LegalCopyright","Copyright 2026 Acevisuals Dev Co.",
  "--set-file-version",version,
  "--set-product-version",version
 ];
 const result=spawnSync(rcedit,args,{cwd:root,encoding:"utf8",windowsHide:true});
 if(result.error||result.status!==0)
  throw new Error("Could not apply Downbound Windows executable branding: "+(result.error?.message||result.stderr||result.stdout||"rcedit exit "+result.status));
}
async function buildLocal({prepackaged,output}){
 const parent=path.join(root,"installer/.cache");fs.mkdirSync(parent,{recursive:true});
 const work=fs.mkdtempSync(path.join(parent,"nsis-progress-")),copy=path.join(work,"app-builder-lib");
 try{
  // This prepackaged route skips electron-builder's normal PE resource editor.
  // Brand the isolated, unsigned staging EXE before NSIS creates its shortcuts.
  if(prepackaged){
   brandPrepackagedExecutable(prepackaged);
   require("./verify-executable-branding").verifyBranding(path.join(prepackaged,"Downbound.exe"),path.join(root,"assets/icon.ico"));
  }
  fs.cpSync(source,copy,{recursive:true});
  const base=path.join(copy,"templates/nsis"),include=path.join(__dirname,"nsis-extraction-progress.nsh");
  const changes=[
   ["installer.nsi","8811964416d122612c3e7601728af5d3f998d677918df829a4e8b4c739c8b9f8",'Section "install" INSTALL_SECTION_ID','!ifndef BUILD_UNINSTALLER\n  !include "'+include+'"\n!endif\n\nSection "install" INSTALL_SECTION_ID'],
   ["include/extractAppPackage.nsh","e4174388a0f7a1df0b85a0742aa1ea7a4b2b18f9f29dccd6ef10a66212f68148",'  Nsis7z::Extract "$'+'{FILE}"\n  Pop $R0','  !insertmacro DownboundExtract "$'+'{FILE}"\n  Pop $R0']
  ];
  for(const [name,expected,anchor,replacement] of changes){
   const file=path.join(base,name),before=fs.readFileSync(file);
   assert.equal(sha(before),expected,"Unsupported builder template "+name);
   const original=before.toString("utf8"),eol=original.includes("\r\n")?"\r\n":"\n",normalized=original.replace(/\r\n/g,"\n");
   assert.equal(normalized.split(anchor).length,2);
   fs.writeFileSync(file,normalized.replace(anchor,replacement).replace(/\n/g,eol));
  }
  process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL="5";
  process.env.CSC_IDENTITY_AUTO_DISCOVERY="false";
  for(const key of Object.keys(process.env))if(/^(?:CSC_|WIN_CSC_|AZURE_TRUSTED_SIGNING_)/i.test(key)&&key!=="CSC_IDENTITY_AUTO_DISCOVERY")delete process.env[key];
  const {build,Platform,Arch}=require(path.join(copy,"out/index.js"));
  const artifacts=await build({projectDir:root,targets:Platform.WINDOWS.createTarget(["nsis"],Arch.x64),publish:"never",
    ...(prepackaged?{prepackaged}:{}),
    config:{directories:{output},electronDist:path.join(root,"node_modules/electron/dist"),win:{signExecutable:false}}});
  const engine=path.join(output,"Downbound Setup.exe");
  assert.ok(fs.existsSync(engine)&&fs.statSync(engine).size>100*1024*1024,"Incomplete NSIS installer");
  assert.ok(fs.existsSync(engine+".blockmap")&&fs.statSync(engine+".blockmap").size>0,"Missing blockmap");
  assert.ok(!fs.existsSync(path.join(output,"Downbound Setup.__uninstaller.exe")),"Uninstaller generation incomplete");
  assert.ok(artifacts.some(p=>path.resolve(p)===engine),"Installer missing from successful artifact list");
 }finally{fs.rmSync(work,{recursive:true,force:true})}
}
if(require.main===module){
 assert.equal(process.argv.length,4,"Provide a fresh diagnostic output directory and a prepackaged app");
 const output=path.resolve(root,process.argv[2]),prepackaged=path.resolve(root,process.argv[3]);
 const insideLab=p=>path.relative(root,p).startsWith("tmp-inspect\\");
 assert.ok(insideLab(output)&&insideLab(prepackaged),"Only isolated diagnostic paths are supported");
 assert.ok(!fs.existsSync(output),"Diagnostic output must be fresh");
 assert.ok(fs.existsSync(path.join(prepackaged,"Downbound.exe")),"Missing prepackaged app");
 buildLocal({prepackaged,output}).catch(e=>{console.error(e);process.exitCode=1});
}
