"use strict";
const {protect}=require("./background-rendezvous"),{randomBytes}=require("node:crypto");
function createNativeVault(helper,root){
 // Independent candidate profile only; this encoding is not an Electron
 // safeStorage migration. DPAPI binds each chunk to its record and position.
 const CHUNK=4096,MAX=1024*1024,magic=Buffer.from("DBV1");
 function binding(nonce,index,count){return root+"|vault-v1|"+nonce+"|"+index+"|"+count;}
 return {
  async isAsyncEncryptionAvailable(){return process.platform==="win32";},
  async encryptStringAsync(text){
   const plain=Buffer.from(text,"utf8");try{
    if(!plain.length||plain.length>MAX)throw Error("Vault input too large.");
    const nonce=randomBytes(16).toString("hex"),count=Math.ceil(plain.length/CHUNK),chunks=[];
    for(let i=0;i<count;i++)chunks.push(protect(helper,"seal",binding(nonce,i,count),plain.subarray(i*CHUNK,(i+1)*CHUNK)).toString("base64"));
    return Buffer.concat([magic,Buffer.from(JSON.stringify({nonce,chunks}))]);
   }finally{plain.fill(0);}
  },
  async decryptStringAsync(sealed){
   if(!Buffer.isBuffer(sealed)||sealed.length>3*MAX||!sealed.subarray(0,4).equals(magic))throw Error("Invalid vault record.");
   const {nonce,chunks}=JSON.parse(sealed.subarray(4).toString("utf8"));
   if(typeof nonce!=="string"||!/^[0-9a-f]{32}$/.test(nonce)||!Array.isArray(chunks)||!chunks.length||chunks.length>MAX/CHUNK||chunks.some(x=>typeof x!=="string"||x.length>10924||Buffer.from(x,"base64").toString("base64")!==x))throw Error("Invalid vault record.");
   const parts=[];let out;try{for(let i=0;i<chunks.length;i++){const p=protect(helper,"unseal",binding(nonce,i,chunks.length),Buffer.from(chunks[i],"base64"));parts.push(p);if(p.length>CHUNK||!p.length||(i<chunks.length-1&&p.length!==CHUNK))throw Error("Invalid vault chunk.");}out=Buffer.concat(parts);return{result:out.toString("utf8"),shouldReEncrypt:false};}finally{parts.forEach(p=>p.fill(0));out?.fill(0);}
  }
 };
}
module.exports={createNativeVault};