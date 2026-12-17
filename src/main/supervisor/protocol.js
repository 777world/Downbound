"use strict";
const {MAX_ROWS,MAX_PAGE}=require("./library");
const mediaWire=require("./media-wire"),torrentWire=require("./torrent-wire"),unified=require("./unified-library"),rss=require("./rss-wire"),queues=require("./queues-wire"),actions=require("./transfer-actions-wire"),sync=require("./incremental-library");
const VERSION = 1;
const MAX_BATCH=64;
const uuid=x=>typeof x==="string"&&UUID.test(x);
function validAdd(a){const q=require("./queue-selection");if(!exact(a,["url","filename","startImmediately",...q.queueKeys(a)])||!q.validQueueOption(a)||typeof a.url!=="string"||a.url.length>2048||typeof a.filename!=="string"||a.filename.length>200||/[<>:"/\\|?*\x00-\x1f\x7f]/.test(a.filename)||a.filename==="."||a.filename===".."||typeof a.startImmediately!=="boolean")return false;try{const u=new URL(a.url);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password&&!u.hash&&!/(^|\.)(mega\.nz|mega\.co\.nz|mega\.io)$/.test(u.hostname);}catch{return false;}}
const MAX_PENDING = 16;
const MAX_FRAME_BYTES = 8192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_CODES = new Set(["INVALID_REQUEST","BUSY","UNAVAILABLE","NOT_FOUND","TIMEOUT","DISCONNECTED","PROTOCOL_ERROR"]);
const CONTROL_ACTIONS = new Set(["pause","resume","cancel","undo"]);
const CONTROL_STATES = new Set(["pending","applied","rejected","uncertain"]);
const STATES = new Set(["queued","pending","connecting","downloading","processing","seeding","paused","retrying","completed","failed","cancelled"]);
class SupervisorError extends Error {
  constructor(code) { super(code); this.name = "SupervisorError"; this.code = code; }
}
function plain(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}
function exact(value, keys) {
  return plain(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
}
function id(value) { return Number.isSafeInteger(value) && value > 0; }
function bounded(value) {
  try { return Buffer.byteLength(JSON.stringify(value),"utf8") <= MAX_FRAME_BYTES; }
  catch { return false; }
}
function parseRequest(value) {
  if (!exact(value,["v","id","op","args"]) || value.v !== VERSION || !id(value.id) || !bounded(value)) throw new SupervisorError("INVALID_REQUEST");
  if(typeof value.op==="string"&&value.op.startsWith("media.")){if(!mediaWire.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("preferences.")){if(!require("./preferences").validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("review.")){if(!require("./browser-review").validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("files.")){if(!require("./file-access").validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("destinations.")){if(!require("./destination-wire").validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("compat.")){if(!require("./compatibility").validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(["background.stop","background.retire","background.quit"].includes(value.op)){if(!exact(value.args,[]))throw new SupervisorError("INVALID_REQUEST");}
  else if(value.op==="browser.status"){if(!exact(value.args,[]))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("sync.")){if(!sync.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("actions.")){if(!actions.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("queues.")){if(!queues.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("rss.")){if(!rss.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("unified.")){if(!unified.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if(typeof value.op==="string"&&value.op.startsWith("torrent.")){if(!torrentWire.validRequest(value.op,value.args))throw new SupervisorError("INVALID_REQUEST");}
  else if (value.op === "health" || value.op === "transfers.summary" || value.op==="library.open" || value.op==="control.info") {
    if (!exact(value.args,[])) throw new SupervisorError("INVALID_REQUEST");
  } else if(["control.add","control.bulk","control.job-status"].includes(value.op)){
    const a=value.args,add=value.op==="control.add",bulk=value.op==="control.bulk";
    if(!exact(a,add?["epoch","commandId","input"]:bulk?["epoch","commandId","action","ids"]:["epoch","commandId"])||!uuid(a.epoch)||!uuid(a.commandId)||(add&&!validAdd(a.input))||(bulk&&(!["pause","resume"].includes(a.action)||!Array.isArray(a.ids)||a.ids.length>MAX_BATCH||!a.ids.every(uuid)||new Set(a.ids).size!==a.ids.length)))throw new SupervisorError("INVALID_REQUEST");
  } else if(value.op==="control.submit" || value.op==="control.status"){
    const submit=value.op==="control.submit",a=value.args;
    if(!exact(a,submit?["epoch","commandId","id","action","expected",...(a?.action==="undo"?["undoToken"]:[])]:["epoch","commandId"])||![a.epoch,a.commandId,...(submit?[a.id]:[])].every(x=>typeof x==="string"&&UUID.test(x))||(submit&&(!CONTROL_ACTIONS.has(a.action)||!STATES.has(a.expected)||(a.action==="undo"&&(typeof a.undoToken!=="string"||!UUID.test(a.undoToken))))))throw new SupervisorError("INVALID_REQUEST");
  } else if(value.op==="library.page" || value.op==="library.close"){
    if(!exact(value.args,value.op==="library.page"?["token","offset"]:["token"])||typeof value.args.token!=="string"||!UUID.test(value.args.token)|| (value.op==="library.page"&&(!Number.isSafeInteger(value.args.offset)||value.args.offset<0||value.args.offset>MAX_ROWS)))throw new SupervisorError("INVALID_REQUEST");
  } else if (value.op === "transfers.get" || value.op === "transfers.display") {
    if (!exact(value.args,["id"]) || typeof value.args.id !== "string" || !UUID.test(value.args.id)) throw new SupervisorError("INVALID_REQUEST");
  } else throw new SupervisorError("INVALID_REQUEST");
  return value;
}
function nonnegative(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0; }
function validDisplay(result) {
  return exact(result,["id","status","downloadedSize","totalSize","speed","filename","createdAt","kind","category"]) &&
    typeof result.id==="string" && UUID.test(result.id) && STATES.has(result.status) &&
    ["downloadedSize","totalSize","speed"].every(k=>nonnegative(result[k])) &&
    typeof result.filename==="string" && result.filename.length>0 && result.filename.length<=255 && !/[\\/\x00-\x1f\x7f]/.test(result.filename) &&
    typeof result.createdAt==="string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(result.createdAt) && Number.isFinite(Date.parse(result.createdAt)) &&
    result.kind==="file" && typeof result.category==="string" && /^[A-Za-z ]{1,32}$/.test(result.category);
}
function validResult(op,result) {
  if(op.startsWith("media."))return mediaWire.validResult(op,result);
  if(op.startsWith("torrent."))return torrentWire.validResult(op,result);
  if(op.startsWith("unified."))return unified.validResult(op,result);
  if(op.startsWith("rss."))return rss.validResult(op,result);
  if(op.startsWith("queues."))return queues.validResult(op,result);
  if(op.startsWith("actions."))return actions.validResult(op,result);
  if(op.startsWith("sync."))return sync.validResult(op,result);
  if(op.startsWith("preferences."))return require("./preferences").validResult(op,result);
  if(op.startsWith("review."))return require("./browser-review").validResult(op,result);
  if(op.startsWith("files."))return require("./file-access").validResult(op,result);
  if(op.startsWith("destinations."))return require("./destination-wire").validResult(op,result);
  if(op.startsWith("compat."))return require("./compatibility").validResult(op,result);
  if(["background.stop","background.retire","background.quit"].includes(op))return exact(result,["stopping"])&&result.stopping===true;
  if(op==="browser.status")return require("./browser-status").validResult(result);
  if(["control.add","control.bulk","control.job-status"].includes(op)){
    if(!exact(result,["epoch","commandId","kind","state","result"])||!uuid(result.epoch)||!uuid(result.commandId)||!["add","bulk"].includes(result.kind)||!CONTROL_STATES.has(result.state))return false;
    if(result.state!=="applied")return result.result===null;
    const r=result.result;return result.kind==="add"?exact(r,["id"])&&uuid(r.id):exact(r,["count","total","failed"])&&Object.values(r).every(n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_BATCH)&&r.count+r.failed===r.total;
  }
  if(op==="control.info")return exact(result,["epoch"])&&typeof result.epoch==="string"&&UUID.test(result.epoch);
  if(["control.submit","control.status"].includes(op))return exact(result,["epoch","commandId","id","action","state",...(Object.hasOwn(result??{},"undoToken")?["undoToken"]:[])])&&(!Object.hasOwn(result,"undoToken")||(result.action==="pause"&&result.state==="applied"&&typeof result.undoToken==="string"&&UUID.test(result.undoToken)))&&[result.epoch,result.commandId,result.id].every(x=>typeof x==="string"&&UUID.test(x))&&CONTROL_ACTIONS.has(result.action)&&CONTROL_STATES.has(result.state);
  if(op==="library.open")return exact(result,["token","total"])&&typeof result.token==="string"&&UUID.test(result.token)&&Number.isSafeInteger(result.total)&&result.total>=0&&result.total<=MAX_ROWS;
  if(op==="library.close")return exact(result,["closed"])&&result.closed===true;
  if(op==="library.page")return exact(result,["token","total","offset","next","rows"])&&typeof result.token==="string"&&UUID.test(result.token)&&[result.total,result.offset,result.next].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=MAX_ROWS)&&result.offset<=result.next&&result.next<=result.total&&Array.isArray(result.rows)&&result.rows.length<=MAX_PAGE&&result.next===result.offset+result.rows.length&&(result.next>result.offset||result.next===result.total)&&result.rows.every(validDisplay);
  if(op==="transfers.display")return validDisplay(result);
  if (op === "health") return exact(result,["ready"]) && result.ready === true;
  if (op === "transfers.summary") return exact(result,["total","active","paused","completed","failed"]) && Object.values(result).every(v=>Number.isSafeInteger(v)&&v>=0) && result.active+result.paused+result.completed+result.failed<=result.total;
  return op === "transfers.get" && exact(result,["id","status","downloadedSize","totalSize","speed"]) && typeof result.id === "string" && UUID.test(result.id) && STATES.has(result.status) && ["downloadedSize","totalSize","speed"].every(k=>nonnegative(result[k]));
}
function parseReply(value,request) {
  if (!plain(value) || value.v!==VERSION || value.id!==request.id || !bounded(value)) throw new SupervisorError("PROTOCOL_ERROR");
  if (value.ok===true && exact(value,["v","id","ok","result"]) && validResult(request.op,value.result) && (!request.op.startsWith("media.")||mediaWire.matches(request.op,value.result,request.args)) && (!request.op.startsWith("torrent.")||torrentWire.matches(request.op,value.result,request.args)) && (!request.op.startsWith("unified.")||unified.matches(request.op,value.result,request.args)) && (!request.op.startsWith("rss.")||rss.matches(request.op,value.result,request.args)) && (!request.op.startsWith("queues.")||queues.matches(request.op,value.result,request.args)) && (!request.op.startsWith("actions.")||actions.matches(request.op,value.result,request.args)) && (!request.op.startsWith("sync.")||sync.matches(request.op,value.result,request.args)) && (!request.op.startsWith("preferences.")||require("./preferences").matches(request.op,value.result,request.args)) && (!request.op.startsWith("review.")||require("./browser-review").matches(request.op,value.result,request.args)) && (!request.op.startsWith("files.")||require("./file-access").matches(request.op,value.result,request.args)) && (!request.op.startsWith("compat.")||require("./compatibility").matches(request.op,value.result,request.args)) && (!["transfers.get","transfers.display"].includes(request.op) || request.args.id===value.result.id) && (!["control.submit","control.status"].includes(request.op)||(value.result.epoch===request.args.epoch&&value.result.commandId===request.args.commandId&&(request.op!=="control.submit"||(value.result.id===request.args.id&&value.result.action===request.args.action)))) && (!["control.add","control.bulk","control.job-status"].includes(request.op)||(value.result.epoch===request.args.epoch&&value.result.commandId===request.args.commandId&&(request.op==="control.job-status"||value.result.kind===request.op.slice(8)))) && (request.op!=="library.page"||(value.result.token===request.args.token&&value.result.offset===request.args.offset))) return value.result;
  if (value.ok===false && exact(value,["v","id","ok","code"]) && ERROR_CODES.has(value.code)) throw new SupervisorError(value.code);
  throw new SupervisorError("PROTOCOL_ERROR");
}
module.exports={VERSION,MAX_PENDING,MAX_FRAME_BYTES,SupervisorError,parseRequest,parseReply,validResult,id,bounded,STATES,CONTROL_ACTIONS,MAX_BATCH,validAdd};
