"use strict";
const {spawnSync}=require("node:child_process");
const MAGIC=Buffer.from("DBDP1\0","ascii"),MAX=262144;
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function createProvider({dotnet,dll,binding}){
 if(process.platform!=="win32"||!require("node:path").isAbsolute(dotnet)||!require("node:path").isAbsolute(dll)||!UUID.test(binding))throw Error("Invalid isolated DPAPI test configuration");
 function transform(mode,source){
  if(!Buffer.isBuffer(source)||source.length<1||source.length>MAX)throw Error("Invalid credential frame");
  const input=Buffer.alloc(source.length+4);input.writeUInt32LE(source.length);source.copy(input,4);
  let output;
  try{
   const proc=spawnSync(dotnet,[dll,mode,binding],{input,windowsHide:true,timeout:8000,maxBuffer:MAX+4});
   output=proc.stdout;
   if(proc.status!==0||proc.error||!Buffer.isBuffer(output)||output.length<5||output.readUInt32LE(0)!==output.length-4)throw Error("Credential protection rejected");
   return Buffer.from(output.subarray(4));
  }finally{input.fill(0);output?.fill(0);}
 }
 return{
  async isAsyncEncryptionAvailable(){const sample=Buffer.from("downbound-vault-probe");let sealed,clear;try{sealed=transform("seal",sample);clear=transform("unseal",sealed);return clear.equals(sample);}catch{return false;}finally{sample.fill(0);clear?.fill(0);sealed?.fill(0);}},
  async encryptStringAsync(text){if(typeof text!=="string")throw Error("Invalid credential text");const clear=Buffer.from(text,"utf8");try{return Buffer.concat([MAGIC,transform("seal",clear)]);}finally{clear.fill(0);}},
  async decryptStringAsync(sealed){if(!Buffer.isBuffer(sealed)||!sealed.subarray(0,MAGIC.length).equals(MAGIC))throw Error("Unsupported credential format");const clear=transform("unseal",sealed.subarray(MAGIC.length));try{return{result:new TextDecoder("utf-8",{fatal:true}).decode(clear),shouldReEncrypt:false};}finally{clear.fill(0);}}
 };
}
module.exports={createProvider};
