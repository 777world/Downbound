const test=require("node:test"),assert=require("node:assert/strict"),{EventEmitter}=require("node:events"),path=require("node:path");
const {verifiedPieceMap}=require("../src/main/engine/piece-map");
const {createPauseUndo}=require("../src/main/engine/pause-undo");
const {validateSetting,defaults}=require("../src/main/settings/schema");
test("recipes accept bounded named preferences and reject URL/credential fields, duplicates and relative paths",()=>{
 const recipe={name:"Work",folder:path.resolve("downloads"),queueId:"default",startPaused:true};
 assert.deepEqual(defaults("downloads").downloadRecipes,[]);
 assert.deepEqual(validateSetting("downloadRecipes",[recipe]),[recipe]);
 for(const invalid of [[{...recipe,url:"https://example.com"}],[{...recipe,folder:"relative"}],[recipe,{...recipe,name:"work"}],[{...recipe,startPaused:"yes"}]])assert.throws(()=>validateSetting("downloadRecipes",invalid));
});
test("piece map uses exact bitfield positions and refuses absent or huge metadata",()=>{
 const map=verifiedPieceMap({pieces:Array(300),bitfield:{get:i=>i%3===0}});
 assert.equal(map.total,300);assert.equal(map.verified,100);assert.equal(map.cells.length,128);
 assert.equal(map.cells.reduce((n,c)=>n+c.total,0),300);assert.equal(map.cells.reduce((n,c)=>n+c.verified,0),100);
 assert.equal(verifiedPieceMap({pieces:{length:250001},bitfield:{get:()=>true}}),null);
 assert.equal(verifiedPieceMap({pieces:[1]}),null);
});
test("pause undo is single-use, expiring, and invalidated by changed transfer state",async()=>{
 let now=0;const m=new EventEmitter();const item={id:"x",status:"downloading",updatedAt:"0"};m.items=new Map([["x",item]]);
 m.pause=async()=>{if(item.status!=="downloading")return false;item.status="paused";m.emit("changed");return true;};
 m.resume=()=>{item.status="downloading";m.emit("changed");return true;};
 const undo=createPauseUndo(m,{now:()=>now,ttl:100});
 let {token}=await undo.pause("x");assert.ok(token);assert.equal(undo.undo(token),true);assert.equal(undo.undo(token),false);
 ({token}=await undo.pause("x"));now=101;assert.equal(undo.undo(token),false);
 item.status="downloading";({token}=await undo.pause("x"));item.status="completed";m.emit("changed");assert.equal(undo.undo(token),false);
});

