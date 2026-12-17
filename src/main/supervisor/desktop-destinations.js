"use strict";
// Trusted desktop/main callbacks must be backed by the owner, never by a
// renderer-accessible arbitrary-path grant endpoint.
function createDesktopDestinations({dialogs,approveTorrentDestination,approveQueueDestination}){
 return {
  async resolveTorrentDestination(folder){return approveTorrentDestination(await dialogs.consumeFolder(folder));},
  async resolveQueueDestination(queueId,{defaultDownloadPath,destinationRules}){
   if(typeof defaultDownloadPath!=="string"||!destinationRules||Object.getPrototypeOf(destinationRules)!==Object.prototype)throw Error("Choose approved queue destinations.");
   const entries=Object.entries(destinationRules),allowed=["Video","Audio","Images","Documents","Archives","Applications","Torrents","Other"];
   if(entries.some(([category,folder])=>!allowed.includes(category)||typeof folder!=="string"))throw Error("Invalid destination rules.");
   const approved=new Map();
   for(const folder of new Set([defaultDownloadPath,...entries.map(([,v])=>v)]))approved.set(folder,await dialogs.consumeFolder(folder));
   const root=await approveQueueDestination(queueId,approved.get(defaultDownloadPath)),rules={};
   for(const [category,folder] of entries)rules[category]=await approveQueueDestination(queueId,approved.get(folder));
   return{root,rules};
  }
 };
}
module.exports={createDesktopDestinations};