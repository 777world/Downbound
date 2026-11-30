"use strict";
const {randomUUID}=require("node:crypto");
const {RealDebridClient}=require("./RealDebridClient");
class DebridService {
 constructor({manager,makeClient=token=>new RealDebridClient({token})}){this.manager=manager;this.makeClient=makeClient;this.client=null;this.account=null;this.preview=null;this.epoch=0;this.busy=false;}
 status(){return this.account?{...this.account}:{connected:false}}
 disconnect(){this.epoch++;this.client?.close();this.client=null;this.account=null;this.preview=null;this.controller?.abort();return this.status()}
 async connect(token){
  if(this.busy)throw Error("A Debrid operation is already running.");
  this.disconnect();this.busy=true;const epoch=this.epoch;
  const controller=new AbortController();this.controller=controller;
  let client;
  try{client=this.makeClient(token);const account=await client.account(controller.signal);
   if(epoch!==this.epoch)throw Error("Debrid connection was cancelled.");
   this.client=client;this.account=account;return this.status();
  }catch(e){client?.close();throw e}finally{this.busy=false;this.controller=null}
 }
 async analyze(url){
  if(!this.client)throw Error("Connect your authorized Debrid account first.");
  if(this.busy)throw Error("A Debrid operation is already running.");
  this.busy=true;this.preview=null;const epoch=this.epoch,controller=new AbortController();this.controller=controller;
  try{const info=await this.client.resolveLink(url,{signal:controller.signal});
   if(epoch!==this.epoch)throw Error("Debrid request was cancelled.");
   const id=randomUUID();this.preview={id,info,expires:Date.now()+120000};
   return{id,filename:info.filename,filesize:info.filesize,provider:info.provider,expiresInSeconds:120};
  }finally{this.busy=false;this.controller=null}
 }
 async enqueue(id){
  const entry=this.preview;
  if(!this.client||!entry||entry.id!==id||entry.expires<Date.now())throw Error("Preview expired. Analyze the link again.");
  this.preview=null;
  try{return await this.manager.addDownload({url:entry.info.url,filename:entry.info.filename,privateSession:true,networkPolicy:"debrid-private",debridExpectedSize:entry.info.filesize,startImmediately:true})}
  catch{throw Error("Debrid transfer could not be queued. Analyze the authorized link again.")}
 }
 close(){this.disconnect()}
}
module.exports={DebridService};
