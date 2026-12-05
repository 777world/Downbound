(() => {
  const providers = [
    ["ChatGPT", ["chatgpt.com", "chat.openai.com"]],
    ["Claude", ["claude.ai"]],
    ["Perplexity", ["perplexity.ai"]],
    ["Suno", ["suno.com", "suno.ai"]],
    ["Gemini", ["gemini.google.com"]],
    ["Google AI Studio", ["aistudio.google.com"]],
    ["Copilot", ["copilot.microsoft.com", "designer.microsoft.com"]],
    ["DeepSeek", ["deepseek.com"]],
    ["Grok", ["grok.com"]],
    ["Mistral", ["mistral.ai"]],
    ["Meta AI", ["meta.ai"]],
    ["Midjourney", ["midjourney.com"]],
    ["Adobe Firefly", ["firefly.adobe.com"]],
    ["Runway", ["runwayml.com"]],
    ["Kling AI", ["klingai.com"]],
    ["Pika", ["pika.art"]],
    ["Luma", ["lumalabs.ai"]],
    ["Ideogram", ["ideogram.ai"]],
    ["Leonardo", ["leonardo.ai"]],
    ["ElevenLabs", ["elevenlabs.io"]],
    ["Higgsfield", ["higgsfield.ai"]],
    ["Krea", ["krea.ai"]],
    ["PixVerse", ["pixverse.ai"]],
    ["Hailuo", ["hailuoai.video"]],
    ["OpenArt", ["openart.ai"]],
    ["Canva", ["canva.com"]],
    ["Freepik", ["freepik.com"]],
  ];

  function matchesHost(host, domain) {
    return host === domain || host.endsWith("." + domain);
  }

  function providerFor(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:") return null;
      for (const [provider, domains] of providers)
        if (domains.some((domain) => matchesHost(url.hostname, domain)))
          return provider;
    } catch {}
    return null;
  }

  function classifyOutput(page, target, mime = "", disposition = "") {
    let url;
    try {
      url = new URL(target);
      if (url.protocol !== "https:") return null;
    } catch {
      return null;
    }
    const provider = providerFor(page);
    if (
      provider === "Suno" &&
      /^cdn[0-9]*\.(?:suno\.ai|suno\.com)$/.test(url.hostname) &&
      (/^audio\//i.test(mime) || /\.(?:mp3|wav|m4a)$/i.test(url.pathname))
    )
      return { kind: "file", title: "Suno audio" };
    if (/\battachment\b/i.test(disposition)) {
      const source = provider || url.hostname.replace(/^www\./i, "");
      return { kind: "file", title: source + " file" };
    }
    if (
      provider === "ChatGPT" &&
      /^(?:[a-z0-9-]+\.)*oaiusercontent\.com$|^(?:[a-z0-9-]+\.)*oaistatic\.com$/i.test(
        url.hostname,
      )
    ) {
      const mediaType = String(mime).split(";")[0].trim().toLowerCase();
      if (/^(?:image|video|audio)\//.test(mediaType))
        return {
          kind: "file",
          title: `ChatGPT ${mediaType.split("/")[0]}`,
        };
      if (/\.(?:mp4|webm|mov|m4v|mkv|mp3|m4a|wav|flac|png|jpe?g|webp|avif|gif)(?:$)/i.test(url.pathname))
        return { kind: "file", title: "ChatGPT media file" };
    }
    return null;
  }


  function vimeoPageId(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || !["vimeo.com", "www.vimeo.com"].includes(url.hostname) ||
          url.port || url.username || url.password) return null;
      // Unlisted links include a privacy hash. Recognize the supplied route
      // without removing, guessing, or fetching the hash separately.
      const routes = [
        /^\/(\d{1,18})(?:\/[0-9a-f]{10})?\/?$/i,
        /^\/channels\/[a-z0-9_-]+\/(\d{1,18})\/?$/i,
        /^\/groups\/[a-z0-9_-]+\/videos\/(\d{1,18})\/?$/i,
        /^\/showcase\/\d{1,18}\/video\/(\d{1,18})\/?$/i,
        /^\/manage\/videos\/(\d{1,18})\/?$/i,
      ];
      return routes.map(route => route.exec(url.pathname)?.[1]).find(Boolean) || null;
    } catch { return null; }
  }

  // A quick quality request is bound to the precise current Vimeo document.
  // Preserve privacy hashes and query parameters; never infer a different post.
  function vimeoOverlaySource(value, page) {
    try {
      const source = new URL(value), current = new URL(page);
      if (source.href !== current.href || publicMediaSite(source.href) !== "vimeo") return null;
      if (source.pathname.startsWith("/manage/")) return null;
      return source.href;
    } catch { return null; }
  }

  function vimeoDownloadLink(value, page) {
    const id = vimeoPageId(page);
    if (!id) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.hostname !== "player.vimeo.com" ||
          url.port || url.username || url.password || url.hash || url.href.length > 8192) return null;
      const match = /^\/progressive_redirect\/download\/(\d+)\/[^?#]+$/i.exec(url.pathname);
      if (!match || match[1] !== id || !/\.(?:mp4|mov|m4v|webm|mkv|avi|mpeg|mpg|mxf|3gp)$/i.test(url.pathname)) return null;
      if (url.searchParams.getAll("signature").length !== 1 ||
          url.searchParams.getAll("expires").length !== 1 ||
          !url.searchParams.get("signature")) return null;
      const expiry = Number(url.searchParams.get("expires"));
      if (!Number.isSafeInteger(expiry) || expiry <= Math.floor(Date.now()/1000)) return null;
      return url.href;
    } catch { return null; }
  }

  // Only read links explicitly displayed in an open download dialog. A
  // player manifest, hidden DOM link or unrelated video is not a permission.
  function visibleVimeoOptions(doc, page) {
    if (!vimeoPageId(page)) return [];
    const visible = element => {
      if (!element?.isConnected || element.closest("[hidden],[aria-hidden='true']")) return false;
      if (typeof element.checkVisibility === "function" &&
          !element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true})) return false;
      const rect = element.getBoundingClientRect();
      const style = doc.defaultView.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" &&
        style.visibility !== "hidden" && Number(style.opacity) > 0;
    };
    const options = [];
    const seen = new Set();
    // Owner-library downloads may be offered in a menu instead of a modal.
    for (const dialog of doc.querySelectorAll('dialog[open], [role="dialog"], [role="menu"]')) {
      if (!visible(dialog)) continue;
      for (const anchor of dialog.querySelectorAll("a[href]")) {
        if (!visible(anchor)) continue;
        const url = vimeoDownloadLink(anchor.href,page);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const label = String(anchor.parentElement?.innerText || anchor.getAttribute("aria-label") || "Download")
          .replace(/\s+/g," ").trim().slice(0,120);
        options.push({url,label:label || "Download"});
        if (options.length >= 20) return options;
      }
    }
    return options;
  }

  async function verifyVimeoSelection(tabs, source, value) {
    if (!source || source.incognito || !Number.isInteger(source.id)) return null;
    const matches = tab => tab && tab.id === source.id &&
      !tab.incognito && tab.url === source.url;
    const current = await tabs.get(source.id).catch(()=>null);
    if (!matches(current) || !vimeoDownloadLink(value,current.url)) return null;
    const offered = await tabs.sendMessage(source.id,{type:"downbound:vimeo-options"},{frameId:0}).catch(()=>null);
    const latest = await tabs.get(source.id).catch(()=>null);
    if (!matches(latest) || !Array.isArray(offered?.items) ||
        !offered.items.some(option=>option?.url===value)) return null;
    return vimeoDownloadLink(value,latest.url);
  }

  function redditPostId(value) {
    try {
      const url=new URL(value);
      if(url.protocol!=="https:"||!["www.reddit.com","reddit.com","old.reddit.com"].includes(url.hostname)||url.port||url.username||url.password)return null;
      return /^\/(?:r\/[\w]+\/)?comments\/([a-z0-9]+)(?:\/[^/]+)?\/?$/i.exec(url.pathname)?.[1]?.toLowerCase()||null;
    }catch{return null;}
  }
  function redditManifest(value) {
    try{
      const url=new URL(value);
      if(url.protocol!=="https:"||url.hostname!=="v.redd.it"||url.port||url.username||url.password||url.hash||url.href.length>8192)return null;
      const match=/^\/([a-z0-9_-]{3,80})\/(DASHPlaylist\.mpd|HLSPlaylist\.m3u8)$/i.exec(url.pathname);
      return match?{url:url.href,id:match[1],type:match[2].toLowerCase().endsWith(".mpd")?"dash":"hls"}:null;
    }catch{return null;}
  }
  function redditPostManifest(doc,page) {
    const id=redditPostId(page);
    if(!id)return null;
    const cards=[...doc.querySelectorAll("shreddit-post")].filter(card=>{
      const permalink=card.getAttribute("permalink");
      const postId=card.getAttribute("id")||card.getAttribute("post-id");
      let linked=null;
      try{if(permalink)linked=redditPostId(new URL(permalink,page).href);}catch{}
      const declared=/^t3_([a-z0-9]+)$/i.exec(postId||"")?.[1]?.toLowerCase();
      return (linked===id||declared===id)&&(!linked||linked===id)&&(!declared||declared===id);
    });
    if(cards.length!==1)return null;
    const card=cards[0];
    const visible=element=>{
      if(!element.isConnected||element.closest("[hidden],[aria-hidden='true']"))return false;
      const rect=element.getBoundingClientRect(),style=doc.defaultView.getComputedStyle(element);
      return rect.width>0&&rect.height>0&&style.display!=="none"&&style.visibility!=="hidden"&&Number(style.opacity)>0&&
        rect.bottom>0&&rect.right>0&&rect.top<doc.defaultView.innerHeight&&rect.left<doc.defaultView.innerWidth;
    };
    const players=[...card.querySelectorAll("shreddit-player,shreddit-player-2,shreddit-player-static,shreddit-player-static-hlsjs,video")]
      .filter(player=>player.closest("shreddit-post")===card&&visible(player));
    const roots=players.filter(player=>!players.some(other=>other!==player&&other.contains(player)));
    if(roots.length!==1)return null;
    const player=roots[0];
    const sources=[player.getAttribute("src"),player.currentSrc,...[...player.querySelectorAll("source[src],video[src]")].map(node=>node.getAttribute("src"))];
    const manifests=sources.map(redditManifest).filter(Boolean);
    if(!manifests.length||new Set(manifests.map(item=>item.id)).size!==1)return null;
    // Never synthesize a manifest from a progressive file, poster or ID.
    return (manifests.find(item=>item.type==="dash")||manifests[0]).url;
  }

  function publicMediaSite(value) {
    try {
      const u=new URL(value),h=u.hostname,path=u.pathname;
      if(u.protocol!=="https:"||u.username||u.password||u.port||u.href.length>8192)return null;
      if(vimeoPageId(value)||(h==="player.vimeo.com"&&/^\/video\/\d{1,18}\/?$/.test(path)))return "vimeo";
      if(redditPostId(value))return "reddit";
      if((h==="twitch.tv"||h==="www.twitch.tv")&&(/^\/videos\/\d+\/?$/.test(path)||/^\/[a-z0-9_]+\/clip\/[a-z0-9_-]+\/?$/i.test(path)||/^\/[a-z0-9_]+\/?$/i.test(path)&&!/^\/(?:directory|downloads|settings|subscriptions|wallet|inventory|search|login|signup|turbo)\/?$/i.test(path)))return "twitch";
      if(h==="clips.twitch.tv"&&/^\/[a-z0-9_-]+\/?$/i.test(path))return "twitch";
      if((h==="kick.com"||h==="www.kick.com")&&(/^\/(?:video|videos)\/[a-f0-9-]+\/?$/i.test(path)||/^\/[a-z0-9_-]+\/(?:videos\/[a-f0-9-]+|clips?\/[a-z0-9_-]+)\/?$/i.test(path)||/^\/[a-z0-9_-]+\/?$/i.test(path)&&!/^\/(?:categories|browse|settings|login|signup|search)\/?$/i.test(path)))return "kick";
      if((h==="bigo.tv"||h==="www.bigo.tv")&&/^\/(?:[a-z]{2}\/)?[a-z0-9_.-]{1,80}\/?$/i.test(path)&&!/^\/(?:[a-z]{2}\/)?(?:login|signup|download|home|live|explore|search|about|privacy|terms|contact|settings|account|blog|help|support|official|bigo-streamer|en|ar|es|fr|de|ja|pt)\/?$/i.test(path))return "bigo";
      if((h==="rumble.com"||h==="www.rumble.com")&&(/^\/v[a-z0-9]+(?:-[a-z0-9_-]+)?\.html\/?$/i.test(path)||/^\/embed\/(?:[a-z0-9]+\.)?v[a-z0-9]+\/?$/i.test(path)))return "rumble";
      if((h==="streamable.com"||h==="www.streamable.com")&&/^\/(?:e\/)?[a-z0-9]{3,12}\/?$/i.test(path)&&!/^\/(?:login|signup|pricing|features|settings|videos|upload|about|privacy|terms|support|help)\/?$/i.test(path))return "streamable";
      if((h==="dailymotion.com"||h==="www.dailymotion.com")&&/^\/(?:embed\/)?video\/[a-z0-9]+(?:_[^/]+)?\/?$/i.test(path))return "dailymotion";
      if(h==="dai.ly"&&/^\/[a-z0-9]+\/?$/i.test(path))return "dailymotion";
      if(/^[a-z0-9-]+\.bandcamp\.com$/i.test(h)&&/^\/track\/[^/]+\/?$/.test(path))return "bandcamp";
      if((h==="soundcloud.com"||h==="www.soundcloud.com")&&/^\/[^/]+\/[^/]+\/?$/.test(path)&&!/^\/(?:discover|search|settings|you|upload)\//.test(path))return "soundcloud";
    }catch{}
    return null;
  }
  // Additional public video sites that the bundled yt-dlp has a dedicated
  // extractor for. Each entry is an explicit host and media-route policy:
  // unknown URLs and non-media routes never become yt-dlp targets. Unlike
  // publicMediaSite(), these sites keep the extension's Website resources scan
  // and the generic page analyzer as controlled fallbacks.
  const EXTRACTOR_SITES = Object.freeze([
    {id:"pornhub",extractors:"PornHub",key:"pornhub",host:/^(?:www\.|[a-z]{2}\.)?pornhub\.(?:com|org)$/,route:u=>(u.pathname==="/view_video.php"&&/^[a-z0-9]{6,40}$/i.test(u.searchParams.get("viewkey")||""))||/^\/embed\/[a-z0-9]{6,40}\/?$/i.test(u.pathname)},
    {id:"xvideos",extractors:"XVideos",key:"xvideos",host:/^(?:www\.)?xvideos\.com$/,route:u=>/^\/video\.?[a-z0-9]{3,40}(?:\/[^/]+)?\/?$/i.test(u.pathname)},
    {id:"youporn",extractors:"YouPorn",key:"youporn",host:/^(?:www\.)?youporn\.com$/,route:u=>/^\/(?:watch|embed)\/\d{1,12}(?:\/[^/]+)?\/?$/i.test(u.pathname)},
    {id:"redtube",extractors:"RedTube",key:"redtube",host:/^(?:www\.)?redtube\.com$/,route:u=>/^\/\d{1,12}\/?$/.test(u.pathname)},
    {id:"xhamster",extractors:"XHamster",key:"xhamster",host:/^(?:www\.)?xhamster\.com$/,route:u=>/^\/videos\/[a-z0-9_-]{3,200}\/?$/i.test(u.pathname)},
    {id:"bilibili",extractors:"BiliBili",key:"bilibili",host:/^(?:www\.)?bilibili\.com$/,route:u=>/^\/video\/(?:BV[0-9A-Za-z]{10}|av\d{1,12})\/?$/.test(u.pathname)},
    {id:"niconico",extractors:"niconico",key:"niconico",host:/^(?:www\.)?nicovideo\.jp$/,route:u=>/^\/watch\/(?:sm|so|nm)\d{1,12}\/?$/.test(u.pathname)},
    {id:"bitchute",extractors:"BitChute",key:"bitchute",host:/^(?:www\.)?bitchute\.com$/,route:u=>/^\/(?:video|embed)\/[a-z0-9]{6,20}\/?$/i.test(u.pathname)},
    {id:"ted",extractors:"TedTalk",key:"tedtalk",host:/^(?:www\.)?ted\.com$/,route:u=>/^\/talks\/[a-z0-9_]{3,200}\/?$/i.test(u.pathname)},
    {id:"odysee",extractors:"lbry",key:"lbry",host:/^odysee\.com$/,route:u=>/^\/@[^/]{1,200}\/[^/]{1,200}\/?$/.test(u.pathname)},
  ]);
  function extractorSiteEntry(value) {
    try {
      const u=new URL(value);
      if(u.protocol!=="https:"||u.username||u.password||u.port||u.href.length>8192)return null;
      const h=u.hostname.toLowerCase();
      return EXTRACTOR_SITES.find(site=>site.host.test(h)&&site.route(u))||null;
    }catch{return null;}
  }
  function extractorMediaSite(value) {
    return publicMediaSite(value)?null:extractorSiteEntry(value)?.id||null;
  }
  // The normalized yt-dlp extractor_key prefix expected for an eligible site.
  function extractorKeyFor(site) {
    return EXTRACTOR_SITES.find(entry=>entry.id===site)?.key||site||null;
  }
  function redditVideoPost(video,page){
    try{
      if(!["www.reddit.com","reddit.com","old.reddit.com"].includes(new URL(page).hostname))return null;
      let node=video;
      for(let i=0;node&&i<24;i++){
        if(String(node.localName).toLowerCase()==="shreddit-post"){
          const permalink=node.getAttribute("permalink");
          if(!permalink)return null;
          const link=new URL(permalink,page).href,id=redditPostId(link);
          const declared=/^t3_([a-z0-9]+)$/i.exec(node.getAttribute("id")||node.getAttribute("post-id")||"")?.[1]?.toLowerCase();
          if(!id||(declared&&declared!==id)||(redditPostId(page)&&redditPostId(page)!==id))return null;
          return link;
        }
        node=node.parentElement||node.getRootNode?.()?.host;
      }
      if(redditPostId(page)){const videos=video.ownerDocument?.querySelectorAll("video");if(videos?.length===1&&videos[0]===video)return page;}
    }catch{}
    return null;
  }
  // Use only Vimeo's official public embed route for an unqualified numeric
  // public page. Never drop an unlisted hash or credential-like parameters.
  function publicMediaInput(value){
    if(publicMediaSite(value)!=="vimeo")return value;
    const u=new URL(value),match=/^\/(\d{1,18})\/?$/.exec(u.pathname);
    if(!match||!["vimeo.com","www.vimeo.com"].includes(u.hostname)||
      [...u.searchParams.keys()].some(k=>!["ref","share","autoplay","utm_source","utm_medium","utm_campaign"].includes(k)))return value;
    return "https://player.vimeo.com/video/"+match[1];
  }
  function publicExtractorArgs(value){
    const site=publicMediaSite(value);
    const names={vimeo:"vimeo",reddit:"Reddit",twitch:"twitch:stream,twitch:vod,twitch:clips",kick:"kick:live,kick:vod,kick:clip",bigo:"Bigo",rumble:"Rumble,RumbleEmbed",streamable:"Streamable",dailymotion:"dailymotion",bandcamp:"Bandcamp",soundcloud:"soundcloud"};
    if(site)return ["--use-extractors",names[site]];
    const extra=extractorMediaSite(value)&&extractorSiteEntry(value);
    return extra?["--use-extractors",extra.extractors]:[];
  }
  function redditVideoManifest(video,page){
    if(!redditVideoPost(video,page))return null;
    const sources=[];
    let node=video;
    for(let i=0;node&&i<16;i++){
      const name=String(node.localName).toLowerCase();
      if(name==="shreddit-post")break;
      if(name==="video"||/^shreddit-player/.test(name)){
        sources.push(node.currentSrc,node.getAttribute?.("src"));
        for(const item of node.querySelectorAll?.("source[src],video[src]")||[])sources.push(item.getAttribute("src"));
        for(const item of node.shadowRoot?.querySelectorAll("source[src],video[src]")||[])sources.push(item.getAttribute("src"),item.currentSrc);
      }
      node=node.parentElement||node.getRootNode?.()?.host;
    }
    const manifests=sources.map(redditManifest).filter(Boolean);
    if(!manifests.length||new Set(manifests.map(x=>x.id)).size!==1)return null;
    return (manifests.find(x=>x.type==="dash")||manifests[0]).url;
  }
  const adapters = { redditVideoManifest, publicMediaInput, publicExtractorArgs, publicMediaSite, extractorMediaSite, extractorKeyFor, redditVideoPost, providerFor, classifyOutput, vimeoPageId, vimeoOverlaySource, vimeoDownloadLink, visibleVimeoOptions, verifyVimeoSelection, redditPostId, redditManifest, redditPostManifest };
  globalThis.DownboundSiteDownloads = adapters;
  if (typeof module === "object" && module.exports) module.exports = adapters;
})();
