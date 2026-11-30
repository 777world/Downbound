const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { WebSocketServer } = require("./WebSocketServer");
test("unauthenticated WebSocket ping is not proof of an extension connection", async (t) => {
  const bridge = new WebSocketServer({ port: 0, token: "a".repeat(64) });
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const client = new WebSocket(`ws://127.0.0.1:${bridge.status().port}`);
  await new Promise((resolve, reject) => {
    client.once("open", resolve);
    client.once("error", reject);
  });
  t.after(async () => {
    client.terminate();
    await bridge.close();
  });
  const reply = new Promise((resolve) =>
    client.once("message", (raw) => resolve(JSON.parse(raw))),
  );
  client.send(JSON.stringify({ type: "ping" }));
  assert.equal((await reply).authenticated, false);
  assert.equal(bridge.status().clients, 0);
});

test("invalid pairing closes the connection on the first rejected credential", async (t) => {
  const bridge = new WebSocketServer({ port: 0, token: "a".repeat(64) });
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const client = await openClient(bridge);
  t.after(async () => {
    client.terminate();
    await bridge.close();
  });
  const reply = await exchange(client, {
    type: "authenticate",
    token: "b".repeat(64),
    transport: "websocket",
  });
  assert.equal(reply.type, "authentication-error");
  const [code, reason] = await new Promise((resolve) =>
    client.once("close", (status, message) => resolve([status, message.toString()])),
  );
  assert.equal(code, 1008);
  assert.equal(reason, "Invalid pairing");
});

async function openClient(bridge, origin) {
  const client = new WebSocket(
    `ws://127.0.0.1:${bridge.status().port}`,
    origin ? { origin } : {},
  );
  await new Promise((resolve, reject) => {
    client.once("open", resolve);
    client.once("error", reject);
  });
  return client;
}
function exchange(client, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Bridge timeout")), 3000);
    client.once("message", (raw) => {
      clearTimeout(timer);
      resolve(JSON.parse(raw));
    });
    client.send(JSON.stringify(payload));
  });
}

test("only post-bound TikTok playback reports reach the fast-download cache", async (t) => {
  const { PlaybackCapture } = require("../media/PlaybackCapture");
  const { CHROMIUM_ID } = require("./catalog");
  const cache = new PlaybackCapture();
  const token = "f".repeat(64);
  const bridge = new WebSocketServer({
    port: 0,
    clientTokens: { chrome: token },
    onMediaDetected: (message) => cache.record(message),
  });
  t.after(() => bridge.close());
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const client = await openClient(bridge, `chrome-extension://${CHROMIUM_ID}`);
  try {
    assert.equal((await exchange(client, { type: "authenticate", token, transport: "websocket" })).success, true);
    assert.equal((await exchange(client, { type: "hello", browserId: "chrome", extensionId: CHROMIUM_ID, protocol: 2 })).success, true);
    const report = {
      type: "media-detected",
      url: "https://v16.tiktokcdn.com/clip.mp4",
      pageUrl: "https://www.tiktok.com/@creator/video/7234567890123456789",
      mimeType: "video/mp4",
    };
    client.send(JSON.stringify(report));
    // A ping on the same socket fences each passive report, which has no reply.
    assert.equal((await exchange(client, { type: "ping" })).authenticated, true);
    assert.equal(cache.find(report.pageUrl), null);
    client.send(JSON.stringify({ ...report, captureBinding: "tiktok-post-v1" }));
    assert.equal((await exchange(client, { type: "ping" })).authenticated, true);
    const capture = cache.find(report.pageUrl);
    assert.equal(cache.resolve(report.pageUrl, capture.id).url, report.url);

    const modernPost = "https://www.tiktok.com/@creator/video/7234567890123456790";
    const modernStream = "https://v16.tiktokcdn.com/clip.mp4?item_id=7234567890123456790";
    client.send(JSON.stringify({
      type: "media-detected",
      url: modernStream,
      streamUrl: modernStream,
      pageUrl: modernPost,
      postUrl: modernPost,
      captureBinding: "social-playback-v1",
      captureId: "123e4567-e89b-12d3-a456-426614174000",
      site: "tiktok",
      sourceType: "progressive",
      mimeType: "video/mp4",
      width: 720,
      height: 1280,
      duration: 18,
      responseMetadata: {
        statusCode: 200,
        totalSize: 123456,
        acceptRanges: true,
        rangeObserved: false,
        etag: '"observed-v1"',
        observedAt: Date.now(),
      },
    }));
    assert.equal((await exchange(client, { type: "ping" })).authenticated, true);
    const modernCapture = cache.find(modernPost);
    assert.ok(modernCapture);
    assert.equal(modernCapture.estimatedSize, 123456);
    assert.equal(Object.hasOwn(modernCapture, "responseMetadata"), false);
    const selection = cache.resolve(modernPost, modernCapture.id, "chrome");
    assert.equal(selection.responseMetadata.etag, '"observed-v1"');
    assert.equal(selection.responseMetadata.totalSize, 123456);
    assert.equal(selection.responseMetadata.resourceHash.length, 64);
    assert.equal(cache.resolve(modernPost, modernCapture.id).url, modernStream);

    const invalidPost = "https://www.tiktok.com/@creator/video/7234567890123456791";
    const invalidStream = "https://v16.tiktokcdn.com/clip.mp4?item_id=7234567890123456791";
    const invalidMetadataReply = new Promise((resolve) =>
      client.once("message", (raw) => resolve(JSON.parse(raw))),
    );
    client.send(JSON.stringify({
      type: "media-detected",
      url: invalidStream,
      streamUrl: invalidStream,
      pageUrl: invalidPost,
      postUrl: invalidPost,
      captureBinding: "social-playback-v1",
      captureId: "123e4567-e89b-12d3-a456-426614174003",
      site: "tiktok",
      sourceType: "progressive",
      mimeType: "video/mp4",
      active: true,
      responseMetadata: {
        statusCode: 206,
        totalSize: 123456,
        rangeObserved: false,
      },
    }));
    assert.equal((await invalidMetadataReply).type, "error");
    assert.equal((await exchange(client, { type: "ping" })).authenticated, true);
    assert.equal(cache.find(invalidPost), null);
  } finally {
    client.terminate();
  }
});

test("the authenticated browser bridge hands off only a validated active social playback selection", async (t) => {
  const requests = [];
  const token = "a".repeat(64);
  const { CHROMIUM_ID } = require("./catalog");
  const bridge = new WebSocketServer({
    port: 0,
    clientTokens: { chrome: token },
    onDownloadRequest: async (request) => {
      requests.push(request);
      return { action: "queued", id: "task" };
    },
  });
  t.after(() => bridge.close());
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const client = await openClient(bridge, `chrome-extension://${CHROMIUM_ID}`);
  t.after(() => client.terminate());
  assert.equal((await exchange(client, { type: "authenticate", token, transport: "websocket" })).success, true);
  assert.equal((await exchange(client, {
      type: "hello", browserId: "chrome", extensionId: CHROMIUM_ID, protocol: 2,
  })).success, true);
  const playback = {
    captureBinding: "social-playback-v1",
    captureId: "123e4567-e89b-12d3-a456-426614174000",
    postUrl: "https://www.instagram.com/reel/AbC123/",
    streamUrl: "https://scontent.cdninstagram.com/reel/clip.mp4?token=temporary",
    mimeType: "video/mp4",
    width: 720,
    height: 1280,
    active: true,
    title: "Instagram Reel",
  };
  const accepted = await exchange(client, {
    type: "download",
    requestId: "playback-1",
    url: playback.streamUrl,
    page: playback.postUrl,
    kind: "media",
    playback,
  });
  assert.equal(accepted.success, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].playback.sourceType, "progressive");
  assert.equal(requests[0].playback.postUrl, playback.postUrl);
  assert.equal(requests[0].url, playback.streamUrl);

  const rejected = await exchange(client, {
    type: "download",
    requestId: "playback-2",
    url: "https://evil.example/clip.mp4",
    page: playback.postUrl,
    kind: "media",
    playback: { ...playback, streamUrl: "https://evil.example/clip.mp4" },
  });
  assert.equal(rejected.success, false);
  assert.match(rejected.error, /could not be verified/i);
  assert.equal(requests.length, 1);
});

test("non-loopback Host headers are refused before the WebSocket handshake", async (t) => {
  const bridge = new WebSocketServer({ port: 0, token: "a".repeat(64) });
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  t.after(() => bridge.close());
  const client = new WebSocket(`ws://127.0.0.1:${bridge.status().port}`, {
    headers: { Host: "attacker.example" },
  });
  const error = await new Promise((resolve) => client.once("error", resolve));
  assert.match(error.message, /401/);
  client.terminate();
});

test("native bootstrap provisions a browser-specific direct credential", async (t) => {
  const edgeToken = "e".repeat(64);
  const bridge = new WebSocketServer({
    port: 0,
    nativeToken: "c".repeat(64),
    recoveryToken: "d".repeat(64),
    clientTokens: { edge: edgeToken },
  });
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const client = await openClient(bridge);
  t.after(async () => {
    client.terminate();
    await bridge.close();
  });
  assert.equal(
    (
      await exchange(client, {
        type: "authenticate",
        token: "c".repeat(64),
        transport: "native",
      })
    ).protocol,
    2,
  );
  const hello = await exchange(client, {
    type: "hello",
    browserId: "edge",
    extensionId: require("./catalog").CHROMIUM_ID,
    version: "test",
  });
  assert.equal(hello.success, true);
  assert.equal(hello.transport, "native");
  assert.equal(hello.pairingToken, edgeToken);
});

test("provisioned direct credentials are bound to one browser and unsafe request headers are rejected", async (t) => {
  let downloads = 0;
  const bridge = new WebSocketServer({
    port: 0,
    nativeToken: "c".repeat(64),
    recoveryToken: "d".repeat(64),
    clientTokens: { brave: "b".repeat(64) },
    onDownloadRequest: async () => {
      downloads++;
      return { action: "queued" };
    },
  });
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const { CHROMIUM_ID } = require("./catalog");
  const client = await openClient(bridge, `chrome-extension://${CHROMIUM_ID}`);
  t.after(async () => {
    client.terminate();
    await bridge.close();
  });
  assert.equal(
    (
      await exchange(client, {
        type: "authenticate",
        token: "b".repeat(64),
        transport: "websocket",
      })
    ).success,
    true,
  );
  const wrong = await exchange(client, {
    type: "hello",
    browserId: "chrome",
    extensionId: CHROMIUM_ID,
  });
  assert.equal(wrong.success, false);
  assert.match(wrong.error, /different browser/i);
  assert.equal(
    (
      await exchange(client, {
        type: "hello",
        browserId: "brave",
        extensionId: CHROMIUM_ID,
      })
    ).success,
    true,
  );
  const rejected = await exchange(client, {
    type: "download",
    requestId: "unsafe",
    url: "https://example.test/file",
    headers: { Host: "attacker.test" },
  });
  assert.equal(rejected.success, false);
  assert.match(rejected.error, /Host header cannot be supplied/i);
  assert.equal(downloads, 0);
});

test("a provisioned browser credential reconnects and hands off after the desktop bridge restarts", async () => {
  const token = "f".repeat(64);
  const { CHROMIUM_ID } = require("./catalog");
  const options = {
    port: 0,
    clientTokens: { chrome: token },
  };
  let bridge = new WebSocketServer(options);
  const waitForListening = (server) =>
    new Promise((resolve, reject) => {
      server.server.once("listening", resolve);
      server.server.once("error", reject);
    });
  const establish = async (server) => {
    const client = await openClient(
      server,
      `chrome-extension://${CHROMIUM_ID}`,
    );
    assert.equal(
      (
        await exchange(client, {
          type: "authenticate",
          token,
          transport: "websocket",
          protocol: 2,
        })
      ).success,
      true,
    );
    assert.equal(
      (
        await exchange(client, {
          type: "hello",
          browserId: "chrome",
          extensionId: CHROMIUM_ID,
          version: "test",
          protocol: 2,
        })
      ).connected,
      true,
    );
    return client;
  };

  await waitForListening(bridge);
  const port = bridge.status().port;
  const first = await establish(bridge);
  first.terminate();
  await bridge.close();

  let handedOff = null;
  bridge = new WebSocketServer({
    ...options,
    port,
    onDownloadRequest: async (request) => {
      handedOff = request;
      return { action: "queued", id: "after-restart" };
    },
  });
  try {
    await waitForListening(bridge);
    const second = await establish(bridge);
    const result = await exchange(second, {
      type: "download",
      requestId: "restart-request",
      url: "https://example.test/after-restart.bin",
    });
    assert.equal(result.success, true);
    assert.equal(result.id, "after-restart");
    assert.equal(handedOff.source, "chrome");
    assert.equal(bridge.status().sessions[0].credential, "provisioned");
    second.terminate();
  } finally {
    await bridge.close();
  }
});

test("authenticated passive capture preserves complete Instagram and Facebook paired tracks", async t=>{
  const {PlaybackCapture}=require("../media/PlaybackCapture");
  const {CHROMIUM_ID}=require("./catalog");
  const {PlaybackDownloadRouter}=require("../media/PlaybackDownloadRouter");
  const cache=new PlaybackCapture();
  const token="d".repeat(64);
  const bridge=new WebSocketServer({port:0,clientTokens:{chrome:token},onMediaDetected:message=>cache.record(message)});
  t.after(()=>bridge.close());
  await new Promise((resolve,reject)=>{bridge.server.once("listening",resolve);bridge.server.once("error",reject);});
  const client=await openClient(bridge,"chrome-extension://"+CHROMIUM_ID);
  try{
    assert.equal((await exchange(client,{type:"authenticate",token,transport:"websocket"})).success,true);
    assert.equal((await exchange(client,{type:"hello",browserId:"chrome",extensionId:CHROMIUM_ID,protocol:2})).success,true);
    for(const [post,host,site] of [["https://www.instagram.com/reel/ABC123/","scontent.cdninstagram.com","instagram"],["https://www.facebook.com/watch/?v=12345","video.fbcdn.net","facebook"]]){
      const streamUrl="https://"+host+"/video.mp4";
      const audioStreamUrl="https://"+host+"/audio.m4a";
      const captureId="123e4567-e89b-12d3-a456-426614174000";
      const payload={type:"media-detected",url:streamUrl,streamUrl,audioStreamUrl,pageUrl:post,postUrl:post,captureBinding:"social-playback-v1",captureId,sourceType:"dash",mimeType:"application/dash+xml",active:true,width:720,height:1280};
      client.send(JSON.stringify({...payload,audioStreamUrl:"https://evil.example/audio.m4a"}));
      await exchange(client,{type:"ping"});
      assert.equal(cache.find(post),null);
      client.send(JSON.stringify({...payload,audioStreamUrl:undefined}));
      await exchange(client,{type:"ping"});
      assert.equal(cache.find(post),null);
      client.send(JSON.stringify(payload));
      await exchange(client,{type:"ping"});
      const capture=cache.find(post);
      assert.ok(capture);
      assert.equal(capture.sourceType,"dash");
      assert.equal(Object.hasOwn(capture,"audioStreamUrl"),false);
      const selection=cache.resolve(post,capture.id,"chrome");
      assert.equal(selection.audioStreamUrl,audioStreamUrl);
      let input;
      await new PlaybackDownloadRouter().enqueue(selection,{}, {addDownload:async data=>{input=data;return "job";}});
      assert.equal(input.playbackAudioUrl,audioStreamUrl);
      assert.equal(input.playbackUrl,streamUrl);
      assert.equal(input.playbackSite,site);
    }
  }finally{client.terminate();}
});

test("bridge refuses ambiguous Host syntax and conflicting or non-string request headers",()=>{
 const {loopbackHost,cleanHeaders}=require("./WebSocketServer");
 for(const host of ["localhost:garbage","localhost:65536","localhost:0","localhost:80:90","[::1]suffix","localhost@evil.test","127.0.0.1 ","localhost:80/path"])assert.equal(loopbackHost(host),false,host);
 for(const host of ["localhost","localhost:29615","127.0.0.1:29615","[::1]:29615"])assert.equal(loopbackHost(host),true);
 for(const headers of [{Cookie:"a=1",cookie:"b=2"},{Accept:["*/*"]},{Accept:null},{Expect:"100-continue"},{"Keep-Alive":"timeout=10"},{"Http2-Settings":"test"},JSON.parse('{"__proto__":"test"}'),{" Cookie":"a=1"}])assert.throws(()=>cleanHeaders(headers));
 assert.deepEqual(cleanHeaders({Cookie:"a=1",Referer:"https://example.test/","User-Agent":"browser"}),{Cookie:"a=1",Referer:"https://example.test/","User-Agent":"browser"});
});

test("browser command results remain bound to their originating connection and disconnect clears pending commands", async (t) => {
  const { CHROMIUM_ID } = require("./catalog");
  const bridge = new WebSocketServer({port:0,clientTokens:{chrome:"a".repeat(64),brave:"b".repeat(64)}});
  await new Promise((resolve,reject)=>{bridge.server.once("listening",resolve);bridge.server.once("error",reject)});
  const owner = await openClient(bridge, "chrome-extension://"+CHROMIUM_ID);
  const other = await openClient(bridge, "chrome-extension://"+CHROMIUM_ID);
  t.after(async()=>{owner.terminate();other.terminate();await bridge.close()});
  for(const [client,browserId,token] of [[owner,"chrome","a".repeat(64)],[other,"brave","b".repeat(64)]]){
    assert.equal((await exchange(client,{type:"authenticate",token})).success,true);
    assert.equal((await exchange(client,{type:"hello",browserId,extensionId:CHROMIUM_ID})).success,true);
  }
  const nextCommand=()=>new Promise(resolve=>owner.once("message",raw=>resolve(JSON.parse(raw))));
  let incoming=nextCommand();
  let result=bridge.browserFetch("chrome",{url:"https://example.test/file",filename:"file.bin"});
  let command=await incoming;
  other.send(JSON.stringify({type:"browser-download-result",requestId:command.requestId,success:true,browserAssisted:true}));
  await exchange(other,{type:"ping"});
  assert.equal(bridge.browserCommands.has(command.requestId),true);
  owner.send(JSON.stringify({type:"browser-download-result",requestId:command.requestId,success:true,browserAssisted:true}));
  assert.equal((await result).success,true);
  assert.equal(bridge.browserCommands.size,0);
  incoming=nextCommand();
  result=bridge.browserFetch("chrome",{url:"https://example.test/next",filename:"next.bin"});
  command=await incoming;
  const closed=new Promise(resolve=>owner.once("close",resolve));
  owner.close();await closed;
  const outcome=await Promise.race([result,new Promise(resolve=>setTimeout(()=>resolve("timeout"),500))]);
  assert.notEqual(outcome,"timeout");
  assert.equal(outcome.success,false);
  assert.match(outcome.error,/disconnected/i);
  assert.equal(bridge.browserCommands.size,0);
  assert.equal((await exchange(other,{type:"ping"})).authenticated,true);
});

test("authenticated bridge sessions cannot change their credential or browser identity in place", async t => {
  const {CHROMIUM_ID}=require("./catalog");
  const recovery="a".repeat(64), chrome="b".repeat(64), brave="c".repeat(64);
  const bridge=new WebSocketServer({port:0,recoveryToken:recovery,clientTokens:{chrome,brave}});
  await new Promise((resolve,reject)=>{bridge.server.once("listening",resolve);bridge.server.once("error",reject)});
  const a=await openClient(bridge,"chrome-extension://"+CHROMIUM_ID);
  const b=await openClient(bridge,"chrome-extension://"+CHROMIUM_ID);
  t.after(async()=>{a.terminate();b.terminate();await bridge.close()});
  assert.equal((await exchange(a,{type:"authenticate",token:chrome})).success,true);
  assert.equal((await exchange(a,{type:"hello",browserId:"chrome",extensionId:CHROMIUM_ID,protocol:2})).success,true);
  assert.equal((await exchange(a,{type:"authenticate",token:chrome})).success,true);
  const closed=new Promise(resolve=>a.once("close",code=>resolve(code)));
  const changed=await exchange(a,{type:"authenticate",token:brave});
  assert.equal(changed.success,false);
  assert.equal(await closed,1008);
  assert.equal((await exchange(b,{type:"authenticate",token:recovery})).success,true);
  const hello={type:"hello",browserId:"chrome",extensionId:CHROMIUM_ID,protocol:2};
  assert.equal((await exchange(b,hello)).success,true);
  assert.equal((await exchange(b,hello)).success,true);
  const renamed=await exchange(b,{...hello,browserId:"brave"});
  assert.equal(renamed.success,false);
  assert.equal(bridge.status().sessions.filter(s=>s.browserId==="brave").length,0);
  assert.equal((await exchange(b,{type:"ping"})).authenticated,true);
});

test("authenticated MSE live handoff requires a bounded duration and forwards only validated player evidence", async (t) => {
  const requests = [];
  const token = "c".repeat(64);
  const { CHROMIUM_ID } = require("./catalog");
  const bridge = new WebSocketServer({
    port: 0,
    clientTokens: { chrome: token },
    onDownloadRequest: async (request) => {
      requests.push(request);
      return { action: "queued", id: "mse-live-task" };
    },
  });
  t.after(() => bridge.close());
  await new Promise((resolve, reject) => {
    bridge.server.once("listening", resolve);
    bridge.server.once("error", reject);
  });
  const client = await openClient(bridge, `chrome-extension://${CHROMIUM_ID}`);
  t.after(() => client.terminate());
  assert.equal((await exchange(client, { type: "authenticate", token, transport: "websocket" })).success, true);
  assert.equal((await exchange(client, {
    type: "hello", browserId: "chrome", extensionId: CHROMIUM_ID, protocol: 2,
  })).success, true);
  const page = "https://tango.me/Quiet_storm";
  const evidence = {
    candidates: [{ url: "https://live.example.org/master.m3u8", type: "hls" }],
    tracks: [
      { kind: "video", urls: ["https://live.example.org/v1.ts", "https://live.example.org/v2.ts"], unattributed: 0 },
    ],
  };
  const accepted = await exchange(client, {
    type: "download", requestId: "mse-live-1", url: page, page, kind: "media",
    websiteAttribution: evidence, liveRecordingSeconds: 300, transferId: "mse-live-1",
  });
  assert.equal(accepted.success, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].liveRecordingSeconds, 300);
  assert.equal(requests[0].websiteAttribution.tracks[0].kind, "video");
  const rejected = await exchange(client, {
    type: "download", requestId: "mse-live-2", url: page, page, kind: "media",
    websiteAttribution: evidence, liveRecordingSeconds: 999, transferId: "mse-live-2",
  });
  assert.equal(rejected.type, "error");
  assert.match(rejected.error, /recording duration/);
  assert.equal(requests.length, 1);
});
