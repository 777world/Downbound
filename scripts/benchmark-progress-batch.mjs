import { performance } from "node:perf_hooks";
import { createStore } from "zustand/vanilla";
import { applyProgressBatch } from "../src/renderer/stores/progress-batch.mjs";
import fs from "node:fs";
const rounds=5000;
function setup(activeCount, subscribers){
 const ids=Array.from({length:activeCount},(_,i)=>String(i));
 const store=createStore(()=>({downloadsById:new Map(ids.map(id=>[id,{}])),progressById:{}}));
 let notifications=0,selectors=0;
 for(let j=0;j<subscribers;j++)store.subscribe(s=>{selectors++;void s.progressById[ids[j%ids.length]];});
 store.subscribe(()=>{notifications++;});
 return {store,ids,counts:()=>({notifications,selectors})};
}
function old(state,id,data){
 if(!state.downloadsById.has(id))return state;
 const previous=state.progressById[id]||{};
 const next={...previous,...data};
 if(Object.keys(data).every(key=>Object.is(previous[key],data[key])))return state;
 return {progressById:{...state.progressById,[id]:next}};
}
function run(mode,activeCount,subscribers,loops){
 const {store,ids,counts}=setup(activeCount,subscribers);
 const start=performance.now();
 for(let t=0;t<loops;t++){
   const updates=ids.map(id=>({id,downloadedSize:t*65536,speed:123456+t}));
   if(mode==="old")for(const {id,...data} of updates)store.setState(s=>old(s,id,data));
   else store.setState(s=>applyProgressBatch(s,updates));
 }
 const elapsedMs=performance.now()-start;
 if(Object.values(store.getState().progressById).some(x=>x.downloadedSize!==(loops-1)*65536))throw Error("state mismatch");
 return {elapsedMs,...counts()};
}
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
const results=[];
for(const active of [8,12]){
 for(const mode of ["old","new"])run(mode,active,40,500);
 const trials={old:[],new:[]};
 for(let i=0;i<5;i++)for(const mode of i%2?["new","old"]:["old","new"])trials[mode].push(run(mode,active,40,rounds));
 results.push({active,rounds,subscribers:40,oldMedianMs:median(trials.old.map(t=>t.elapsedMs)),newMedianMs:median(trials.new.map(t=>t.elapsedMs)),trials});
}
console.log(JSON.stringify(results,null,2));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(results,null,2));
