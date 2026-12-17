"use strict";
const {createSerializedRequest}=require("./serialized-request"),{createDesktopIncrementalLibrary}=require("./incremental-library"),{createDesktopJobs}=require("./desktop-jobs"),{createDesktopTransferActions}=require("./desktop-transfer-actions"),{createDesktopMedia}=require("./desktop-media"),{createDesktopTorrent}=require("./desktop-torrent"),{createDesktopTorrentAdmission}=require("./desktop-torrent-admission"),{createDesktopQueues}=require("./desktop-queues"),{createDesktopRss}=require("./desktop-rss");
async function createDesktopRuntime({request,compatibility=false,fullCompatibility=false,dialogs=null,readApprovedMetadata,resolveTorrentDestination,resolveQueueDestination,preview=null,fileShell=null,onRows=()=>{},autoStart=true,heartbeatMs=1000,onConnectionError=()=>{}}){
 const send=createSerializedRequest(request),parts=[];let closeTask,heartbeat=null,heartbeatTask=null,stopping=false;
 const add=x=>{parts.push(x);return x;};
 try{
  const epochs={};
  for(const prefix of ["control","actions","media","torrent","queues","rss"])epochs[prefix]=(await send(prefix+".info")).epoch;
  const library=add(createDesktopIncrementalLibrary({request:send}));
  const compat=compatibility?require("./compatibility").createCompatibilityClient(send,{full:fullCompatibility}):null;
  let lastFull=null;
  const refresh=async()=>{const result=await library.refresh();
   if(compat){const rows=await compat.invoke("download:get-all"),encoded=JSON.stringify(rows);if(encoded!==lastFull){lastFull=encoded;await onRows(rows);}}
   else if(result.mode==="full"||result.changes)await onRows(library.snapshot());return result;};
  const opts=prefix=>({request:send,epoch:epochs[prefix]});
  const jobs=createDesktopJobs({...opts("control"),refresh,autoStart}),actions=add(createDesktopTransferActions({...opts("actions"),refresh}));
  const media=createDesktopMedia({...opts("media"),preview}),torrent=createDesktopTorrent({...opts("torrent"),refresh});
  if(dialogs){
   const d=require("./desktop-destinations").createDesktopDestinations({dialogs,approveTorrentDestination:async folder=>(await send("destinations.torrent",{folder})).grant,approveQueueDestination:async(queueId,folder)=>(await send("destinations.queue",{queueId,folder})).grant});
   resolveTorrentDestination??=d.resolveTorrentDestination;resolveQueueDestination??=d.resolveQueueDestination;
  }
  const intake=add(createDesktopTorrentAdmission({...opts("torrent"),readApprovedMetadata,resolveDestination:resolveTorrentDestination,refresh}));
  const queues=add(createDesktopQueues({...opts("queues"),resolveDestination:resolveQueueDestination})),rss=add(createDesktopRss(opts("rss")));
  const preferences=add(require("./preferences").createDesktopPreferences(send)),review=add(require("./browser-review").createDesktopReview(send));
  const files=add(require("./file-access").createDesktopFileAccess({request:send,refresh,...fileShell}));
  await refresh();
  if(Number.isInteger(heartbeatMs)&&heartbeatMs>=250&&heartbeatMs<=1000){
   const tick=()=>{if(stopping)return;heartbeatTask=send("health").then(()=>{if(!stopping){heartbeat=setTimeout(tick,heartbeatMs);heartbeat.unref?.();}},error=>{if(!stopping){try{onConnectionError(error);}catch{}}});};
   heartbeat=setTimeout(tick,heartbeatMs);heartbeat.unref?.();
  }
  return{compatibility:compat,library,refresh,jobs:{add:async options=>{const settings=await preferences.get();return jobs.add({...options,startImmediately:options?.startImmediately??settings.autoStartDownloads});}},actions,media,torrent:{get:torrent.get,pieces:torrent.pieces},intake,queues,rss,preferences,review,files,browser:{status:()=>send("browser.status")},
   close(){return closeTask??=(async()=>{stopping=true;clearTimeout(heartbeat);await heartbeatTask;const results=await Promise.allSettled(parts.filter(p=>p!==library).map(p=>Promise.resolve().then(()=>p.close?.())));await library.close();await send.close();preview?.close();if(results.some(r=>r.status==="rejected"))throw Error("Desktop runtime shutdown incomplete");})();}};
 }catch(e){await Promise.allSettled(parts.map(p=>Promise.resolve().then(()=>p.close?.())));await send.close();preview?.close();throw e;}
}
module.exports={createDesktopRuntime};