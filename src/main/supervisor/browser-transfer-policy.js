"use strict";
const {browsers}=require("../browser-integration/catalog"),{isSensitiveHeader}=require("../utils/sensitive-headers");
const known=new Set(browsers.map(b=>b.id));
const isBrowser=i=>!!(i?.browserSource||i?.browserTransferId||i?.browserPage||i?.retainsBrowserCopy);
function eligibleBrowser(i,manager){
 if(!isBrowser(i)||!known.has(i.browserSource)||i.kind!=="file"||i.privateSession||i.sessionRequired||i.sessionHeaders||i.networkPolicy||i.playbackRequired||i.playbackUrl||i.browserPayloadPath||i.browserPayloadSha256||i.returnedToBrowser||i.retainsBrowserCopy||i.pendingBrowserReconciliation||i.awaitingBrowserConfirmation||i.browserManaged||i.cookieJar||manager?.cookieJars?.has(i.id)||manager?.rememberedSessions?.has(i.id)||Object.keys(i.headers||{}).some(isSensitiveHeader))return false;
 // Never infer transferable authority from a browser ID alone: only
 // ordinary unsigned HTTP(S) file jobs with no retained browser copy.
 try{const u=new URL(i.url);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password&&!u.search&&!u.hash&&!require("../engine/mega-links").isMegaShare(i.url);}catch{return false;}
}
module.exports={isBrowser,eligibleBrowser};