"use strict";
// Release gate: completion requires behavior parity, not merely named handlers.
// Each item requires actual packaged-path coverage before it can be removed.
const unresolved=Object.freeze([
 "media-social-capture-and-provider-parity",
 "media-live-playlist-and-metadata-parity",
 "private-authenticated-and-special-protocol-downloads",
 "browser-setup-pairing-and-copy-reconciliation",
 "full-settings-and-download-destination-parity",
 "file-management-tags-preview-and-verification",
 "debrid-phone-vpn-archive-and-scheduled-operation",
 "pulse-notifications-updates-and-desktop-lifecycle",
 "fresh-install-uninstall-and-full-browser-matrix"
]);
function readyForDefault(){return unresolved.length===0;}
function auditChannels(preload,handlers){
 const start=preload.indexOf("const channels = ["),end=preload.indexOf("const events = [",start);
 if(start<0||end<0)throw Error("Preload channel inventory unavailable.");
 const required=[...preload.slice(start,end).matchAll(/"([^"]+:[^"]+)"/g)].map(m=>m[1]);
 if(!required.length||new Set(required).size!==required.length)throw Error("Invalid channel inventory.");
 const wired=required.filter(k=>typeof handlers[k]==="function"),missing=required.filter(k=>typeof handlers[k]!=="function");
 return{required:required.length,wired:wired.length,missing,unresolved:[...unresolved],ready:missing.length===0&&readyForDefault()};
}
module.exports={unresolved,readyForDefault,auditChannels};