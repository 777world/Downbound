"use strict";
const path=require("node:path"),fs=require("node:fs"),{desktopExitMarkerPath,markDesktopExited,clearDesktopExitMarker}=require("../browser-integration/DesktopExitMarker");
const file=root=>path.join(root,"user-quit.json");
function marked(root){return fs.existsSync(file(root));}
function mark(root){
 if(!markDesktopExited(desktopExitMarkerPath(path.join(root,"owner"))))throw Error("Could not persist browser exit protection.");
 const dest=file(root),temp=dest+"."+process.pid+".tmp";
 try{fs.writeFileSync(temp,JSON.stringify({quitAt:Date.now()}),{flag:"wx"});fs.renameSync(temp,dest);}
 finally{fs.rmSync(temp,{force:true});}
}
function clear(root){
 fs.rmSync(file(root),{force:true});
 if(!clearDesktopExitMarker(desktopExitMarkerPath(path.join(root,"owner"))))throw Error("Could not clear browser exit protection.");
}
module.exports={marked,mark,clear};