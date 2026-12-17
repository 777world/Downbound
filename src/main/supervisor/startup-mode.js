"use strict";
const path=require("node:path"),{productionRoot}=require("./production-profile");
const legacy=new Set(["--legacy-desktop","--self-test","--tray-self-test","--test-user-data","--isolated-self-test","--test-browser-port","--test-renderer-file"]);
function selectStartup({platform,packaged,args,appData,localFull=false,testRoot=null}){
 if(args.includes("--supervisor-background")||args.includes("--supervisor-candidate"))return{mode:"explicit",args};
 if(platform!=="win32"||!packaged||args.some(a=>legacy.has(a)))return{mode:"legacy",args};
 if(!localFull&&!require("./release-parity").readyForDefault())return{mode:"legacy",args};
 const root=testRoot||productionRoot(appData);
 if(args.includes("--setup-browser-hosts")||args.includes("--unregister-browser-hosts")||args.includes("--stop-background-owner")||args.includes("--scheduled-downloads"))return{mode:"maintenance",root,args};
 return{mode:"background",root,args:[...args,"--supervisor-background",root]};
}
module.exports={selectStartup};