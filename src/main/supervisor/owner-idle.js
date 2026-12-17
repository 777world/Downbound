"use strict";

// One non-blocking housekeeping timer for the long-lived owner. The services
// retain authority over paused transfers, live workers and expiring caches.
function startOwnerIdleMaintenance({canIdle,release,intervalMs=60000,
  schedule=setInterval,cancel=clearInterval,onError=()=>{}}){
  let closed=false,pending=null;
  const tick=()=>{
    if(closed||pending)return pending;
    // Establish single-flight ownership before invoking user-supplied callbacks.
    pending=Promise.resolve().then(()=>{
      if(!closed&&canIdle())return release();
    }).catch(()=>{try{onError();}catch{/* diagnostics must not break maintenance */}})
      .finally(()=>{pending=null;});
    return pending;
  };
  const timer=schedule(tick,intervalMs);
  timer?.unref?.();
  return {
    async close(){
      if(!closed){closed=true;cancel(timer);}
      await pending;
    }
  };
}
module.exports={startOwnerIdleMaintenance};
