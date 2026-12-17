"use strict";
// On-demand only. Each cell represents a contiguous range of actual pieces,
// including unselected files. No fake sequential fill and no persisted map.
function verifiedPieceMap(torrent) {
 const total=torrent?.pieces?.length;
 if (!Number.isSafeInteger(total)||total<1||total>250000||!torrent.bitfield||typeof torrent.bitfield.get!=="function"||torrent.destroyed)return null;
 const count=Math.min(total,128),cells=[];let verified=0;
 for(let i=0;i<count;i++){
  const start=Math.floor(i*total/count),end=Math.floor((i+1)*total/count);let done=0;
  for(let j=start;j<end;j++)if(torrent.bitfield.get(j))done++;
  verified+=done;cells.push({total:end-start,verified:done});
 }
 return {total,verified,cells};
}
module.exports={verifiedPieceMap};
