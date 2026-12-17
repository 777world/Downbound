"use strict";
// Test-only client launch. The production broker never receives a script path.
const {spawn}=require("node:child_process"),path=require("node:path"),assert=require("node:assert/strict");
function launchRenderer(script,root,helper) {
 const client=spawn(require("electron"),[path.resolve(__dirname,script),path.join(root,"profile"),path.join(root,"client-1.json")],{stdio:"ignore",windowsHide:true});
 const done=new Promise((resolve,reject)=>{client.once("error",reject);client.once("close",resolve);});done.catch(()=>{});
 return {
  get exited(){return client.exitCode!==null||client.signalCode!==null;},
  async verify(){assert.equal(helper.exitCode,null,"Broker must outlive renderer");assert.equal(await done,0,"Isolated renderer exit");},
  async close(){if(client.exitCode===null&&client.signalCode===null)client.kill();await done.catch(()=>{});}
 };
}
module.exports={launchRenderer};
