"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {verifySplitInstaller}=require("./split-installer-verification");
const {verifyInstaller}=require("./installer-wrapper");
async function main(){
  const root=path.resolve(__dirname,"..","..");
  const report=path.join(root,"test-results","windows","installer-wrapper.json");
  if(fs.existsSync(report)){
    const evidence=JSON.parse(fs.readFileSync(report,"utf8"));
    if(evidence.format==="split-resource-launcher"){
      const installer=path.resolve(root,evidence.installer);
      const shell=path.join(root,"installer","publish","Downbound.Setup.exe");
      const relative=path.relative(root,installer);
      if(relative===".."||relative.startsWith(".."+path.sep)||path.isAbsolute(relative))
        throw new Error("The split installer must remain inside the checkout.");
      const verified=verifySplitInstaller({installerPath:installer,shellPath:shell,evidence,localTestSize:process.argv.includes("--local-test-size")});
      fs.writeFileSync(report,JSON.stringify(verified,null,2)+"\n");
      console.log("Verified split-resource Downbound Setup.exe:");
      console.log(JSON.stringify(verified,null,2));
      return;
    }
  }
  const installer=path.join(root,"dist","Downbound Setup.exe");
  const shell=path.join(root,"installer","publish","Downbound.Setup.exe");
  const uninstaller=path.join(root,"dist","win-unpacked","Downbound Uninstall.exe");
  if(!fs.existsSync(uninstaller))throw new Error("The WPF uninstaller shell was not packaged into the app.");
  const result=await verifyInstaller({installerPath:installer,expectedShellPath:shell});
  console.log("Verified Downbound branded installer wrapper:");
  const evidence={
    ...result,
    installer:path.relative(root,installer),
    uninstaller:path.relative(root,uninstaller),
    uninstallerBytes:fs.statSync(uninstaller).size
  };
  fs.mkdirSync(path.dirname(report),{recursive:true});
  fs.writeFileSync(report,JSON.stringify(evidence,null,2)+"\n");
  console.log(JSON.stringify(evidence,null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
