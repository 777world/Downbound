"use strict";
const os=require("node:os"),{randomBytes}=require("node:crypto");
const {RemoteControlServer}=require("./RemoteControlServer");
const {privateV4}=require("./lan-policy");
class PhonePairingService{
 constructor({manager,makeServer=opts=>new RemoteControlServer(opts),interfaces=os.networkInterfaces}){this.manager=manager;this.makeServer=makeServer;this.interfaces=interfaces;this.server=null;this.session=null;this.timer=null;this.busy=false;this.epoch=0}
 addresses(){return Object.entries(this.interfaces()).flatMap(([name,items])=>items.filter(x=>!x.internal&&privateV4(x.address)).map(x=>({name,address:x.address}))).slice(0,32)}
 status(){if(!this.session||Date.now()>=this.session.expiresAt)return {active:false};return {active:true,...this.session}}
 async start({address,peer,key,cert}){
  if(this.busy||this.server)throw Error("Stop the current pairing before starting another.");
  if(!this.addresses().some(x=>x.address===address))throw Error("Select an active private network address.");
  this.busy=true;const epoch=this.epoch,token=randomBytes(32).toString("base64url");let server;
  try{
   server=this.makeServer({manager:this.manager,key,cert,token,lan:{address,peer},expiresMs:3600000});
   const result=await server.start();
   if(epoch!==this.epoch)throw Error("Pairing was cancelled.");
   this.server=server;this.session={url:"https://"+result.address+":"+result.port,peer,expiresAt:Date.now()+3600000};
   this.timer=setTimeout(()=>void this.stop().catch(()=>{}),3600000);this.timer.unref?.();
   return {...this.status(),token};
  }catch(e){await server?.close().catch(()=>{});throw e}finally{this.busy=false}
 }
 async stop(){this.epoch++;clearTimeout(this.timer);this.timer=null;const server=this.server;this.server=null;this.session=null;await server?.close();return{active:false}}
}
module.exports={PhonePairingService};
