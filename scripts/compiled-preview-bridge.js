"use strict";
// Test-only adapter. The compiled renderer keeps its normal production guard.
// Only the isolated Playwright page receives a desktop-shaped bridge.
async function installCompiledPreviewBridge(page,base){
 if(process.env.DOWNBOUND_UI_COMPILED!=="1")return;
 const target=new URL(base);
 if(target.protocol!=="http:"||target.hostname!=="127.0.0.1"||!target.port)throw Error("Compiled preview must be isolated on loopback.");
 await page.addInitScript(origin=>{
  if(location.origin!==origin)return;
  const listeners=new Map();let source;
  window.downbound={
   desktop:false,
   async invoke(channel,...args){
    const response=await fetch("/__downbound/invoke",{method:"POST",headers:{"Content-Type":"application/json","X-Downbound-Preview":"1"},body:JSON.stringify({channel,args})});
    const result=await response.json();
    if(!response.ok||result.error)throw Error(result.error||"Preview backend unavailable.");
    return result.value;
   },
   on(channel,callback){
    if(!source){source=new EventSource("/__downbound/events");source.onmessage=event=>{
     const message=JSON.parse(event.data);
     listeners.get(message.channel)?.forEach(fn=>fn(message.data));
    };}
    if(!listeners.has(channel))listeners.set(channel,new Set());
    listeners.get(channel).add(callback);
    return ()=>listeners.get(channel)?.delete(callback);
   }
  };
 },target.origin);
}
module.exports={installCompiledPreviewBridge};
