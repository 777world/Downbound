"use strict";
const net=require("node:net"),os=require("node:os"),{X509Certificate}=require("node:crypto");
function privateV4(ip){if(net.isIP(ip)!==4)return false;const [a,b]=ip.split(".").map(Number);return a===10||a===172&&b>=16&&b<=31||a===192&&b===168}
const int=ip=>ip.split(".").reduce((v,x)=>(v<<8)|Number(x),0)>>>0;
function verifyLan({address,peer,cert,interfaces=os.networkInterfaces()}){
 if(!privateV4(address)||!privateV4(peer)||address===peer)throw Error("Choose distinct private IPv4 addresses for your PC and phone.");
 const adapter=Object.values(interfaces).flat().find(x=>x.address===address&&!x.internal&&net.isIP(x.netmask)===4);
 if(!adapter||((int(address)&int(adapter.netmask))!==(int(peer)&int(adapter.netmask))))throw Error("Choose an active local adapter and a phone on the same subnet.");
 const x=new X509Certificate(cert);
 if(!x.checkIP(address)||Date.parse(x.validFrom)>Date.now()||Date.parse(x.validTo)<=Date.now())throw Error("TLS certificate must be valid for the selected PC address.");
 return {address,peer};
}
module.exports={privateV4,verifyLan};
