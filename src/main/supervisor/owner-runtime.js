"use strict";
const {parseRequest,validResult,parseReply,SupervisorError}=require("./protocol");
const {createReadModel}=require("./read-model"),{createControl}=require("./control"),{createMediaAnalysis}=require("./media-analysis"),{createMediaPreview}=require("./media-preview"),{createTorrentControl}=require("./torrent-control"),{createTorrentSourceResolver}=require("./torrent-source"),{createQueuesControl}=require("./queues-control"),{createRssControl}=require("./rss-control"),{createTransferActions}=require("./transfer-actions");
const mutations=new Map([
 ["control.add","control.job-status"],["media.download","media.download-status"],["media.subtitle-download","media.download-status"],["media.batch","media.batch-status"],["torrent.admission-add","torrent.admission-status"],["actions.submit","actions.status"],["queues.submit","queues.status"],["rss.submit","rss.status"],["preferences.submit","preferences.status"],["review.submit","review.status"],["files.submit","files.status"]
]);
async function createOwnerRuntime(services,{loadPoster,resolveSource,preview:enablePreview=true,compatibility=false,compatibilityDesktop=null}={}){
 const manager=services.manager,controllers=[];
 let closing=false,closeTask,held=null,preview;
 const fail=code=>{throw new SupervisorError(code);};
 const add=c=>{controllers.push(c);return c;};
 try{
  if(enablePreview)preview=await createMediaPreview();
  const read=createReadModel(manager,{enableUnified:true,enableIncremental:true,listQueues:()=>services.downloadQueues.list()});
  add(read);
  const file=add(createControl(manager,{enableJobs:true}));
  const media=add(createMediaAnalysis(services.mediaDetector,{manager,preview,...(loadPoster?{loadPoster}:{})}));
  const torrent=add(createTorrentControl(manager,{enableAdmission:true,resolveSource:resolveSource||createTorrentSourceResolver()}));
  const queues=add(createQueuesControl(services.downloadQueues)),rss=add(createRssControl(services.torrentFeeds)),actions=add(createTransferActions(manager));
  const preferences=services.settings?add(require("./preferences").createPreferences(services.settings)):null;
  const review=Array.isArray(services.pendingBrowserRequests)?add(require("./browser-review").createBrowserReview(services)):null;
  const files=add(require("./file-access").createFileAccess(manager));
  const destinations=require("./destination-wire").createDestinationBroker({approveTorrentDestination:torrent.approveDestination,approveQueueDestination:queues.approveDestination});
  const compat=compatibility?add(require("./compatibility").createCompatibility(services,{desktop:compatibilityDesktop})):null;
  function route(req){
   const op=req.op;
   if(op==="control.info"||op==="control.add"||op==="control.job-status")return file;
   if(op.startsWith("control."))fail("NOT_FOUND");
   if(op==="torrent.submit"||op==="torrent.status")fail("NOT_FOUND");
   if(op.startsWith("torrent."))return torrent;
   if(op.startsWith("media."))return media;
   if(op.startsWith("queues."))return queues;
   if(op.startsWith("rss."))return rss;
   if(op.startsWith("actions."))return actions;
   if(op.startsWith("preferences.")){if(!preferences)fail("NOT_FOUND");return preferences;}
   if(op.startsWith("review.")){if(!review)fail("NOT_FOUND");return review;}
   if(op.startsWith("files."))return files;
   if(op.startsWith("compat.")){if(!compat)fail("NOT_FOUND");return compat;}
   if(op.startsWith("destinations."))return destinations;
   if(op==="browser.status"){if(!services.wsServer)fail("NOT_FOUND");return{handle:()=>require("./browser-status").projectStatus(services.wsServer)};}
   return {handle:read};
  }
  function checked(req,controller){
   const result=controller.handle(req);
   // Validate both frame budget and request correlation at the single dispatch boundary.
   return parseReply({v:1,id:req.id,ok:true,result},req);
  }
  function handle(input){
   if(closing)fail("UNAVAILABLE");
   const req=parseRequest(input),controller=route(req),statusOp=mutations.get(req.op);
   if(statusOp&&held){
    const status=checked(held.req,held.controller);
    if(status.state!=="pending")held=null;
    else if(held.req.args.commandId!==req.args.commandId||held.controller!==controller||held.op!==req.op)fail("BUSY");
   }
   if(statusOp){
    const a=req.args,statusArgs={epoch:a.epoch,commandId:a.commandId,...(a.jobId?{jobId:a.jobId}:{})};
    const result=checked(req,controller);
    if(result.state==="pending")held={controller,op:req.op,req:{v:1,id:req.id,op:statusOp,args:statusArgs}};
    return result;
   }
   return checked(req,controller);
  }
  return{handle,hasPending:()=>!!compat?.busy()||(held?checked(held.req,held.controller).state==="pending":false),approveTorrentDestination:torrent.approveDestination,approveQueueDestination:queues.approveDestination,
   close(){return closeTask??=(async()=>{closing=true;const results=await Promise.allSettled(controllers.map(c=>Promise.resolve().then(()=>c.close?.())));await preview?.close();if(results.some(r=>r.status==="rejected"))throw Error("Supervisor shutdown incomplete");})();}};
 }catch(e){await Promise.allSettled(controllers.map(c=>Promise.resolve().then(()=>c.close?.())));await preview?.close();throw e;}
}
module.exports={createOwnerRuntime};