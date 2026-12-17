"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{spawnSync}=require("node:child_process");
const NAME="background-connection.json",MARKER="downbound-candidate-v1",CONTENT="Downbound isolated desktop candidate v1\n";
function helperPath(resources){return path.join(resources,"bin","Downbound.Supervisor.exe");}
function frame(b){if(!Buffer.isBuffer(b))b=Buffer.from(JSON.stringify(b));const h=Buffer.alloc(4);h.writeUInt32LE(b.length);return Buffer.concat([h,b]);}
function protect(helper,mode,root,value){
 const input=frame(value);let output;
 try{
  const r=spawnSync(helper,[mode,root],{input,windowsHide:true,timeout:5000,maxBuffer:8196});
  output=r.stdout;
  if(r.status!==0||r.error||!Buffer.isBuffer(output)||output.length<5||output.readUInt32LE(0)!==output.length-4)throw Error("Candidate key protection failed.");
  return Buffer.from(output.subarray(4));
 }finally{input.fill(0);output?.fill(0);}
}
async function validateRoot(root){
 if(!path.isAbsolute(root)||root!==path.resolve(root)||path.relative(root,await fs.realpath(root))||!(await fs.lstat(root)).isDirectory())throw Error("Invalid candidate directory.");
 const p=path.join(root,MARKER),st=await fs.lstat(p);
 if(!st.isFile()||st.isSymbolicLink()||st.size!==Buffer.byteLength(CONTENT)||await fs.readFile(p,"utf8")!==CONTENT)throw Error("Unreserved candidate directory.");
}
function valid(c){return c&&Object.getPrototypeOf(c)===Object.prototype&&Object.keys(c).length===4&&/^downbound-test-[0-9a-f]{32}$/.test(c.pipeName)&&[c.pipePid,c.ownerPid].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4294967295)&&typeof c.sealed==="string"&&c.sealed.length<=4096&&/^[A-Za-z0-9+/]+={0,2}$/.test(c.sealed);}
async function read(root){
 const p=path.join(root,NAME),st=await fs.lstat(p);
 if(!st.isFile()||st.isSymbolicLink()||st.size>8192)throw Error("Invalid candidate connection.");
 const c=JSON.parse(await fs.readFile(p,"utf8"));if(!valid(c))throw Error("Invalid candidate connection.");
 return c;
}
module.exports={NAME,helperPath,frame,protect,validateRoot,read,valid};