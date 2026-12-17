"use strict";
const fs=require("node:fs"),path=require("node:path");
const ROOT_MARKER="downbound-candidate-v1",ROOT_CONTENT="Downbound isolated desktop candidate v1\n",FULL_MARKER="engine-owner-v1",FULL_CONTENT="Downbound full-feature engine owner v1\n",OWNER_MARKER="supervisor-profile-v1",OWNER_CONTENT="Downbound isolated supervisor profile v1\n";
const productionRoot=appData=>path.join(appData,"downbound","background-engine-v1");
function reserve(folder,name,content){
 let created=false;try{fs.mkdirSync(folder);created=true;}catch(e){if(e.code!=="EEXIST")throw e;}
 const st=fs.lstatSync(folder);if(!st.isDirectory()||st.isSymbolicLink()||path.relative(folder,fs.realpathSync(folder)))throw Error("Invalid background profile directory.");
 const p=path.join(folder,name);
 if(created)fs.writeFileSync(p,content,{flag:"wx"});
 else{const info=fs.lstatSync(p);if(!info.isFile()||info.isSymbolicLink()||info.size!==Buffer.byteLength(content)||fs.readFileSync(p,"utf8")!==content)throw Error("Existing directory is not reserved.");}
}
function ensureProductionRoot(appData){
 const root=productionRoot(appData),parent=path.dirname(root);
 fs.mkdirSync(parent,{recursive:true});
 if(path.relative(parent,fs.realpathSync(parent))||!fs.lstatSync(parent).isDirectory())throw Error("Invalid Downbound app data.");
 reserve(root,ROOT_MARKER,ROOT_CONTENT);
 const full=path.join(root,FULL_MARKER);
 try{fs.writeFileSync(full,FULL_CONTENT,{flag:"wx"});}catch(e){if(e.code!=="EEXIST")throw e;const st=fs.lstatSync(full);if(!st.isFile()||st.isSymbolicLink()||fs.readFileSync(full,"utf8")!==FULL_CONTENT)throw Error("Invalid full-owner marker.");}
 reserve(path.join(root,"owner"),OWNER_MARKER,OWNER_CONTENT);
 return root;
}
function localBuild(){
 try{return fs.readFileSync(path.join(__dirname,"local-full-owner-build.json"),"utf8")==='{"fullOwnerLocalTest":true}\n';}catch{return false;}
}
module.exports={productionRoot,ensureProductionRoot,localBuild};