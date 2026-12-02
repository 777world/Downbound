const test=require("node:test"),assert=require("node:assert/strict");
const {DeepIdleController}=require("../src/main/deep-idle");
const {MediaDetector}=require("../src/main/media/MediaDetector");
const {YtDlpWrapper}=require("../src/main/media/YtDlpWrapper");
const {configureLazyAutoUpdater}=require("../src/main/auto-updater");
const {TransferWorker}=require("../src/main/engine/transfer-worker");
function fixture(){
 let eligible=false, releases=0;const tasks=new Map();let next=0;
 const idle=new DeepIdleController({canIdle:()=>eligible,release:()=>{releases++},schedule:(cb,ms)=>{const id=++next;tasks.set(id,{cb,ms});return id},cancel:id=>tasks.delete(id)});
 return {idle,tasks,allow(v){eligible=v;idle.update()},count:()=>releases,fire(){assert.equal(tasks.size,1);const [id,t]=tasks.entries().next().value;tasks.delete(id);t.cb();return t.ms}};
}
test("tray idle waits for grace, coalesces repeated activity events, sweeps periodically, cancels on wake",()=>{
 const f=fixture();f.allow(true);f.idle.update();assert.equal(f.tasks.size,1);assert.equal(f.count(),0);assert.equal(f.fire(),8000);assert.equal(f.count(),1);
 assert.equal(f.fire(),60000);assert.equal(f.count(),2);f.allow(false);assert.equal(f.tasks.size,0);assert.equal(f.idle.idle,false);
 f.allow(true);assert.equal(f.fire(),8000);f.idle.close();f.allow(true);assert.equal(f.tasks.size,0);
});
test("a transfer or visible window interrupts pending idle admission",()=>{
 const f=fixture();f.allow(true);const pending=[...f.tasks.values()][0];f.allow(false);pending.cb();assert.equal(f.count(),0);assert.equal(f.tasks.size,0);f.idle.close();
});
test("valid browser quality picks survive idle; expired records and raw media metadata are removed without touching requests",()=>{
 const m=new MediaDetector();const now=Date.now();const fresh={createdAt:now-1000,formats:[]};
 m.analyses.set("valid",fresh);m.analyses.set("expired",{createdAt:now-31*60*1000});const active={};m.activeAnalyses.set("active",active);
 m.ytdlp.mediaInfo.set("youtube:stale",{fetchedAt:now-61000,info:{}});m.ytdlp.mediaInfo.set("youtube:fresh",{fetchedAt:now-1000,info:{}});
 m.ytdlp.mediaInfoRequests.set("ongoing",active);
 m.releaseIdleMetadata();
 assert.equal(m.analysis("valid"),fresh);assert.equal(m.analyses.has("expired"),false);
 assert.equal(m.activeAnalyses.get("active"),active);assert.equal(m.ytdlp.mediaInfoRequests.get("ongoing"),active);
 assert.equal(m.ytdlp.mediaInfo.has("youtube:stale"),false);assert.equal(m.ytdlp.mediaInfo.has("youtube:fresh"),true);
});
test("raw media cache uses original provider-specific expiration",()=>{
 const w=new YtDlpWrapper();const now=Date.now();for(const [key,age] of [["facebook:one",11000],["instagram:two",9000],["tiktok:three",299000],["youtube:four",60000]])w.mediaInfo.set(key,{fetchedAt:now-age});
 w.releaseExpiredMediaInfo(now);assert.deepEqual([...w.mediaInfo.keys()],["instagram:two","tiktok:three"]);
});
test("updater stays unloaded until requested and preserves a single initialized instance",async()=>{
 let calls=0;const u=configureLazyAutoUpdater({},()=>{calls++;return {getState:()=>({status:"current"}),check:async()=>true,download:()=>2,install:()=>3}});
 assert.deepEqual(u.getState(),{status:"idle"});assert.equal(calls,0);assert.equal(await u.check(),true);assert.equal(u.getState().status,"current");assert.equal(u.download(),2);assert.equal(u.install(),3);assert.equal(calls,1);
});
test("idle retirement cannot disconnect a retained paused torrent or pending worker command",async()=>{
 const w=new TransferWorker("torrent");let closes=0;w.child={};w.close=async()=>{closes++;w.child=null};
 w.jobs.set("paused",{keepTorrentPaused:true});assert.equal(await w.retireIfIdle(),false);assert.equal(closes,0);
 w.jobs.clear();assert.equal(await w.retireIfIdle(),true);assert.equal(closes,1);
 assert.equal(await w.retireIfIdle(),false);
});
