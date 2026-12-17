"use strict";
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs/promises");
const {chromium}=require("@playwright/test");
const {launchOptions}=require("./browser-launch");
const root=path.resolve(__dirname,"..");
const svg='<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" stroke="currentColor"/></svg>';
const button=(label)=>'<button class="icon-button" aria-label="'+label+'">'+svg+'</button>';
async function run(){
 const browser=await chromium.launch(await launchOptions());
 const out=path.join(root,".downbound-work","responsive-refinement");
 await fs.mkdir(out,{recursive:true});
 try{
  const page=await browser.newPage({viewport:{width:900,height:700},reducedMotion:"reduce"});
  await page.setContent('<main class="fixture-workspace"><article class="download-row status-completed"><div class="row-select"><input type="checkbox"></div><div class="file-icon">'+svg+'</div><div class="file-info"><div class="filename">Very long filename for a completed media download.mp4</div><div class="file-source">example.invalid</div></div><div class="transfer-progress"><div class="transfer-numbers"><span>128 MB</span><span class="transfer-percent">100%</span></div></div><div class="status-badge completed">'+svg+'<span class="row-status-text">Completed successfully</span></div><div class="row-actions">'+["Send to torrents","Show in folder","Open file","More actions"].map(button).join("")+'</div></article><section class="media-page"><div class="media-search">'+svg+'<div class="media-field"><input id="media-url" type="url" placeholder="Paste media URL"></div><button class="button primary" type="submit">Analyze</button><button class="button" type="button">Load playlist</button></div></section></main>');
  await page.addStyleTag({path:path.join(root,"src","renderer","index.css")});
  await page.addStyleTag({content:".fixture-workspace{container:workspace / inline-size; margin:24px auto;display:block}.fixture-workspace .media-page{margin-top:24px;display:block}"});
  for(const direction of ["ltr","rtl"]){
   for(const width of [590,440,350,340,280]){
    await page.evaluate(({width,direction})=>{document.documentElement.dir=direction;document.querySelector(".fixture-workspace").style.width=width+"px";},{width,direction});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const m=await page.evaluate(()=>{
     const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
     const row=document.querySelector(".download-row"),status=row.querySelector(".status-badge"),actions=row.querySelector(".row-actions"),form=document.querySelector(".media-search");
     return {row:rect(row),status:rect(status),actions:rect(actions),label:rect(status.querySelector("span")),buttons:[...actions.querySelectorAll("button")].map(rect),form:rect(form),media:[...form.querySelectorAll(":scope > button")].map(rect),input:rect(form.querySelector("input"))};
    });
    const overlap=(a,b)=>a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1;
    const contains=(a,b)=>b.left>=a.left-1&&b.right<=a.right+1;
    assert.ok(!overlap(m.status,m.actions),direction+" "+width+" status/action overlap");
    assert.ok(m.label.width>=20,direction+" "+width+" unreadable status");
    for(const b of m.buttons)assert.ok(contains(m.row,b)&&b.width>=29&&b.height>=29,direction+" "+width+" clipped row button");
    for(const b of m.media)assert.ok(contains(m.form,b)&&b.width>=50&&b.height>=29,direction+" "+width+" clipped media button");
    assert.ok(!overlap(...m.media),direction+" "+width+" overlapping media buttons");
    assert.ok(m.input.width>=100,direction+" "+width+" narrow input");
    if(width>340)assert.ok(m.media[0].top<m.media[1].bottom-1&&m.media[1].top<m.media[0].bottom-1,direction+" "+width+" media actions should share a row: "+JSON.stringify(m.media));
    await page.screenshot({path:path.join(out,"fixture-"+direction+"-"+width+".png")});
    console.log("PASS "+direction+" workspace "+width+"px");
   }
  }
 }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
