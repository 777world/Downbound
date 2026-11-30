"use strict";
const path=require("node:path");
const fs=require("node:fs");
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const execFileAsync=promisify(execFile);
class VpnKillSwitchService{
 constructor({binPath,userDataPath,isPackaged=false,platform=process.platform,run=execFileAsync}){
  this.helperPath=path.join(binPath,"Downbound.NetworkGuard.exe");
  this.userDataPath=path.resolve(userDataPath);
  this.isPackaged=isPackaged;
  this.platform=platform;
  this.runProcess=run;
 }
 available(){return this.platform==="win32"&&fs.existsSync(this.helperPath)}
 assertAvailable({enable=false}={}){
  if(!this.available())throw Error("The Windows network guard helper is not installed in this build.");
  if(enable&&!this.isPackaged)throw Error("Enable the VPN kill switch from the installed Windows application.");
 }
 async execute(args){
  this.assertAvailable({enable:["--enable","--disable"].includes(args[0])});
  try{
   const {stdout}=await this.runProcess(this.helperPath,args,{windowsHide:true,timeout:30000,maxBuffer:65536,encoding:"utf8"});
   if(typeof stdout!=="string"||!stdout.trim())throw Error("The Windows network guard returned no result.");
   return JSON.parse(stdout.trim());
  }catch(error){
   if(error.code===1223||String(error.code)==="1223")throw Error("Administrator approval was cancelled. No VPN filter changes were made.");
   if(error.killed)throw Error("The Windows network guard timed out. Check the actual filter status before continuing; an elevated operation may still have completed.");
   const detail=String(error.stderr||error.message||"Unknown Windows Filtering Platform error").trim().slice(0,500);
   throw Error("Windows network guard failed: "+detail);
  }
 }
 async listInterfaces(){
  const result=await this.execute(["--list"]);
  if(result.available!==true||!Array.isArray(result.adapters))throw Error("Windows did not return a valid network adapter list.");
  return result.adapters;
 }
 async status(){
  if(!this.available())return{available:false,error:"The Windows network guard helper is unavailable."};
  if(!this.isPackaged)return{available:false,error:"Use the installed Windows application to inspect persistent VPN filters."};
  return this.execute(["--status",this.userDataPath]);
 }
 async plan(luid){
  if(!/^[1-9][0-9]{0,19}$/.test(String(luid)))throw Error("Invalid VPN adapter identifier.");
  return this.execute(["--plan",String(luid),this.userDataPath]);
 }
 async enable(luid){
  this.assertAvailable({enable:true});
  if(!/^[1-9][0-9]{0,19}$/.test(String(luid)))throw Error("Invalid VPN adapter identifier.");
  return this.execute(["--enable",String(luid),this.userDataPath]);
 }
 async disable(){
  this.assertAvailable({enable:true});
  return this.execute(["--disable"]);
 }
}
module.exports={VpnKillSwitchService};
