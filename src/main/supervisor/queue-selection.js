"use strict";
const validQueueId=id=>id==="default"||typeof id==="string"&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const queueKeys=a=>a&&Object.hasOwn(a,"queueId")?["queueId"]:[];
const validQueueOption=a=>!Object.hasOwn(a,"queueId")||validQueueId(a.queueId);
const queueExists=(manager,id)=>id===undefined||id==="default"||validQueueId(id)&&manager?.queueConfigs instanceof Map&&manager.queueConfigs.has(id);
const queueOption=id=>id!==undefined&&id!=="default"?{queueId:id}:{};
module.exports={validQueueId,queueKeys,validQueueOption,queueExists,queueOption};