/* Explicit, bounded current-page image collection; no crawling or image fetches. */
(() => {
  "use strict";
  function imageUrl(value, base) {
    if (typeof value !== "string" || !value || value.length > 8192) return null;
    try {
      const u = new URL(value, base);
      if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return null;
      u.hash = "";
      return u.href;
    } catch { return null; }
  }
  function bestResponsiveImage(node, base) {
    const current=imageUrl(node.currentSrc||node.src,base);
    if(!current)return null;
    const original={url:current,width:node.naturalWidth,height:node.naturalHeight,source:"Image"};
    function candidates(raw){
      if(typeof raw!=="string"||raw.length>32768)return [];
      const values=raw.split(",");
      if(values.length>64)return [];
      const parsed=values.map(value=>{
        const match=/^\s*(\S+)\s+(\d+(?:\.\d+)?)(w|x)\s*$/.exec(value);
        if(!match)return null;
        const url=imageUrl(match[1],base),size=Number(match[2]),unit=match[3];
        if(!url||!Number.isFinite(size)||size<=0||(unit==="w"&&(!Number.isInteger(size)||size>32768))||(unit==="x"&&size>16))return null;
        return {url,size,unit};
      });
      if(parsed.some(x=>!x)||new Set(parsed.map(x=>x.unit)).size!==1||new Set(parsed.map(x=>x.size)).size!==parsed.length)return [];
      return parsed;
    }
    // Only a source list containing the browser's actual currentSrc is eligible.
    const lists=[node.getAttribute?.("srcset")||node.srcset];
    if(node.parentElement?.tagName==="PICTURE")for(const source of node.parentElement.children){
      if(source===node)break;
      if(source.tagName==="SOURCE")lists.push(source.getAttribute("srcset"));
    }
    const matching=lists.map(candidates).filter(list=>list.some(item=>item.url===current));
    if(matching.length!==1)return original;
    const list=matching[0],selected=list.find(item=>item.url===current),best=list.reduce((a,b)=>a.size>b.size?a:b);
    if(best.url===current||best.size<=selected.size)return original;
    return {url:best.url,width:null,height:null,source:"Advertised larger image"};
}
  function nextGalleryPage(doc){
  const current=imageUrl(doc.location?.href||doc.baseURI,doc.baseURI);
  if(!current)return null;
  const urls=new Set();
  for(const node of doc.querySelectorAll('link[rel~="next"][href],a[rel~="next"][href]')){
   const next=imageUrl(node.getAttribute("href"),doc.baseURI);
   if(!next||next===current||new URL(next).origin!==new URL(current).origin)return null;
   urls.add(next);
   if(urls.size>1)return null;
  }
  return urls.size===1?[...urls][0]:null;
 }
  function collectImages(doc, {limit = 300, nodeLimit = 6000} = {}) {
    const page = doc.location?.href || doc.baseURI;
    if (!imageUrl(page, page)) return {items: [], truncated: false};
    const items = new Map();
    let truncated = false;
    const add = (raw, width, height, label, source) => {
      const url = imageUrl(raw, doc.baseURI);
      if (!url) return;
      if (items.has(url)) {
        if (width > 0 && height > 0 && !items.get(url).width)
          Object.assign(items.get(url), {width,height,source});
        return;
      }
      if (items.size >= limit) { truncated = true; return; }
      items.set(url, {url,width:width>0?width:null,height:height>0?height:null,label:String(label||"").slice(0,180),source});
    };
    const view = doc.defaultView;
    const walker = doc.createTreeWalker(doc.documentElement, 1);
    let node = walker.currentNode, scanned = 0;
    while (node && scanned < nodeLimit && items.size < limit) {
      scanned++;
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && !node.closest("[hidden],[aria-hidden='true']")) {
        const style = view.getComputedStyle(node);
        if (style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity)>0) {
          if (node.tagName === "IMG" && node.complete && node.naturalWidth > 0)
            { add(node.currentSrc || node.src,node.naturalWidth,node.naturalHeight,node.alt,"Image"); const best=bestResponsiveImage(node,doc.baseURI); if(best&&best.source!=="Image")add(best.url,best.width,best.height,node.alt,best.source); }
          // Only actual computed backgrounds; no raw HTML scraping or speculative URLs.
          for (const match of String(style.backgroundImage||"").matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi))
            add(match[1]||match[2]||match[3]?.trim(),null,null,"","Background");
        }
      }
      node = walker.nextNode();
    }
    if (node) truncated = true;
    return {items:[...items.values()],truncated};
  }
  function filterImages(items,{query="",min=0,format="all",orientation="all",sort="page"}={}) {
    const needle=query.trim().toLowerCase();
    const filtered=items.filter(item=>{
      const pathname=new URL(item.url).pathname;
      const ext=pathname.split(".").at(-1)?.toLowerCase();
      const type=ext==="jpeg"?"jpg":ext;
      const known=item.width>0&&item.height>0;
      const shape=!known?"unknown":item.width===item.height?"square":item.width>item.height?"landscape":"portrait";
      return (!needle||(item.label+" "+pathname).toLowerCase().includes(needle)) &&
        (!min||(item.width>=min&&item.height>=min)) && (format==="all"||type===format) &&
        (orientation==="all"||shape===orientation);
    });
    if(sort==="largest")filtered.sort((a,b)=>(b.width*b.height||0)-(a.width*a.height||0));
    if(sort==="smallest")filtered.sort((a,b)=>(a.width*a.height||Infinity)-(b.width*b.height||Infinity));
    return filtered;
  }
  const exported={imageUrl,collectImages,filterImages,bestResponsiveImage,nextGalleryPage};
  globalThis.DownboundImageCollection=exported;
  if(typeof module==="object"&&module.exports)module.exports=exported;
})();
