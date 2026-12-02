// Tray-only housekeeping. Never stop the supervisor, browser bridge,
// scheduled work or a worker that still owns a live/paused transfer.
class DeepIdleController {
  constructor({canIdle, release, graceMs=8000, sweepMs=60000,
    schedule=setTimeout, cancel=clearTimeout, onError=()=>{}}) {
    Object.assign(this,{canIdle,release,graceMs,sweepMs,schedule,cancel,onError});
    this.timer=null;
    this.closed=false;
    this.idle=false;
  }
  update() {
    if(this.closed || !this.canIdle()) {
      if(this.timer!==null) this.cancel(this.timer);
      this.timer=null;this.idle=false;
      return;
    }
    if(this.timer===null) this.arm(this.idle?this.sweepMs:this.graceMs);
  }
  arm(ms) {
    this.timer=this.schedule(()=>{
      this.timer=null;
      if(this.closed || !this.canIdle()) {this.idle=false;return;}
      this.idle=true;
      // Housekeeping is synchronous at the admission boundary. Detached idle
      // children may exit asynchronously; new requests never wait for them.
      try { Promise.resolve(this.release()).catch(this.onError); }
      catch(error){this.onError(error);}
      this.update();
    },ms);
    this.timer?.unref?.();
  }
  close() {
    this.closed=true;
    if(this.timer!==null)this.cancel(this.timer);
    this.timer=null;this.idle=false;
  }
}
module.exports={DeepIdleController};
