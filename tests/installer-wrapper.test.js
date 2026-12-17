const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const fsSync=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const crypto=require("node:crypto");
const {MAGIC,TRAILER_LENGTH,wrapInstaller,verifyInstaller}=require("../scripts/windows/installer-wrapper");

function fakePeShell() {
  const bytes=Buffer.alloc(2048,0x31);
  bytes.write("MZ",0,"ascii");
  bytes.writeUInt32LE(0x80,0x3c);
  bytes.write("PE\0\0",0x80,"ascii");
  bytes.writeUInt16LE(0x20b,0x80+24);
  return bytes;
}

test("release wrapper embeds the original NSIS engine after the dark setup shell",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-wrapper-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const shell=path.join(dir,"Downbound.Setup.exe");
  const engine=path.join(dir,"Downbound.Setup.engine.exe");
  const uninstaller=path.join(dir,"Downbound Uninstall.exe");
  const output=path.join(dir,"Downbound Setup.exe");
  const shellBytes=fakePeShell();
  const engineBytes=Buffer.concat([Buffer.from("MZ-NSIS-ENGINE"),Buffer.alloc(4096,0x52)]);
  await fs.writeFile(shell,shellBytes);
  await fs.writeFile(engine,engineBytes);
  await fs.copyFile(shell,uninstaller);
  const result=await wrapInstaller({shellPath:shell,enginePath:engine,outputPath:output,uninstallerPath:uninstaller});
  const wrapped=await fs.readFile(output);
  assert.deepEqual(wrapped.subarray(0,shellBytes.length),shellBytes);
  assert.deepEqual(wrapped.subarray(shellBytes.length,shellBytes.length+engineBytes.length),engineBytes);
  const trailer=wrapped.subarray(-TRAILER_LENGTH);
  assert.deepEqual(trailer.subarray(48),MAGIC);
  assert.equal(Number(trailer.readBigUInt64LE(32)),engineBytes.length);
  assert.deepEqual(trailer.subarray(0,32),crypto.createHash("sha256").update(engineBytes).digest());
  assert.equal(result.wrapped,true);
  assert.equal(result.outputBytes,shellBytes.length+engineBytes.length+TRAILER_LENGTH);
  assert.equal(result.shellSha256,crypto.createHash("sha256").update(shellBytes).digest("hex"));
  assert.equal(result.engineSha256,crypto.createHash("sha256").update(engineBytes).digest("hex"));
  const verified=await verifyInstaller({installerPath:output,expectedShellPath:shell});
  assert.equal(verified.wrapped,true);
  assert.equal(verified.signed,false);
  assert.equal(verified.shellBytes,shellBytes.length);
  assert.equal(verified.engineBytes,engineBytes.length);
});

test("release wrapper refuses missing shell or NSIS payload",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"downbound-wrapper-missing-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const engine=path.join(dir,"engine.exe");
  await fs.writeFile(engine,"NSIS");
  await assert.rejects(()=>wrapInstaller({
    shellPath:path.join(dir,"missing-shell.exe"),
    enginePath:engine,
    outputPath:path.join(dir,"out.exe")
  }),/Missing or empty installer input/);
});

test("the split NSIS release pipeline launches the dark WPF shell, not the raw wizard", () => {
  const root=path.resolve(__dirname,"..");
  const workflow=fsSync.readFileSync(path.join(root,".github/workflows/release.yml"),"utf8");
  const pages=fsSync.readFileSync(path.join(root,"installer/Downbound.Setup/Views/Pages.xaml"),"utf8");
  const project=fsSync.readFileSync(path.join(root,"installer/Downbound.Setup/Downbound.Setup.csproj"),"utf8");
  const nsis=fsSync.readFileSync(path.join(root,"scripts/windows/installer.nsh"),"utf8");
  const builder=fsSync.readFileSync(path.join(root,"electron-builder.yml"),"utf8");
  const split=fsSync.readFileSync(path.join(root,"scripts/windows/build-split-installer.js"),"utf8");
  const nsisBuild=fsSync.readFileSync(path.join(root,"scripts/windows/build-nsis.js"),"utf8");
  const launcher=fsSync.readFileSync(path.join(root,"installer/launcher/launcher.cpp"),"utf8");
  assert.match(workflow,/build-split-installer\.js/);
  assert.match(workflow,/verify-installer-wrapper\.js/);
  assert.match(workflow,/\$arguments = '--capture "/);
  assert.match(workflow,/\+ \$capture \+ '"/);
  assert.match(workflow,/Start-Process -FilePath \$setupExe -ArgumentList \$arguments/);
  assert.match(workflow,/Downbound-branded-installer-ui/);
  assert.doesNotMatch(workflow,/wrap-installer-release\.js/);
  assert.match(split,/101 RCDATA/);
  assert.match(split,/102 RCDATA/);
  assert.match(split,/103 RCDATA/);
  assert.match(split,/160_000_000/);
  assert.match(launcher,/require_blob\(archive, kArchiveSize, kArchiveHash\)/);
  assert.match(launcher,/require_blob\(engine, kEngineSize, kEngineHash\)/);
  assert.match(launcher,/require_blob\(decoder, kDecoderSize, kDecoderHash\)/);
  assert.match(nsisBuild,/dictSize: 128/);
  assert.match(nsisBuild,/installTimeDecodable: false/);
  assert.match(nsisBuild,/ELECTRON_BUILDER_7Z_FILTER: "BCJ2"/);
  assert.match(builder,/toolsets:\s*\n\s+nsis:\s*1\.2\.1/);
  assert.match(builder,/^asarUnpack:/m);
  assert.match(builder,/^npmRebuild:\s*false/m);
  assert.doesNotMatch(builder,/^nativeModules:/m);
  assert.match(split,/stableSevenZipVersion = "1\.0\.0"/);
  assert.match(split,/223B873C50380FE9A39F1A22B6ABF8D46DB506E1C08D08312902F6F3CD1F7AC3/);
  assert.match(nsisBuild,/ELECTRON_BUILDER_NSIS_DIR: dir/);
  assert.match(builder,/differentialPackage: false/);
  assert.doesNotMatch(builder,/^  extraFiles:/m);
  assert.match(nsis,/Downbound Uninstall\.exe/);
  assert.match(nsis,/WriteRegStr SHELL_CONTEXT.*UninstallString/);
  assert.match(nsis,/WriteRegStr SHELL_CONTEXT "\$\{UNINSTALL_REGISTRY_KEY\}" "InstallLocation" "\$INSTDIR"/);
  assert.match(project,/downbound-logo-animation\.gif/);
  assert.equal((pages.match(/AnimatedGifImage ResourceUri=/g)||[]).length,4);
  assert.match(pages,/IsUninstallerFlow/);
  assert.match(pages,/HorizontalContentAlignment="Stretch"/);
  assert.match(pages,/MinHeight="54"/);
  const shell=fsSync.readFileSync(path.join(root,"installer/Downbound.Setup/Views/ShellWindow.xaml"),"utf8");
  assert.match(shell,/Width="560" Height="520" MinWidth="560" MinHeight="520"/);
  assert.doesNotMatch(pages,/Width="164" Height="92"/);
});
