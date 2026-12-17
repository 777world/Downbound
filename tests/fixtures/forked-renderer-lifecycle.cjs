"use strict";
// The forked test owner launches only its fixed, isolated renderer fixture.
// Native broker events and harness-managed renderer events are kept distinct.
const {spawn}=require("node:child_process"),path=require("node:path"),{requestQuit}=require("./native-tray-command.cjs");
function createRendererLifecycle({broker,electron,script,root,hasActiveTransfers,approveQuit,report}) {
 let client=null,done=null,launches=0,closing=false;
 const emit=(type,event,pid=0)=>report({type,event,pid,launches});
 function show(){
  if(closing)return;
  if(client){emit("renderer","already-running",client.pid);return;}
  const child=spawn(electron,[path.resolve(script),path.join(root,"profile"),path.join(root,"client-"+(launches+1)+".json")],{stdio:"ignore",windowsHide:true});
  client=child;launches++;
  done=new Promise(resolve=>{
   let failed=false;child.once("error",()=>{failed=true;});
   child.once("close",code=>{if(client===child)client=null;if(!closing)emit("renderer",!failed&&code===0?"client-closed":"client-failed",child.pid);resolve();});
  });
  emit("renderer","launched",child.pid);
 }
 function quit(){if(!closing)requestQuit(broker);}
 function nativeEvent(message){
  if(message.event!=="quit-request"){report({type:"tray",...message});return;}
  if(client||hasActiveTransfers()){emit("owner-policy","quit-busy",client?.pid??0);return;}
  report({type:"tray",...message});
  approveQuit();
 }
 async function close(){closing=true;if(client&&client.exitCode===null&&client.signalCode===null)client.kill();await done;}
 return {show,quit,nativeEvent,close};
}
module.exports={createRendererLifecycle};
