(() => {
  "use strict";
  const api=globalThis.browser||globalThis.chrome, $=id=>document.getElementById(id);
  const {imageUrl,filterImages}=globalThis.DownboundImageCollection;
  let items=[], tab, selected=new Set(), busy=false, scanned=false, uncertain=new Set(), sent=new Set();
  const enabled=()=>$("extension-enabled").checked;
  const filtered=()=>filterImages(items,{query:$("image-search").value,min:Number($("image-min").value),format:$("image-format").value,orientation:$("image-orientation").value,sort:$("image-sort").value});
  const name=item=>{try{return item.label||decodeURIComponent(new URL(item.url).pathname.split("/").pop())||"Image"}catch{return "Image"}};
  function controls(){
    const visible=filtered();
    $("image-count").textContent=visible.length+" of "+items.length+" images";
    $("save-images").textContent="Download selected ("+selected.size+")";
    $("save-images").disabled=busy||!enabled()||!selected.size;
    $("scan-images").disabled=busy||!enabled();
    $("gallery-pages").disabled=busy||!enabled()||!tab||!tab.nextPage;
    $("select-images").disabled=busy||!enabled()||!visible.some(i=>!uncertain.has(i.url)&&!sent.has(i.url)&&!selected.has(i.url))||selected.size>=50;
    $("clear-images").disabled=busy||!selected.size;
  }
  function render(){
    const grid=$("image-grid");grid.replaceChildren();
    const visible=filtered();
    for(const item of visible){
      const tile=document.createElement("label");tile.className="image-tile";
      const input=document.createElement("input");input.type="checkbox";input.checked=selected.has(item.url);
      input.disabled=busy||!enabled()||uncertain.has(item.url)||sent.has(item.url)||(!input.checked&&selected.size>=50);
      input.setAttribute("aria-label","Select "+name(item));
      const img=document.createElement("img");img.alt="";img.loading="lazy";img.referrerPolicy="no-referrer";
      img.addEventListener("error",()=>{img.hidden=true;preview.textContent="Preview unavailable"},{once:true});
      const preview=document.createElement("span");preview.className="image-preview";preview.append(img);
      img.src=item.url;
      const caption=document.createElement("span");caption.className="image-caption";
      const title=document.createElement("strong");title.textContent=name(item);title.title=name(item);
      const meta=document.createElement("small");meta.textContent=sent.has(item.url)?"Sent to Downbound":uncertain.has(item.url)?"Check desktop queue":item.width&&item.height?item.width+" × "+item.height:item.source+" · Size unknown";
      caption.append(title,meta);tile.append(preview,input,caption);
      input.onchange=()=>{
        if(input.checked&&selected.size<50)selected.add(item.url);else selected.delete(item.url);
        input.checked=selected.has(item.url);
        for(const checkbox of grid.querySelectorAll("input[type=checkbox]"))
          if(!checkbox.checked && checkbox.dataset.available==="true")checkbox.disabled=busy||!enabled()||selected.size>=50;
        controls();
      };
      input.dataset.available=String(!uncertain.has(item.url)&&!sent.has(item.url));
      grid.append(tile);
    }
    controls();
  }
  async function scan(){
    if(busy||!enabled())return;
    busy=true;controls();
    $("image-note").textContent="Scanning the current page…";
    try{
      const [current]=await api.tabs.query({active:true,currentWindow:true});
      if(!current||current.incognito||!imageUrl(current.url,current.url))throw Error("Open a normal HTTP(S) page to collect images.");
      const result=await api.tabs.sendMessage(current.id,{type:"downbound:collect-images"},{frameId:0});
      const fresh=await api.tabs.get(current.id);
      if(result?.disabled||result?.page!==current.url||fresh.url!==current.url)throw Error("Page changed or browser integration is disabled. Scan again.");
      if(!tab||tab.id!==current.id||tab.url!==current.url){sent.clear();uncertain.clear()}
      tab={...current,nextPage:result.nextPage};selected.clear();items=(result.items||[]).filter(i=>imageUrl(i.url,current.url)===i.url).slice(0,300);
      scanned=true;
      $("image-note").textContent=items.length?(result.truncated?"Showing up to 300 images from a bounded scan.":"Select images."):"No images found. Scroll the page, then scan again.";
    }catch(error){items=[];selected.clear();$("image-note").textContent=String(error.message||error)}
    finally{busy=false;render()}
  }
  async function save(){
    if(busy||!tab||!enabled()||!selected.size)return;
    const urls=[...selected];busy=true;render();$("image-note").textContent="Sending selected images to Downbound…";
    try{
      let reply;
      try { reply=await api.runtime.sendMessage({type:"image-batch",tabId:tab.id,page:tab.url,urls}); }
      catch(error) {
        // Lost replies may represent already accepted jobs. Do not offer an
        // automatic or one-click retry for an uncertain batch.
        for(const url of urls){selected.delete(url);uncertain.add(url)}
        throw error;
      }
      if(!reply?.success)throw Error(reply?.error||"Desktop did not acknowledge the batch.");
      const results=reply.results||[];let queued=0,review=0,failed=0,unknown=0,already=0;
      for(const result of results){
        if(result.status==="queued"||result.status==="review"){selected.delete(result.url);sent.add(result.url);if(result.status==="queued")queued++;else review++}
        else if(result.status==="already-sent"){selected.delete(result.url);sent.add(result.url);already++}
        else if(result.status==="unconfirmed"){selected.delete(result.url);uncertain.add(result.url);unknown++}
        else failed++;
      }
      const remaining=urls.length-results.length;
      const notSent=results.filter(result=>result.status==="not-sent").length;
      failed-=notSent;
      $("image-note").textContent=queued+" queued · "+already+" already sent · "+review+" for review · "+failed+" failed · "+unknown+" unconfirmed · "+(remaining+notSent)+" not sent. "+(unknown?"Check the desktop queue before retrying.":"Check desktop for transfer progress.");
    }catch(error){$("image-note").textContent=String(error.message||error)+" Check the desktop queue before retrying."}
    finally{busy=false;render()}
  }
  $("gallery-pages").onclick=async()=>{
    if(busy||!tab?.nextPage||!enabled())return;
    if(!globalThis.confirm("Queue matching images from this page and up to four declared next pages? Maximum 50 per page. Only continue for images you have permission to save."))return;
    busy=true;render();$("image-note").textContent="Collecting matching images across pages…";
    try{const reply=await api.runtime.sendMessage({type:"gallery-pages",tabId:tab.id,page:tab.url,pages:5,confirmed:true,filters:{query:$("image-search").value,min:Number($("image-min").value),format:$("image-format").value,orientation:$("image-orientation").value,sort:$("image-sort").value}});if(!reply?.success)throw Error(reply?.error||"Gallery response unavailable.");$("image-note").textContent=reply.pages+" pages · "+reply.queued+" queued · "+reply.review+" for review · "+reply.already+" already sent · "+reply.failed+" failed · "+reply.uncertain+" uncertain. "+reply.reason+(reply.truncated?" Some pages exceeded scan or batch limits.":"");}catch(error){$("image-note").textContent=String(error.message||error)+" Check the desktop queue before retrying."}finally{busy=false;render()}
  };
  $("scan-images").onclick=scan;$("save-images").onclick=save;
  $("select-images").onclick=()=>{for(const i of filtered()){if(selected.size>=50)break;if(!sent.has(i.url)&&!uncertain.has(i.url))selected.add(i.url)}render()};
  $("clear-images").onclick=()=>{selected.clear();render()};
  for(const id of ["image-search","image-min","image-format","image-orientation","image-sort"])$(id).addEventListener("input",render);
  $("extension-enabled").addEventListener("change",render);
  api.storage.onChanged.addListener((changes,area)=>{
    if(area==="local"&&changes[globalThis.DownboundDownloadPreferences.enabledKey])
      queueMicrotask(render);
  });
  document.addEventListener("downbound:view",event=>{if(event.detail==="images"&&!scanned&&!busy)scan()});
  controls();
})();
