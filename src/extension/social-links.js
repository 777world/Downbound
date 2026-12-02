(() => {
  function youtubeHost(hostname) {
    const host = String(hostname || "")
      .toLowerCase()
      .replace(/^(?:www|m)\./, "");
    return (
      host === "youtu.be" ||
      host === "youtube-nocookie.com" ||
      host === "youtube.com" ||
      host.endsWith(".youtube.com")
    );
  }

  function socialSite(value) {
    try {
      const url = new URL(value);
      if (!/^https?:$/.test(url.protocol)) return null;
      const host = url.hostname.replace(/^(?:www|m)\./, "");
      if (youtubeHost(url.hostname)) return "youtube";
      if (host === "instagram.com") return "instagram";
      if (host === "tiktok.com") return "tiktok";
      if (host === "facebook.com" || host === "fb.watch") return "facebook";
      if (host === "dribbble.com") return "dribbble";
      if (["x.com", "twitter.com"].includes(host)) return "x";
    } catch {
      // Browser UI and extension pages have no social media links.
    }
    return null;
  }

  function postLink(href, page) {
    const site = socialSite(page);
    if (!site) return null;
    let link;
    try { link = new URL(href, page); } catch { return null; }
    if (link.username || link.password || link.port || socialSite(link.href) !== site) return null;
    const path = link.pathname.replace(/\/$/, "");
    const clean = (prefix) => "https://" + prefix + path;
    switch (site) {
      case "youtube": {
        if (
          youtubeHost(link.hostname) &&
          link.hostname.toLowerCase() === "youtu.be"
        ) {
          const id = path.slice(1);
          return /^[\w-]{11}$/.test(id)
            ? `https://www.youtube.com/watch?v=${id}`
            : null;
        }
        const id =
          path === "/watch"
            ? link.searchParams.get("v")
            : /^\/(?:shorts|live)\/([\w-]+)$/.exec(path)?.[1];
        return /^[\w-]{11}$/.test(id || "")
          ? "https://www.youtube.com/watch?v=" + id
          : null;
      }
      case "instagram": {
        // Feed cards may use creator-scoped links, while the permalink uses
        // the same shortcode without the account prefix.
        const match = /^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)$/.exec(path);
        return match ? "https://www.instagram.com/" +
          (match[1] === "reels" ? "reel" : match[1]) + "/" + match[2] + "/" : null;
      }
      case "tiktok":
        return /^\/@[\w.-]+\/video\/\d+$/.test(path)
          ? clean("www.tiktok.com")
          : null;
      case "facebook": {
        if (
          link.hostname.toLowerCase() === "fb.watch" &&
          /^\/[\w-]+\/?$/.test(path)
        )
          return "https://fb.watch" + path;
        const pathId =
          /^\/(?:reel|reels|videos)\/(\d+)$/.exec(path)?.[1] ||
          /^\/[^/]+\/videos\/(\d+)$/.exec(path)?.[1];
        const ids = link.searchParams.getAll("v");
        if (ids.length > 1 || ids.some(id => !/^\d{1,30}$/.test(id))) return null;
        if (pathId && ids.length && pathId !== ids[0]) return null;
        const videoId = pathId || (["/watch","/video.php"].includes(path) ? ids[0] : null);
        if (videoId)
          return (
            "https://www.facebook.com/watch/?v=" + encodeURIComponent(videoId)
          );
        return /^\/share\/[vr]\/[^/]+$/.test(path)
          ? "https://www.facebook.com" + path + "/"
          : null;
      }
      case "dribbble":
        return /^\/shots\/\d+(?:-[\w-]+)?$/i.test(path)
          ? clean("dribbble.com")
          : null;
      case "x":
        return /^\/(?:[\w]+\/status|i\/web\/status)\/\d+$/.test(path)
          ? "https://x.com/i/web/status/" + path.split("/").at(-1)
          : null;
      default:
        return null;
    }
  }

  // TikTok's endless feed often keeps the address bar at /en/ while playing
  // independent blob: media. Derive only a post URL belonging to the media
  // element's own card, never the generic feed URL or an unrelated post.
  function postForMediaElement(video, page) {
    const site = socialSite(page);
    if (!["tiktok", "instagram", "facebook"].includes(site)) return null;
    if (site !== "tiktok") {
      const linked = video.closest("a[href]");
      const own = linked && postLink(linked.href, page);
      if (own) return own;
      const evidence = cardPostEvidence(video, page);
      if (evidence.post) return evidence.post;
      // Recycled cards can contain both old and new links during navigation.
      if (evidence.ambiguous) return null;
      const permalink = postLink(page, page);
      const videos = video.ownerDocument?.querySelectorAll?.("video") || [];
      const playing = [...videos].filter(
        (candidate) =>
          !candidate.paused && !candidate.ended && candidate.readyState >= 2,
      );
      if (permalink && playing.length === 1 && playing[0] === video)
        return permalink;
      // Facebook may pause its only foreground player or preload a neighbour.
      // Bind a paused opaque player only to the exact route and an unambiguous
      // attached player. Card evidence above remains authoritative.
      if (site !== "facebook" || !permalink || video.mediaKeys || video.ended ||
          !video.isConnected || video.readyState < 1 || !socialPlayerSourceIdentity(video, page))
        return null;
      const eligible = [...videos].filter(candidate => candidate.isConnected &&
        !candidate.ended && !candidate.mediaKeys && candidate.readyState >= 1 &&
        socialPlayerSourceIdentity(candidate, page));
      const view = video.ownerDocument?.defaultView;
      const width = view?.innerWidth ?? globalThis.innerWidth;
      const height = view?.innerHeight ?? globalThis.innerHeight;
      if (!(width > 0 && height > 0))
        return eligible.length === 1 && eligible[0] === video ? permalink : null;
      const visible = eligible.map(candidate => ({
        video: candidate, area: socialPlayerVisibleArea(candidate, page, {width, height}),
      })).filter(row => row.area > 0).sort((a,b) => b.area - a.area);
      return visible[0]?.video === video && visible[0].area >= 10000 &&
        (!visible[1] || visible[0].area > visible[1].area * 1.2)
        ? permalink : null;
    }
    const link = video.closest("a[href]");
    const own = link && postLink(link.href, page);
    if (
      own &&
      matchesTikTokPlayback(video.currentSrc, own, video.ownerDocument) !==
        false
    )
      return own;
    const card = video.closest(
      "article, li, [data-e2e='recommend-list-item-container'], [data-e2e='search_top-item'], [data-item-id], [data-aweme-id]",
    );
    if (card && card.querySelectorAll("video").length === 1) {
      const posts = new Set();
      for (const anchor of card.querySelectorAll("a[href]")) {
        const candidate = postLink(anchor.href, page);
        if (candidate) posts.add(candidate);
      }
      if (posts.size > 1) return null;
      if (posts.size === 1) {
        const [candidate] = posts;
        if (
          matchesTikTokPlayback(
            video.currentSrc,
            candidate,
            video.ownerDocument,
          ) !== false
        )
          return candidate;
        return null;
      }
    }
    const feedId = tiktokFeedPlayerId(video, page);
    if (feedId) {
      const localPost = tiktokPostFromMetadata(feedId, video.ownerDocument) || tiktokPostFromCardAuthor(video, page, feedId) || observedTikTokPost(feedId);
      if (localPost && matchesTikTokPlayback(video.currentSrc, localPost, video.ownerDocument) !== false) return localPost;
    }
    const permalink = postLink(page, page) || canonicalTikTokDetailPost(page,video.ownerDocument);
    return permalink &&
      matchesTikTokPlayback(
        video.currentSrc,
        permalink,
        video.ownerDocument,
      ) !== false
      ? permalink
      : null;
  }

  // TikTok can preload the next clip or recycle a player before the address
  // bar and its surrounding links update. Check the selected resource itself.
  const playbackMetadata = new WeakMap();
  const tiktokAuthorMetadata = new WeakMap();
  const tiktokObservedFeed = new Map();
  // Observe only the explicit item list already returned to the website.
  // No background API request, authentication token or raw response is exported.
  function tiktokFeedRecordsFromData(text) {
    if (typeof text !== "string" || text.length > 4_000_000) return [];
    try {
      const data = JSON.parse(text);
      if ((data.statusCode ?? data.status_code ?? 0) !== 0) return [];
      const list = data.itemList || data.item_list;
      if (!Array.isArray(list)) return [];
      const items = list.slice(0, 40).map(item => item?.itemStruct || item).filter(item =>
        typeof item?.id === "string" && /^\d{15,25}$/.test(item.id) &&
        item.video && !item.privateItem && !item.secret && !item.isProhibited &&
        !item.author?.privateAccount && typeof item.author?.uniqueId === "string" &&
        /^[\w.-]{1,64}$/.test(item.author.uniqueId));
      const json = JSON.stringify({ItemModule:items});
      if (json.length > 4_000_000) return [];
      const node = {nodeType:3,length:json.length,data:json};
      const doc = {getElementById:name=>name==="SIGI_STATE"?{firstChild:node}:null};
      return items.flatMap(item=>{
        const post=tiktokPostFromMetadata(item.id,doc);
        const sources=post?tiktokPlaybackSources(post,doc,false).slice(0,8):[];
        return post&&sources.length?[{post,sources}]:[];
      });
    } catch { return []; }
  }
  function rememberTikTokFeedRecords(records) {
    if (!Array.isArray(records) || records.length > 40) return;
    const now=Date.now();
    for (const [id,entry] of tiktokObservedFeed) if(entry.expiresAt<=now)tiktokObservedFeed.delete(id);
    for (const record of records) {
      const post=postLink(record?.post, "https://www.tiktok.com/");
      if (!post || post!==record.post || !Array.isArray(record.sources) || record.sources.length>8) continue;
      const id=post.split("/").at(-1);
      if (!/^\d{15,25}$/.test(id)) continue;
      const previous=tiktokObservedFeed.get(id);
      // Conflicting authors for an ID remain unresolved until the entry expires.
      if (previous && previous.post!==post) {
        tiktokObservedFeed.set(id,{post:null,sources:[],expiresAt:now+120000});
        continue;
      }
      const sources=browserPlaybackChoices(post,null,record.sources.map(value=>({
        streamUrl:value?.streamUrl,width:value?.width,height:value?.height,mimeType:"video/mp4"
      }))).filter(value=>value.sourceType==="progressive");
      if (!sources.length) continue;
      tiktokObservedFeed.delete(id);
      tiktokObservedFeed.set(id,{post,sources:sources.slice(0,8),expiresAt:now+120000});
    }
    while(tiktokObservedFeed.size>100)tiktokObservedFeed.delete(tiktokObservedFeed.keys().next().value);
  }
  function observedTikTokPost(id) {
    const entry=tiktokObservedFeed.get(id);
    return entry&&entry.expiresAt>Date.now()?entry.post:null;
  }
  function observedTikTokSources(post,doc) {
    const id=post.split("/").at(-1),entry=tiktokObservedFeed.get(id);
    if (!entry || entry.post!==post || entry.expiresAt<=Date.now()) return [];
    return entry.sources.filter(value=>{
      if(matchesTikTokPlayback(value.streamUrl,post,doc)===false)return false;
      for(const [otherId,other] of tiktokObservedFeed) {
        if(otherId!==id&&other.expiresAt>Date.now()&&other.sources.some(src=>src.streamUrl===value.streamUrl))return false;
      }
      return true;
    });
  }
  function tiktokMetadataItems(data, name) {
    if (name === "SIGI_STATE") return Object.values(data?.ItemModule || {}).slice(0, 500);
    const scope = data?.__DEFAULT_SCOPE__ || {};
    const items = [scope["webapp.video-detail"]?.itemInfo?.itemStruct];
    for (const key of ["webapp.foryou.video", "webapp.feed", "webapp.recommend", "webapp.recommend-list", "webapp.foryou", "webapp.video-feed"]) {
      const feed = scope[key];
      for (const list of [feed?.itemList, feed?.item_list, feed?.items, feed?.aweme_list, feed?.data?.itemList]) {
        if (Array.isArray(list)) items.push(...list.slice(0, 500).map(item => item?.itemStruct || item?.itemInfo?.itemStruct || item));
      }
    }
    return items.slice(0, 1000);
  }
  // Metadata is read from the current document, not from page-global variables.
  // An exact numeric ID and an author from that same item establish the permalink.
  function tiktokPostFromMetadata(id, doc) {
    if (!/^\d{15,25}$/.test(id || "")) return null;
    const authors = new Set();
    for (const name of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE"]) {
      const node = doc?.getElementById?.(name)?.firstChild;
      if (!node || node.nodeType !== 3 || node.length > 4_000_000) continue;
      let record = tiktokAuthorMetadata.get(node);
      if (!record || record.text !== node.data) {
        const byId = new Map();
        try {
          for (const item of tiktokMetadataItems(JSON.parse(node.data), name)) {
            if (!/^\d{15,25}$/.test(item?.id || "") || !item.video) continue;
            const author = item.author?.uniqueId;
            if (typeof author !== "string" || !/^[\w.-]{1,64}$/.test(author)) continue;
            const values = byId.get(item.id) || new Set();
            values.add(author);
            byId.set(item.id, values);
          }
        } catch {}
        record = {text:node.data,byId};
        tiktokAuthorMetadata.set(node,record);
      }
      for (const author of record.byId.get(id) || []) authors.add(author);
    }
    if (authors.size !== 1) return null;
    return "https://www.tiktok.com/@" + [...authors][0] + "/video/" + id;
  }
  function matchesTikTokPlayback(stream, post, doc) {
    if (!stream || !post) return null;
    // MSE players expose a page-scoped blob URL instead of the CDN request.
    // It cannot verify a rendition, but the surrounding unique post card can
    // still identify which post owns the active player.
    if (typeof stream === "string" && stream.startsWith("blob:")) return null;
    const postId = postLink(post, post)?.match(/\/video\/(\d+)$/)?.[1];
    if (!postId || socialSite(post) !== "tiktok") return false;
    let url;
    try {
      url = new URL(stream);
    } catch {
      return false;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.hash = "";
    // Some TikTok CDN requests explicitly name the post. A video_id or digits
    // in a pathname can identify an encoding instead and cannot establish this.
    let confirmed = false;
    if (
      /(^|\.)(tiktok\.com|tiktokv\.com|tiktokcdn(?:-us|-eu)?\.com)$/.test(
        url.hostname,
      )
    ) {
      const ids = [
        ...url.searchParams.getAll("item_id"),
        ...url.searchParams.getAll("aweme_id"),
      ];
      if (ids.length) {
        if (!ids.every((id) => id === postId)) return false;
        confirmed = true;
      }
    }
    for (const name of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE"]) {
      const script = doc?.getElementById?.(name);
      const node = script?.firstChild;
      if (!node || node.nodeType !== 3 || node.length > 4_000_000) continue;
      let record = playbackMetadata.get(node);
      if (!record || record.text !== node.data) {
        let items;
        try {
          const data = JSON.parse(node.data);
          items = tiktokMetadataItems(data, name);
        } catch {
          /* The player may render before metadata is ready. */
        }
        const owners = new Map();
        const variants = [];
        for (const item of Object.values(items || {})) {
          if (typeof item?.id !== "string" || !item.video) continue;
          // The public detail response uses both legacy string addresses and
          // newer arrays of rendition objects. Normalize only explicit video
          // address fields belonging to this exact item; never scan arbitrary JSON.
          const video = item.video;
          const sources = [
            ...(Array.isArray(video.playAddr) ? video.playAddr.slice(0, 64) : [video.playAddr]),
            video.playAddrStruct, video.PlayAddrStruct,
            video.downloadAddr, video.download?.url,
            ...(Array.isArray(video.bitrateInfo)
              ? video.bitrateInfo.slice(0, 64).map(rendition => rendition?.PlayAddr)
              : []),
          ];
          const urls = [];
          for (const source of sources) {
            const candidates = typeof source === "string" ? [source] :
              Array.isArray(source?.UrlList) ? source.UrlList.slice(0, 32) :
              typeof source?.src === "string" ? [source.src] : [];
            for (const streamUrl of candidates) {
              if (typeof streamUrl !== "string" || streamUrl.length > 8192) continue;
              urls.push(streamUrl);
              variants.push({
                postId: item.id,
                streamUrl,
                width: Number(source?.Width || source?.width || video.width) || null,
                height: Number(source?.Height || source?.height || video.height) || null,
              });
            }
          }
          for (const src of urls) {
            if (typeof src !== "string") continue;
            // URL.href normalizes the resource before validation. Store owner
            // keys in the same form or harmless URL normalization differences
            // can make a real TikTok rendition look unowned and miss capture.
            let resourceKey;
            try {
              const resource = new URL(src);
              resource.hash = "";
              resourceKey = resource.href;
            } catch {
              continue;
            }
            const owner = owners.get(resourceKey);
            owners.set(
              resourceKey,
              owner === undefined || owner === item.id ? item.id : null,
            );
          }
        }
        record = { text: node.data, owners, variants };
        playbackMetadata.set(node, record);
      }
      if (record.owners.has(url.href)) {
        if (record.owners.get(url.href) !== postId) return false;
        confirmed = true;
      }
    }
    // Conflicting evidence must never be masked by a matching query parameter
    // or by the first metadata script encountered.
    return confirmed ? true : null;
  }

  function tiktokPlaybackSources(post, doc, includeObserved = true) {
    const postId = postLink(post, post)?.match(/\/video\/(\d+)$/)?.[1];
    if (!postId) return [];
    // Populate the bounded node cache using the same ownership parser.
    matchesTikTokPlayback("https://www.tiktok.com/", post, doc);
    const variants = [];
    for (const name of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE"]) {
      const node = doc?.getElementById?.(name)?.firstChild;
      if (node) variants.push(...(playbackMetadata.get(node)?.variants || []));
    }
    const validated = variants
      .filter(
        (value) =>
          value.postId === postId &&
          matchesTikTokPlayback(value.streamUrl, post, doc) === true &&
          validatePlaybackSelection(
            {
              captureBinding: "social-playback-v1",
              captureId: "00000000-0000-0000-0000-000000000000",
              postUrl: post,
              streamUrl: value.streamUrl,
              mimeType: "video/mp4",
              active: true,
            },
            post,
          ),
      )
      .sort(
        (a, b) =>
          (b.height || 0) - (a.height || 0) || (b.width || 0) - (a.width || 0),
      );
    const combined = [...validated, ...(includeObserved ? observedTikTokSources(post, doc) : [])];
    return [...new Map(combined.map(source=>[source.streamUrl,source])).values()]
      .sort((a,b)=>(b.height||0)-(a.height||0)||(b.width||0)-(a.width||0));
  }

  function tiktokPlaybackSource(post, doc) {
    return tiktokPlaybackSources(post, doc)[0] || null;
  }

  function metaPlaybackSources(post, page, doc) {
    const site = socialSite(post);
    if (
      !["facebook", "instagram"].includes(site) ||
      postLink(page, page) !== post
    )
      return [];
    const identities = [
      ...doc.querySelectorAll('link[rel="canonical"],meta[property="og:url"]'),
    ];
    if (
      !identities.length ||
      identities.some(
        (node) =>
          postLink(
            node.getAttribute("href") || node.getAttribute("content"),
            page,
          ) !== post,
      )
    )
      return [];
    const sources = [];
    for (const node of doc.querySelectorAll(
      'meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"]',
    )) {
      const raw = node.getAttribute("content");
      if (!raw) continue;
      const source = playbackResponseSource(raw, site, "video/mp4");
      if (source && /\.mp4$/i.test(new URL(source.streamUrl).pathname))
        sources.push(source);
    }
    return sources;
  }

  function metaDashTrackChoices(xml, site, parseXml) {
    if (
      typeof xml !== "string" ||
      xml.length > 512_000 ||
      /<!DOCTYPE|<!ENTITY/i.test(xml)
    )
      return [];
    const doc = parseXml
      ? parseXml(xml)
      : new DOMParser().parseFromString(xml, "application/xml");
    const mpd = doc.documentElement;
    if (
      mpd?.localName !== "MPD" ||
      (mpd.hasAttribute("type") && mpd.getAttribute("type") !== "static") ||
      [
        "ContentProtection",
        "parsererror",
        "SegmentTemplate",
        "SegmentList",
      ].some((tag) => doc.getElementsByTagNameNS("*", tag).length)
    )
      return [];
    const children = (node, type) =>
      [...node.children].filter((child) => child.localName === type);
    const periods = children(mpd, "Period");
    if (periods.length !== 1) return [];
    const tracks = { audio: [], video: [] };
    for (const set of children(periods[0], "AdaptationSet")) {
      for (const rep of children(set, "Representation")) {
        const mime =
          rep.getAttribute("mimeType") || set.getAttribute("mimeType");
        const type =
          mime === "audio/mp4"
            ? "audio"
            : mime === "video/mp4"
              ? "video"
              : null;
        if (!type) continue;
        const bases = children(rep, "BaseURL");
        if (bases.length !== 1) continue;
        const url = metaTrackUrl(bases[0].textContent.trim(), site);
        if (!url) continue;
        tracks[type].push({
          url,
          bandwidth: Number(rep.getAttribute("bandwidth")) || 0,
          width: Number(rep.getAttribute("width")) || null,
          height: Number(rep.getAttribute("height")) || null,
        });
      }
    }
    const audio = tracks.audio.sort((a, b) => b.bandwidth - a.bandwidth)[0];
    if (!audio) return [];
    return tracks.video
      .filter((video) => video.url !== audio.url)
      .slice(0, 24)
      .map((video) => ({
        streamUrl: video.url,
        audioStreamUrl: audio.url,
        mimeType: "application/dash+xml",
        sourceType: "dash",
        width: video.width,
        height: video.height,
      }));
  }

  function metaTrackUrl(raw, site) {
    if (typeof raw !== "string" || raw.length > 8192) return null;
    try {
      const url = new URL(raw);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        !allowedPlaybackHost(site, url.hostname) ||
        !/\.(?:mp4|m4a)$/i.test(url.pathname)
      )
        return null;
      if (hasMediaByteRange(url)) {
        const starts = url.searchParams.getAll("bytestart");
        const ends = url.searchParams.getAll("byteend");
        if (
          starts.length !== 1 ||
          ends.length !== 1 ||
          starts[0] !== "0" ||
          !/^\d+$/.test(ends[0]) ||
          !Number.isSafeInteger(Number(ends[0])) ||
          Number(ends[0]) <= 0
        )
          return null;
        // Meta's static DASH BaseURL can describe an initialization byte
        // window on an otherwise complete MP4 representation. Request the
        // same signed media URL without those range selectors so the existing
        // transfer engine receives one whole track instead of one fragment.
        url.searchParams.delete("bytestart");
        url.searchParams.delete("byteend");
        if (hasMediaByteRange(url)) return null;
      }
      url.hash = "";
      return url.href;
    } catch {
      return null;
    }
  }

  function facebookPostId(post) {
    if (socialSite(post) !== "facebook") return null;
    try {
      const url = new URL(post);
      return (
        url.searchParams.get("v") ||
        /^\/(?:reel|reels|videos)\/(\d+)$/.exec(
          url.pathname.replace(/\/$/, ""),
        )?.[1] ||
        /^\/[^/]+\/videos\/(\d+)$/.exec(url.pathname.replace(/\/$/, ""))?.[1] ||
        null
      );
    } catch {
      return null;
    }
  }

  // Facebook's player sends the post identity and rendition metadata in its
  // base64url `efg` parameter. Decode only this bounded JSON metadata; never
  // infer ownership from a CDN hostname or a video-looking pathname.
  function facebookEfgRecord(raw, expectedVideoId, audio = false) {
    if (typeof raw !== "string" || raw.length > 8192 || !expectedVideoId)
      return null;
    try {
      const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return null;
      const bytes = Uint8Array.from(
        atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")),
        (character) => character.charCodeAt(0),
      );
      if (bytes.length > 6144) return null;
      const root = JSON.parse(new TextDecoder().decode(bytes));
      const stack = [root];
      let visited = 0;
      while (stack.length && visited++ < 2048) {
        const entry = stack.pop();
        if (!entry || typeof entry !== "object") continue;
        const videoId = entry.video_id ?? entry.videoId;
        if (
          (typeof videoId === "string" || Number.isSafeInteger(videoId)) &&
          String(videoId) === String(expectedVideoId)
        ) {
          const codec =
            entry.videocodec_tag ??
            entry.video_codec_tag ??
            entry.videoCodecTag ??
            entry.video_codec ??
            entry.vencode_tag ??
            entry.vencodeTag;
          if (
            codec !== undefined &&
            codec !== null &&
            String(codec).trim() &&
            /(?:^|[_-])audio(?:$|[_-])/i.test(String(codec)) === audio
          )
            return entry;
        }
        for (const child of Object.values(entry))
          if (child && typeof child === "object") stack.push(child);
      }
      return null;
    } catch {
      return null;
    }
  }

  function facebookPostMediaSource(post, rawUrl, audio = false) {
    const postId = facebookPostId(post);
    if (!postId || typeof rawUrl !== "string" || rawUrl.length > 8192)
      return null;
    try {
      const url = new URL(rawUrl);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        !allowedPlaybackHost("facebook", url.hostname) ||
        !/\.mp4$/i.test(url.pathname)
      )
        return null;
      const evidence = [
        ...url.searchParams.getAll("efg"),
        ...url.searchParams.getAll("e_fg"),
      ];
      // Conflicting or repeated identity evidence is ambiguous, so fail closed.
      if (evidence.length !== 1) return null;
      const metadata = facebookEfgRecord(evidence[0], postId, audio);
      if (!metadata) return null;

      if (hasMediaByteRange(url)) {
        const starts = url.searchParams.getAll("bytestart");
        const ends = url.searchParams.getAll("byteend");
        if (
          starts.length !== 1 ||
          ends.length !== 1 ||
          !/^\d+$/.test(starts[0]) ||
          !/^\d+$/.test(ends[0]) ||
          !Number.isSafeInteger(Number(starts[0])) ||
          !Number.isSafeInteger(Number(ends[0])) ||
          Number(ends[0]) < Number(starts[0])
        )
          return null;
        // Each candidate is one explicit video rendition, identified by its
        // own Facebook metadata. Remove only the player's byte-window selectors
        // so the downloader requests that representation as a complete object;
        // never concatenate observed windows or mix media responses.
        url.searchParams.delete("bytestart");
        url.searchParams.delete("byteend");
        if (hasMediaByteRange(url)) return null;
      }

      const source = playbackResponseSource(url.href, "facebook", "video/mp4");
      if (!source) return null;
      const width = Number(metadata.video_width ?? metadata.width) || null;
      const height = Number(metadata.video_height ?? metadata.height) || null;
      const bitrate = Number(metadata.bitrate) || null;
      const qualityLabel = height
        ? `${height}p`
        : bitrate && Number.isFinite(bitrate) && bitrate > 0
          ? `${(bitrate / 1_000_000).toFixed(1)} Mbps`
          : "Facebook video";
      return {
        ...source,
        width,
        height,
        ...(bitrate && Number.isFinite(bitrate) && bitrate > 0
          ? { bitrate }
          : {}),
        qualityLabel,
      };
    } catch {
      return null;
    }
  }

  function facebookPlaybackSourceForResponse(
    post,
    rawUrl,
    statusCode,
    contentType,
  ) {
    const mimeType = String(contentType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (
      socialSite(post) !== "facebook" ||
      ![200, 206].includes(Number(statusCode)) ||
      mimeType !== "video/mp4"
    )
      return null;
    const source = facebookPostMediaSource(post, rawUrl);
    if (!source) return null;
    return browserPlaybackChoices(post, null, [source])[0] || null;
  }

  function facebookPairedPlaybackSources(post, urls) {
    const audio = urls
      .map((url) => facebookPostMediaSource(post, url, true))
      .filter(Boolean)
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
    if (!audio) return [];
    const videos = urls
      .map((url) => facebookPostMediaSource(post, url))
      .filter(Boolean);
    return browserPlaybackChoices(
      post,
      null,
      videos.map((video) => ({
        ...video,
        audioStreamUrl: audio.streamUrl,
        sourceType: "dash",
        mimeType: "application/dash+xml",
      })),
    );
  }

  // Read explicit renditions from the matching post record only.
  // Feed hydration can include nearby clips, recommendations and ads.
  function metaEmbeddedPlaybackSources(post, doc) {
    const site = socialSite(post);
    if (
      !["instagram", "facebook"].includes(site) ||
      postLink(post, post) !== post
    )
      return [];
    const target = new URL(post);
    const postId =
      site === "instagram"
        ? target.pathname.split("/")[2]
        : target.searchParams.get("v");
    if (!postId) return [];
    let instagramMediaId = null;
    if (site === "instagram" && /^[A-Za-z0-9_-]{1,16}$/.test(postId)) {
      const alphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      let value = 0n;
      for (const character of postId)
        value = value * 64n + BigInt(alphabet.indexOf(character));
      instagramMediaId = value.toString();
    }
    const sources = [];
    const seen = new Set();
    const add = (url, width, height, qualityLabel) => {
      const completeUrl = metaTrackUrl(url, site);
      const source = completeUrl
        ? playbackResponseSource(completeUrl, site, "video/mp4")
        : null;
      if (
        !source ||
        source.sourceType !== "progressive" ||
        seen.has(source.streamUrl)
      )
        return;
      seen.add(source.streamUrl);
      sources.push({ ...source, width, height, qualityLabel });
    };
    const matches = (record) => {
      if (site === "instagram") {
        const ids = [record.shortcode, record.code].filter(
          (id) => typeof id === "string",
        );
        if (ids.length) return ids.every((id) => id === postId);
        const mediaIds = [record.pk, record.id]
          .filter((id) => typeof id === "string" || Number.isSafeInteger(id))
          .map((id) => String(id).split("_")[0]);
        return Boolean(
          instagramMediaId &&
          mediaIds.length &&
          mediaIds.every((id) => id === instagramMediaId),
        );
      }
      const ids = [record.id, record.video_id, record.videoId]
        .filter((id) => typeof id === "string" || Number.isSafeInteger(id))
        .map(String);
      return (
        ids.length > 0 &&
        ids.every((id) => id === postId) &&
        (record.__typename === "Video" ||
          typeof record.dash_manifest === "string" ||
          Boolean(record.videoDeliveryLegacyFields) ||
          Boolean(record.videoDeliveryDashManifest) ||
          record.playable_url !== undefined ||
          record.playable_url_quality_hd !== undefined)
      );
    };
    let remainingChars = 8_000_000;
    let remainingNodes = 100_000;
    for (const script of doc.querySelectorAll(
      'script[type="application/json"]',
    )) {
      if (remainingChars <= 0 || remainingNodes <= 0) break;
      if (script.firstChild?.length > remainingChars) continue;
      const data = script.textContent;
      if (!data || data.length > remainingChars) continue;
      remainingChars -= data.length;
      if (
        !data.includes(postId) &&
        !(instagramMediaId && data.includes(instagramMediaId))
      )
        continue;
      let root;
      const json = data
        .trimStart()
        .replace(/^(?:for\s*\(\s*;\s*;\s*\)\s*;|\)\]\}',?(?:\r?\n)?)/, "");
      try {
        root = JSON.parse(json);
      } catch {
        // Relay can stream several independent JSON records in one response.
        // Parse each record as data; never evaluate JavaScript responses.
        const lines = json.split(/\r?\n/).filter((line) => line.trim());
        if (lines.length < 2 || lines.length > 256) continue;
        try {
          root = lines.map((line) => JSON.parse(line));
        } catch {
          continue;
        }
      }
      const stack = [root];
      while (stack.length && remainingNodes-- > 0) {
        const entry = stack.pop();
        if (!entry || typeof entry !== "object") continue;
        if (
          matches(entry) &&
          entry.is_drm_protected !== true &&
          entry.is_drm !== true
        ) {
          if (site === "instagram" && Array.isArray(entry.video_versions)) {
            for (const rendition of entry.video_versions.slice(0, 24))
              add(rendition?.url, rendition?.width, rendition?.height);
          }
          if (site === "facebook") {
            add(
              entry.playable_url_quality_hd ??
                entry.videoDeliveryLegacyFields?.browser_native_hd_url,
              null,
              null,
              "HD",
            );
            add(
              entry.playable_url ??
                entry.videoDeliveryLegacyFields?.browser_native_sd_url,
              null,
              null,
              "SD",
            );
          }
          const dash =
            entry.dash_manifest ??
            entry.video_dash_manifest ??
            entry.videoDeliveryLegacyFields?.dash_manifest ??
            entry.videoDeliveryDashManifest?.dash_manifest ??
            entry.videoDeliveryDashManifest?.manifest_xml ??
            entry.videoDeliveryDashManifest?.dashManifest ??
            entry.videoDeliveryResponseFragment?.videoDeliveryResponseResult
              ?.dash_manifest;
          if (typeof DOMParser === "function")
            for (const choice of metaDashTrackChoices(dash, site)) {
              if (seen.has(choice.streamUrl)) continue;
              seen.add(choice.streamUrl);
              sources.push(choice);
            }
        }
        for (const child of Object.values(entry))
          if (child && typeof child === "object") stack.push(child);
      }
    }
    return sources;
  }

  function metaEmbeddedPlaybackSourcesFromData(post, data) {
    if (typeof data !== "string" || data.length > 8_000_000) return [];
    return metaEmbeddedPlaybackSources(post, {
      querySelectorAll: () => [
        {
          textContent: data,
          firstChild: { length: data.length },
        },
      ],
    });
  }

  // The feed can change the permalink without replacing its hydration data.
  // Read the selected post's document only when the current player has no choices.
  async function fetchTikTokPlaybackSources(
    post,
    page,
    { fetchPage = fetch, parseDocument } = {},
  ) {
    if (socialSite(post) !== "tiktok") return [];
    return fetchPostPlaybackSources(post, page, { fetchPage, parseDocument });
  }

  async function fetchPostPlaybackSources(
    post,
    page,
    { fetchPage = fetch, parseDocument } = {},
  ) {
    const site = socialSite(post);
    if (
      !["tiktok", "instagram", "facebook"].includes(site) ||
      postLink(post, post) !== post ||
      socialSite(page) !== site
    )
      return [];
    try {
      const origin = new URL(page).origin;
      if (new URL(origin).protocol !== "https:") return [];
      const canonical = new URL(post);
      // Preserve the normal reel route on Facebook instead of fetching a
      // different kind of page (watch) just because it is our storage key.
      const pageUrl = new URL(page);
      const route =
        postLink(page, page) === post && site !== "tiktok"
          ? pageUrl.pathname +
            (pageUrl.pathname.startsWith("/watch") ? canonical.search : "")
          : canonical.pathname + canonical.search;
      const target = new URL(route, origin);
      const response = await fetchPage(target.href, {
        mode: "same-origin",
        redirect: site === "tiktok" ? "error" : "follow",
        signal: AbortSignal.timeout(1800),
      });
      if (
        !response.ok ||
        new URL(response.url).origin !== origin ||
        postLink(response.url, page) !== post ||
        !/^text\/html(?:\s*;|$)/i.test(
          response.headers.get("content-type") || "",
        )
      )
        return [];
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let html = "";
      let bytes = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 8_000_000) {
          await reader.cancel();
          return [];
        }
        html += decoder.decode(value, { stream: true });
      }
      html += decoder.decode();
      const doc = parseDocument
        ? parseDocument(html)
        : (() => {
            const template = document.createElement("template");
            template.innerHTML = html;
            return template.content;
          })();
      return site === "tiktok"
        ? tiktokPlaybackSources(post, doc)
        : [
            ...metaEmbeddedPlaybackSources(post, doc),
            ...metaPlaybackSources(post, response.url, doc),
          ];
    } catch {
      return [];
    }
  }

  function cardPostEvidence(video, page) {
    let node =
      video.parentElement ||
      video.closest?.("article, [role='presentation'], [data-pagelet]") ||
      video;
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      const selfHref = node.getAttribute?.("href");
      if (selfHref) {
        const own = postLink(selfHref, page);
        if (own) return {post:own,ambiguous:false};
      }
      if (!node.querySelectorAll) continue;
      // Reject a common ancestor containing several distinct video cards.
      const multipleVideos = node.querySelectorAll("video").length > 1;
      const candidates = new Set();
      for (const link of node.querySelectorAll("a[href]")) {
        const href = link.getAttribute?.("href") || link.href;
        try {
          const post = postLink(href, page);
          if (post) candidates.add(post);
        } catch {}
        if (candidates.size > 1) return {post:null,ambiguous:true};
      }
      if (multipleVideos) return {post:null,ambiguous:false};
      if (candidates.size === 1) return {post:[...candidates][0],ambiguous:false};
    }
    return {post:null,ambiguous:false};
  }

  function postForCard(video,page) { return cardPostEvidence(video,page).post; }

  function contextPost(href, page, card) {
    const linked = href && postLink(href, href);
    return linked || card || (!href && postLink(page, page)) || null;
  }

  function dribbbleAsset(raw, page) {
    if (!raw) return null;
    try {
      const url = new URL(raw, page);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        /(^|\.)dribbble\.com$/i.test(url.hostname) &&
        /\.(mp4|webm|mov)$/i.test(url.pathname)
      )
        return url.href;
    } catch {}
    return null;
  }

  const PLAYBACK_HOSTS = {
    tiktok: [
      "tiktok.com",
      "tiktokcdn.com",
      "tiktokcdn-us.com",
      "tiktokcdn-eu.com",
      "tiktokv.com",
      "byteoversea.com",
      "ibytedtos.com",
      "muscdn.com",
    ],
    instagram: ["instagram.com", "cdninstagram.com", "fbcdn.net"],
    facebook: ["facebook.com", "fbcdn.net", "fbsbx.com"],
  };
  const PLAYBACK_TYPES = new Set([
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "application/vnd.apple.mpegurl",
    "application/x-mpegurl",
    "application/dash+xml",
  ]);

  function allowedPlaybackHost(site, hostname) {
    const host = String(hostname || "").toLowerCase();
    return (
      PLAYBACK_HOSTS[site]?.some(
        (domain) => host === domain || host.endsWith(`.${domain}`),
      ) === true
    );
  }

  function hasMediaByteRange(url) {
    return url.searchParams.has("bytestart") || url.searchParams.has("byteend");
  }

  function isFacebookByteRangeRequest(rawUrl) {
    if (typeof rawUrl !== "string" || rawUrl.length > 8192) return false;
    try {
      const url = new URL(rawUrl);
      return (
        url.protocol === "https:" &&
        allowedPlaybackHost("facebook", url.hostname) &&
        hasMediaByteRange(url)
      );
    } catch {
      return false;
    }
  }

  // MSE-backed social players expose a page-local blob: URL on the <video>
  // element while the browser requests the actual CDN resource separately.
  // Accept only complete media resources from that platform's known hosts;
  // individual DASH/HLS fragments are never promoted to downloadable sources.
  function playbackResponseSource(rawUrl, site, rawMimeType) {
    if (typeof rawUrl !== "string" || rawUrl.length > 8192) return null;
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return null;
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !allowedPlaybackHost(site, url.hostname)
    )
      return null;
    const mimeType = String(rawMimeType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (mimeType && !PLAYBACK_TYPES.has(mimeType)) return null;
    const pathname = url.pathname.toLowerCase();
    const extension = pathname.match(/\.([a-z0-9]+)$/)?.[1] || "";
    if (["m4s", "ts", "cmfv", "cmfa"].includes(extension)) return null;
    // Facebook's MSE player fetches signed byte ranges as separate responses.
    // A single response is only one piece of the representation; stripping
    // its range parameters does not prove that the resulting URL is a full
    // downloadable video. Keep it out of the format picker until we can
    // validate a complete source or assemble the media tracks safely.
    if (["facebook", "instagram"].includes(site) && hasMediaByteRange(url))
      return null;
    let sourceType;
    if (extension === "m3u8" || /mpegurl/.test(mimeType)) sourceType = "hls";
    else if (extension === "mpd" || mimeType === "application/dash+xml")
      sourceType = "dash";
    else if (
      ["mp4", "m4v", "webm", "mov"].includes(extension) ||
      /^video\//.test(mimeType)
    ) {
      if (!mimeType.startsWith("video/")) return null;
      sourceType = "progressive";
    } else return null;
    if (mimeType && sourceType === "hls" && !/mpegurl/.test(mimeType))
      return null;
    if (
      mimeType &&
      sourceType === "dash" &&
      mimeType !== "application/dash+xml"
    )
      return null;
    url.hash = "";
    return {
      streamUrl: url.href,
      sourceType,
      mimeType:
        mimeType ||
        (sourceType === "hls"
          ? "application/vnd.apple.mpegurl"
          : sourceType === "dash"
            ? "application/dash+xml"
            : extension === "webm"
              ? "video/webm"
              : extension === "mov"
                ? "video/quicktime"
                : "video/mp4"),
    };
  }

  function safeThumbnail(raw, site) {
    if (typeof raw !== "string" || raw.length > 8192) return null;
    try {
      const image = new URL(raw);
      if (
        image.protocol !== "https:" ||
        image.username ||
        image.password ||
        !allowedPlaybackHost(site, image.hostname)
      )
        return null;
      image.hash = "";
      return image.href;
    } catch {
      return null;
    }
  }

  // The browser may hand off a resource only when it came from the active
  // social player's own media element and its origin belongs to that platform.
  // This helper is shared by the extension and desktop bridge validators.
  function validatePlaybackSelection(value, page) {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    const site = socialSite(page || value.postUrl);
    if (!["tiktok", "instagram", "facebook"].includes(site)) return null;
    const postUrl = postLink(value.postUrl, page || value.postUrl);
    if (!postUrl || socialSite(postUrl) !== site) return null;
    if (value.captureBinding !== "social-playback-v1") return null;
    const captureId = String(value.captureId || "");
    if (!/^[a-f0-9-]{36}$/i.test(captureId)) return null;
    if (value.active !== true) return null;
    if (typeof value.streamUrl !== "string" || value.streamUrl.length > 8192)
      return null;
    let stream;
    try {
      stream = new URL(value.streamUrl);
    } catch {
      return null;
    }
    if (
      stream.protocol !== "https:" ||
      stream.username ||
      stream.password ||
      stream.port ||
      !allowedPlaybackHost(site, stream.hostname)
    )
      return null;
    if (["facebook", "instagram"].includes(site) && hasMediaByteRange(stream))
      return null;
    const mimeType = String(value.mimeType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (mimeType && !PLAYBACK_TYPES.has(mimeType)) return null;
    const ext =
      stream.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() || "";
    // Media fragments are not standalone files even when the browser labels
    // their transport as video/mp4. Never queue one as the complete source.
    if (["m4s", "ts", "cmfv", "cmfa"].includes(ext)) return null;
    let sourceType;
    if (ext === "m3u8" || /mpegurl/.test(mimeType)) sourceType = "hls";
    else if (ext === "mpd" || mimeType === "application/dash+xml")
      sourceType = "dash";
    else if (
      ["mp4", "m4v", "webm", "mov"].includes(ext) ||
      /^video\//.test(mimeType)
    )
      sourceType = "progressive";
    else return null;
    if (
      site === "tiktok" &&
      sourceType === "progressive" &&
      matchesTikTokPlayback(stream.href, postUrl) === false
    )
      return null;
    if (
      sourceType === "progressive" &&
      mimeType &&
      !mimeType.startsWith("video/")
    )
      return null;
    if (sourceType === "hls" && mimeType && !/mpegurl/.test(mimeType))
      return null;
    if (
      sourceType === "dash" &&
      mimeType &&
      mimeType !== "application/dash+xml"
    )
      return null;
    let audioStreamUrl;
    if (value.audioStreamUrl !== undefined) {
      if (sourceType !== "dash" || !["facebook", "instagram"].includes(site))
        return null;
      audioStreamUrl = metaTrackUrl(value.audioStreamUrl, site);
      const videoStreamUrl = metaTrackUrl(stream.href, site);
      if (
        !audioStreamUrl ||
        !videoStreamUrl ||
        audioStreamUrl === videoStreamUrl
      )
        return null;
    }
    // An MP4 track is not itself a DASH manifest. A post-bound complete
    // video/audio pair must carry its validated companion URL end to end.
    if (sourceType === "dash" && ["mp4", "m4v", "webm", "mov", "m4a"].includes(ext) && !audioStreamUrl)
      return null;
    const width = Number(value.width);
    const height = Number(value.height);
    const duration = Number(value.duration);
    const bitrate = Number(value.bitrate);
    if (
      (width && (!Number.isInteger(width) || width < 1 || width > 8192)) ||
      (height && (!Number.isInteger(height) || height < 1 || height > 8192)) ||
      (duration &&
        (!Number.isFinite(duration) || duration < 0 || duration > 86400)) ||
      (bitrate &&
        (!Number.isFinite(bitrate) || bitrate < 1 || bitrate > 1_000_000_000))
    )
      return null;
    stream.hash = "";
    const thumbnailUrl = safeThumbnail(value.thumbnailUrl, site);
    return {
      captureBinding: "social-playback-v1",
      captureId,
      site,
      postUrl,
      streamUrl: stream.href,
      ...(audioStreamUrl ? { audioStreamUrl } : {}),
      ...(typeof value.requirePlaybackAudio === "boolean" ? { requirePlaybackAudio: value.requirePlaybackAudio } : {}),
      sourceType,
      mimeType:
        mimeType ||
        (sourceType === "progressive"
          ? ext === "webm"
            ? "video/webm"
            : ext === "mov"
              ? "video/quicktime"
              : "video/mp4"
          : sourceType === "hls"
            ? "application/vnd.apple.mpegurl"
            : "application/dash+xml"),
      width: width || null,
      height: height || null,
      duration: duration || null,
      ...(bitrate ? { bitrate } : {}),
      ...(typeof value.qualityLabel === "string" &&
      value.qualityLabel.length > 0 &&
      value.qualityLabel.length <= 48 &&
      !/[\r\n\0]/.test(value.qualityLabel)
        ? { qualityLabel: value.qualityLabel }
        : {}),
      title: String(value.title || "").slice(0, 160),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      active: true,
    };
  }

  // Build choices only from sources owned by the active player or from a
  // provider's post-bound metadata. The panel never lists every media URL on
  // the page, which could accidentally mix adjacent feed posts or ads.
  function browserPlaybackChoices(post, activePlayback, sources = []) {
    const values = [
      ...(activePlayback ? [activePlayback] : []),
      ...(Array.isArray(sources) ? sources : []),
    ];
    const seen = new Set();
    const choices = [];
    for (const value of values) {
      if (!value || typeof value !== "object") continue;
      const captureId = /^[a-f0-9-]{36}$/i.test(String(value.captureId || ""))
        ? value.captureId
        : globalThis.crypto?.randomUUID?.();
      if (!captureId) continue;
      const choice = validatePlaybackSelection(
        {
          ...value,
          captureBinding: "social-playback-v1",
          captureId,
          postUrl: post,
          active: true,
        },
        post,
      );
      if (
        !choice ||
        !["progressive", "hls", "dash"].includes(choice.sourceType) ||
        seen.has(choice.streamUrl)
      )
        continue;
      seen.add(choice.streamUrl);
      if (
        typeof value.qualityLabel === "string" &&
        value.qualityLabel.length <= 48
      )
        choice.qualityLabel = value.qualityLabel;
      choices.push(choice);
    }
    const activeUrl = activePlayback?.streamUrl;
    choices.sort(
      (a, b) =>
        (b.height || 0) - (a.height || 0) ||
        (b.width || 0) - (a.width || 0) ||
        Number(b.streamUrl === activeUrl) - Number(a.streamUrl === activeUrl),
    );
    const seenQualities = new Set();
    return choices.filter((choice) => {
      const quality =
        choice.sourceType === "progressive" || choice.audioStreamUrl
          ? `${choice.sourceType}:${choice.height || choice.width || choice.qualityLabel || "unknown"}`
          : choice.sourceType;
      if (seenQualities.has(quality)) return false;
      seenQualities.add(quality);
      return true;
    });
  }

  // TikTok hides its HTMLVideoElement (opacity: 0) while its player paints the visible frame.
  // Use the video rectangle but validate parent layers; xgplayer wrappers can be zero-height.
  function socialPlayerVisibleArea(video, page, viewport = {}) {
    if (!video?.isConnected) return 0;
    const site = socialSite(page);
    const tiktok = site === "tiktok";
    const width = Number(viewport.width ?? globalThis.innerWidth) || 0;
    const height = Number(viewport.height ?? globalThis.innerHeight) || 0;
    if (width <= 0 || height <= 0) return 0;
    // The TikTok video element is transparent, but its rectangle matches the
    // canvas painted by tt-vod-sr-wrap. Its xgplayer wrapper may report height 0.
    const ownStyle = globalThis.getComputedStyle?.(video) || video.style || {};
    if (ownStyle.display === "none" || ownStyle.visibility === "hidden" || ownStyle.visibility === "collapse") return 0;
    for (let node = tiktok ? video.parentElement : video, depth = 0; node && depth < 12; node = node.parentElement, depth++) {
      const style = globalThis.getComputedStyle?.(node) || node.style || {};
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
          (style.opacity !== undefined && style.opacity !== "" && Number(style.opacity) <= 0)) return 0;
    }
    const rect = video.getBoundingClientRect?.();
    if (!rect) return 0;
    return Math.max(0, Math.min(rect.right, width) - Math.max(rect.left, 0)) *
      Math.max(0, Math.min(rect.bottom, height) - Math.max(rect.top, 0));
  }

  // A worker-owned MediaSourceHandle has no currentSrc URL. It identifies
  // the same attached player, never a downloadable resource. Facebook uses
  // this path for reels; require independent exact-post evidence below.
  function socialPlayerSourceIdentity(video, page) {
    const source = video?.currentSrc || video?.src;
    if (source) return source;
    const handle = video?.srcObject;
    return socialSite(page) === "facebook" && handle &&
      Object.prototype.toString.call(handle) === "[object MediaSourceHandle]"
      ? handle : null;
  }

  function activeSocialFeedVideo(videos, page, { width, height, allowPaused = false } = {}) {
    const site = socialSite(page);
    if (!["tiktok", "instagram", "facebook"].includes(site)) return null;
    const viewport = { width: width ?? globalThis.innerWidth, height: height ?? globalThis.innerHeight };
    const rows = [];
    for (const video of Array.from(videos || [])) {
      if (!video?.isConnected || video.ended || video.mediaKeys || video.readyState < 1) continue;
      const identity = socialPlayerSourceIdentity(video, page);
      if (!identity) continue;
      if (typeof identity !== "string" && !postForMediaElement(video, page)) continue;
      const wrapper = site === "tiktok"
        ? video.closest?.("[id^='xgwrapper-'], .xgplayer-container") || video
        : video;
      const area = socialPlayerVisibleArea(video, page, viewport);
      if (!wrapper || area <= 0) continue;
      const tag = wrapper.getAttribute?.("tt-tag") || "";
      rows.push({ video, area, hasTag: Boolean(tag), activeTag: /(?:^|_)active(?:_|$)/i.test(tag) && !/(?:^|_)backup(?:_|$)/i.test(tag) });
    }
    const playing = rows.filter(({ video }) => !video.paused && video.readyState >= 2);
    const dominant = items => {
      const ranked = [...items].sort((a, b) => b.area - a.area);
      return ranked.length && ranked[0].area >= 10000 && (!ranked[1] || ranked[0].area > ranked[1].area * 1.2) ? ranked[0].video : null;
    };
    // Direct reel/watch routes are stronger than playback state. On Instagram
    // a route can update before the previous player finishes pausing.
    const route = postLink(page, page);
    if (route && site !== "tiktok") {
      const identities = rows.map(row => ({ ...row, post: postForMediaElement(row.video, page) }));
      const matches = identities.filter(row => row.post === route);
      if (identities.some(row => row.post && row.post !== route)) {
        // Facebook's scroll feed keeps a sliver of the previous/next card
        // visible. A route-matching dominant player wins only over smaller
        // neighbours, never over an equally visible conflicting post.
        if (site === "facebook" && matches.length === 1 &&
            dominant(identities) === matches[0].video) return matches[0].video;
        return null;
      }
      if (matches.length === 1) return matches[0].video;
      if (matches.length > 1) return null;
      if (allowPaused) return dominant(rows);
    }
    if (site === "tiktok") {
      const active = rows.filter(row => row.activeTag);
      if (active.length === 1) {
        const video = active[0].video;
        return (!video.paused && video.readyState >= 2) || allowPaused ? video : null;
      }
      if (active.length > 1) return null;
      if (playing.length === 1) return playing[0].video;
      if (playing.length > 1) return dominant(playing);
      if (allowPaused && rows.length === 1 && !rows[0].hasTag) return rows[0].video;
      return null;
    }
    if (site === "facebook" && allowPaused) {
      const visible = rows.length === 1 ? rows[0].video : dominant(rows);
      // Prefer the foreground post even while paused, not a playing preview
      // in the next card. Unbound/ambiguous players still cannot be downloaded.
      if (visible && postForMediaElement(visible, page)) return visible;
    }
    if (playing.length === 1) return playing[0].video;
    if (playing.length > 1) return dominant(playing);
    return allowPaused && rows.length === 1 ? rows[0].video : null;
  }
  // A virtualized feed can reuse one element without navigating the page.
  // Never resolve one post while a different or ambiguous player is active.
  function activePostSnapshot(videos, page, post, visibleArea) {
    const playing = Array.from(videos || []).filter(video =>
      video.isConnected && !video.paused && !video.ended &&
      video.readyState >= 2 && visibleArea(video) > 0
    );
    if (playing.length !== 1 || postForMediaElement(playing[0], page) !== post)
      return null;
    const video = playing[0];
    return { video, source: video.currentSrc || video.src || "" };
  }

  function matchesActivePostSnapshot(snapshot, videos, page, post, visibleArea) {
    const current = activePostSnapshot(videos, page, post, visibleArea);
    return Boolean(snapshot && current &&
      current.video === snapshot.video && current.source === snapshot.source);
  }

  // Only explicit popup analysis may refresh an already-open matching post.
  async function resolveOpenPostPlayback(api, rawUrl) {
    let post;
    try { post=postLink(rawUrl,rawUrl); } catch { return null; }
    if (!post || !["instagram","facebook"].includes(socialSite(post))) return null;
    const matches=tab=>{
      if (!tab || tab.incognito || !Number.isSafeInteger(tab.id) || tab.id<0) return false;
      try { return postLink(tab.url,tab.url)===post; } catch { return false; }
    };
    let tabs;
    try { tabs=(await api.tabs.query({})).filter(matches).slice(0,3); } catch { return null; }
    for (const tab of tabs) {
      let timer;
      try {
        const answer=await Promise.race([
          api.tabs.sendMessage(tab.id,{type:"downbound:resolve-open-post-playback",post},{frameId:0}),
          new Promise(resolve=>{timer=setTimeout(()=>resolve(null),4000);}),
        ]);
        const selection=validatePlaybackSelection(answer?.playback,post);
        if (!selection || selection.postUrl!==post || !matches(await api.tabs.get(tab.id))) continue;
        return {playback:selection,tabId:tab.id,frameId:0};
      } catch { /* Closed or navigated tab. */ }
      finally { clearTimeout(timer); }
    }
    return null;
  }

  // TikTok's ordinary share redirects sometimes omit the creator handle.
  // Recover it only from a successful exact-ID public detail document.
  function canonicalTikTokDetailPost(page,doc) {
    try {
      const u=new URL(page),id=/^\/@\/video\/(\d{15,25})\/?$/.exec(u.pathname)?.[1];
      if(u.origin!=="https://www.tiktok.com"||u.username||u.password||!id)return null;
      const node=doc?.getElementById?.("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.firstChild;
      if(!node||node.nodeType!==3||node.length>4_000_000)return null;
      const detail=JSON.parse(node.data)?.__DEFAULT_SCOPE__?.["webapp.video-detail"];
      const item=detail?.itemInfo?.itemStruct,author=item?.author?.uniqueId;
      if(detail?.statusCode!==0||item?.id!==id||!item.video||typeof author!=="string"||!/^[\w.-]{1,64}$/.test(author))return null;
      const post=u.origin+"/@"+author+"/video/"+id;
      for(const n of doc.querySelectorAll?.('link[rel="canonical"],meta[property="og:url"]')||[]){
        const value=n.getAttribute("href")||n.getAttribute("content");if(value&&postLink(value,page)!==post)return null;
      }
      return post;
    }catch{return null}
  }
  // A current web feed wrapper identifies the selected video by its exact
  // decimal post ID. Never interpret a CDN encoding or scroll index as a post.
  function tiktokFeedPlayerId(video, page) {
    if (socialSite(page) !== "tiktok" || !video?.isConnected) return null;
    const card = video.closest?.("article[data-e2e='recommend-list-item-container'], [data-e2e='recommend-list-item-container'], [data-item-id], [data-aweme-id]");
    const wrapper = video.closest?.("[id^='xgwrapper-']");
    // The current Explore hero uses the same unique player wrapper without
    // an article. Accept only the wrapper that owns this one media element.
    if (card && card.querySelectorAll("video").length !== 1) return null;
    if (!card && (!wrapper || wrapper.querySelectorAll?.("video").length !== 1)) return null;
    const ids = new Set();
    if (wrapper && (!card || card.contains(wrapper))) {
      const id = /^xgwrapper-\d{1,4}-(\d{15,25})$/.exec(wrapper.id || "")?.[1];
      if (id) ids.add(id);
    }
    for (const node of [card, video].filter(Boolean)) {
      for (const attr of ["data-item-id", "data-aweme-id"]) {
        const value = node.getAttribute?.(attr);
        if (/^\d{15,25}$/.test(value || "")) ids.add(value);
      }
    }
    return ids.size === 1 ? [...ids][0] : null;
  }
  function tiktokPostFromCardAuthor(video, page, id) {
    if (!id) return null;
    const card = video.closest?.("article[data-e2e='recommend-list-item-container'], [data-e2e='recommend-list-item-container'], [data-item-id], [data-aweme-id]");
    if (!card || card.querySelectorAll("video").length !== 1) return null;
    const authors = new Set();
    for (const a of card.querySelectorAll?.("a[data-e2e='video-author-uniqueid'], a[data-e2e='recommend-video-author-uniqueid'], [data-e2e='video-author-uniqueid'] a[href], [data-e2e='recommend-video-author-uniqueid'] a[href]") || []) {
      try {
        const u = new URL(a.href, page), author = /^\/@([\w.-]{1,64})\/?$/.exec(u.pathname)?.[1];
        if (u.origin === "https://www.tiktok.com" && !u.username && !u.password && author) authors.add(author);
      } catch {}
    }
    if (authors.size !== 1) return null;
    return "https://www.tiktok.com/@" + [...authors][0] + "/video/" + id;
  }
  async function resolveTikTokFeedPost(video, page, {fetchPage=fetch,parseDocument,isCurrent=()=>true}={}) {
    const id=tiktokFeedPlayerId(video,page),source=video?.currentSrc||video?.src;
    const stillCurrent=()=>isCurrent()&&tiktokFeedPlayerId(video,page)===id&&(video.currentSrc||video.src)===source;
    if(!id||!source||!stillCurrent())return null;
    const localPost = tiktokPostFromMetadata(id, video.ownerDocument) || tiktokPostFromCardAuthor(video, page, id) || observedTikTokPost(id);
    if (localPost && matchesTikTokPlayback(source, localPost, video.ownerDocument) !== false) {
      const sources = tiktokPlaybackSources(localPost, video.ownerDocument);
      if (sources.length && stillCurrent()) return {post:localPost,sources,id};
    }
    try {
      const origin=new URL(page).origin;
      if(origin!=="https://www.tiktok.com")return null;
      const response=await fetchPage(origin+"/@/video/"+id,{mode:"same-origin",redirect:"follow",signal:AbortSignal.timeout(5000)});
      if(!response.ok||!stillCurrent()||!/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type")||""))return null;
      const final=new URL(response.url);
      if(final.origin!==origin||final.username||final.password||!new RegExp("^/@[\\w.-]*/video/"+id+"/?$").test(final.pathname))return null;
      const reader=response.body.getReader(),decoder=new TextDecoder();
      let html="",bytes=0;
      while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>8_000_000){await reader.cancel();return null}html+=decoder.decode(value,{stream:true})}
      html+=decoder.decode();
      if(!stillCurrent())return null;
      const doc=parseDocument?parseDocument(html):(()=>{const template=document.createElement("template");template.innerHTML=html;return template.content})();
      const node=doc.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.firstChild;
      if(!node||node.nodeType!==3||node.length>4_000_000)return null;
      const detail=JSON.parse(node.data)?.__DEFAULT_SCOPE__?.["webapp.video-detail"];
      const item=detail?.itemInfo?.itemStruct,author=item?.author?.uniqueId;
      if(detail?.statusCode!==0||item?.id!==id||!item.video||typeof author!=="string"||!/^[\w.-]{1,64}$/.test(author))return null;
      const post=origin+"/@"+author+"/video/"+id;
      const finalPost=postLink(final.href,final.href);
      if(finalPost&&finalPost!==post)return null;
      for(const canonical of doc.querySelectorAll?.('link[rel="canonical"],meta[property="og:url"]')||[]){
        const value=canonical.getAttribute("href")||canonical.getAttribute("content");
        if(value&&postLink(value,page)!==post)return null;
      }
      const sources=tiktokPlaybackSources(post,doc);
      return stillCurrent()?{post,sources,id}:null;
    }catch{return null}
  }

  // Explicitly pasted site share links are navigation targets only. Never
  // turn them into claimed evidence for a feed player's captured bytes.
  function tiktokSharePost(value, page) {
    if (socialSite(page) !== "tiktok" || typeof value !== "string" || value.length > 2048) return null;
    try {
      const u = new URL(value.trim());
      if (u.protocol !== "https:" || !["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(u.hostname) ||
          u.username || u.password || u.port || !/^\/@[\w.-]+\/video\/\d{15,25}\/?$/.test(u.pathname)) return null;
      return postLink(u.href, page);
    } catch { return null; }
  }
  const links = {
    tiktokSharePost,
    tiktokFeedRecordsFromData,
    rememberTikTokFeedRecords,
    tiktokFeedPlayerId,
    canonicalTikTokDetailPost,
    resolveTikTokFeedPost,
    activePostSnapshot,
    matchesActivePostSnapshot,
    socialPlayerVisibleArea,
    socialPlayerSourceIdentity,
    activeSocialFeedVideo,
    resolveOpenPostPlayback,
    socialSite,
    allowedPlaybackHost,
    isFacebookByteRangeRequest,
    postLink,
    postForMediaElement,
    matchesTikTokPlayback,
    playbackResponseSource,
    tiktokPlaybackSource,
    tiktokPlaybackSources,
    fetchTikTokPlaybackSources,
    fetchPostPlaybackSources,
    metaPlaybackSources,
    metaEmbeddedPlaybackSources,
    metaEmbeddedPlaybackSourcesFromData,
    facebookPostId,
    facebookPostMediaSource,
    facebookPlaybackSourceForResponse,
    facebookPairedPlaybackSources,
    metaDashTrackChoices,
    postForCard,
    contextPost,
    dribbbleAsset,
    validatePlaybackSelection,
    browserPlaybackChoices,
  };
  globalThis.DownboundSocialLinks = links;
  if (typeof module === "object" && module.exports) module.exports = links;
})();
