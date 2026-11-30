"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {imageUrl,collectImages,filterImages}=require("../src/extension/image-collection");
const page="https://example.test/gallery/";
function fixture(){
 const node=(tag,opts={})=>({tagName:tag,getBoundingClientRect:()=>({width:100,height:100}),closest:()=>null,style:{visibility:"visible",display:"block",opacity:"1",backgroundImage:"none"},...opts});
 const image=node("IMG",{complete:true,naturalWidth:1200,naturalHeight:800,currentSrc:page+"hero.jpg",src:page+"small.jpg",alt:"Hero"});
 const background=node("DIV",{style:{visibility:"visible",display:"block",opacity:"1",backgroundImage:'url("'+page+'background.webp")'}});
 const nodes=[image,background,node("IMG",{...image,currentSrc:page+"hero.jpg#duplicate"}),node("IMG",{...image,currentSrc:"data:image/png;base64,ABC"}),node("IMG",{...image,currentSrc:page+"hidden.png",closest:()=>({})}),node("IMG",{...image,complete:false,currentSrc:page+"unloaded.png"})];
 return {location:{href:page},baseURI:page,documentElement:nodes[0],defaultView:{getComputedStyle:n=>n.style},createTreeWalker:()=>{let i=0;return {currentNode:nodes[0],nextNode:()=>nodes[++i]}}};
}
test("collects loaded responsive images and rendered backgrounds, deduplicates, ignores hidden and unsupported URLs",()=>{
 const result=collectImages(fixture());
 assert.deepEqual(result.items.map(i=>i.url),[page+"hero.jpg",page+"background.webp"]);
 assert.deepEqual(result.items.map(i=>[i.width,i.height]),[[1200,800],[null,null]]);
 assert.equal(result.truncated,false);
 assert.equal(collectImages(fixture(),{limit:1}).truncated,true);
 assert.equal(collectImages(fixture(),{nodeLimit:1}).items.length,1);
});
test("image collection never accepts active schemes or embedded credentials",()=>{
 for(const bad of ["javascript:alert(1)","blob:https://example.test/id","data:image/png;base64,AA","file:///test","https://user:password@example.test/a.png"])assert.equal(imageUrl(bad,page),null);
 assert.equal(imageUrl("hero.jpg#one",page),page+"hero.jpg");
});
test("size, name and format filters use intrinsic dimensions without inventing CSS background dimensions",()=>{
 const {items}=collectImages(fixture());
 assert.equal(filterImages(items,{min:512}).length,1);
 assert.equal(filterImages(items,{min:1024}).length,0);
 assert.equal(filterImages(items,{format:"webp"})[0].source,"Background");
 assert.equal(filterImages(items,{query:"HERO"})[0].label,"Hero");
});

test("orientation filters and pixel-area ordering preserve input and handle unknown sizes",()=>{
 const items=[{url:page+"unknown.webp",label:"",width:null,height:null},{url:page+"small.png",label:"",width:32,height:32},{url:page+"portrait.jpg",label:"",width:800,height:1200},{url:page+"landscape.jpg",label:"",width:1920,height:1080}];
 assert.deepEqual(filterImages(items,{orientation:"portrait"}),[items[2]]);
 assert.deepEqual(filterImages(items,{orientation:"landscape"}),[items[3]]);
 assert.deepEqual(filterImages(items,{orientation:"square"}),[items[1]]);
 assert.deepEqual(filterImages(items,{orientation:"unknown"}),[items[0]]);
 assert.deepEqual(filterImages(items,{sort:"largest"}),[items[3],items[2],items[1],items[0]]);
 assert.deepEqual(filterImages(items,{sort:"smallest"}),[items[1],items[2],items[3],items[0]]);
 assert.equal(items[0].width,null);
});
