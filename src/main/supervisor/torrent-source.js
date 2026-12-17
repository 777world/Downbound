"use strict";
const {readRemoteTorrent}=require("../engine/remote-torrent"),{inspectTorrent}=require("../engine/TorrentMetadata"),{MAX_BYTES}=require("./torrent-admission-wire");
function sourceKind(value){
 if(typeof value!=="string"||Buffer.byteLength(value,"utf8")>4000||/[\x00-\x20\x7f]/.test(value))return null;
 try{
  const u=new URL(value);
  if(u.username||u.password||u.hash)return null;
  if(["http:","https:"].includes(u.protocol)&&/\.torrent$/i.test(u.pathname))return "remote";
  if(u.protocol==="magnet:"&&value.startsWith("magnet:?")&&u.searchParams.getAll("xt").length===1&&/^urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(u.searchParams.get("xt")))return "magnet";
 }catch{}
 return null;
}
function safeTrackers(values){
 if(!Array.isArray(values)||values.length>64)throw Error("Too many torrent trackers.");
 return [...new Set(values.map(value=>{
  if(typeof value!=="string"||value.length>2048||/[\x00-\x20\x7f]/.test(value))throw Error("Invalid torrent tracker.");
  const u=new URL(value);
  if(!["udp:","http:","https:","ws:","wss:"].includes(u.protocol)||!u.hostname||u.username||u.password||u.hash)throw Error("Invalid torrent tracker.");
  return value;
 }))];
}
function createTorrentSourceResolver({getTrackers=()=>[],remote=readRemoteTorrent,magnet=inspectTorrent,allowPrivateRemote=false}={}){
 return async (source,{signal}={})=>{
  const kind=sourceKind(source);if(!kind)throw Error("Unsupported torrent source.");
  signal?.throwIfAborted();
  if(kind==="remote"){
   const bytes=await remote(source,{signal,publicOnly:!allowPrivateRemote});
   if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_BYTES)throw Error("Invalid remote torrent metadata.");
   return bytes;
  }
  const parsedModule=await import("parse-torrent"),parse=parsedModule.default;
  const u=new URL(source);
  // Do not let alternate magnet URL hints trigger unrelated HTTP fetches or direct peer connections.
  for(const key of u.searchParams.keys())if(!["xt","tr","dn","xl"].includes(key))throw Error("Unsupported magnet parameter.");
  const expected=(await parse("magnet:?xt="+u.searchParams.get("xt"))).infoHash.toLowerCase();
  const explicit=safeTrackers(u.searchParams.getAll("tr")),trackers=explicit.length?explicit:safeTrackers(await getTrackers());
  const safe="magnet:?xt=urn:btih:"+expected+explicit.map(t=>"&tr="+encodeURIComponent(t)).join("");

  const info=await magnet(safe,{signal,trackers,timeoutMs:90000});
  signal?.throwIfAborted();
  const raw=Buffer.from(info.torrentFileBase64||"","base64");
  if(!raw.length||raw.length>MAX_BYTES||raw.toString("base64")!==info.torrentFileBase64)throw Error("Invalid magnet metadata.");
  const p=await parse(raw);
  if(p.infoHash!==expected)throw Error("Magnet metadata hash mismatch.");
  // Encode only the checked info dictionary plus discovery data; keep explicit tracker ordering.
  // Do not accept web-seed URLs returned by an untrusted metadata peer.
  p.announce=trackers;p.urlList=[];
  const bytes=Buffer.from(parsedModule.toTorrentFile(p));
  if(bytes.length>MAX_BYTES||(await parse(bytes)).infoHash!==expected)throw Error("Invalid magnet metadata.");
  return bytes;
 };
}
module.exports={sourceKind,safeTrackers,createTorrentSourceResolver};