"use strict";
const {randomUUID}=require("node:crypto");
const MAX_ROWS=25000,MAX_PAGE=24,MAX_REPLY_BYTES=7900,LEASE_MS=120000;
function createLibrary({readRows,ErrorType,now=Date.now,ttl=LEASE_MS}){
 let lease=null,timer=null;
 function clear(){clearTimeout(timer);timer=null;lease=null;}
 function get(token){if(!lease||lease.expires<=now()){clear();throw new ErrorType("NOT_FOUND");}if(lease.token!==token)throw new ErrorType("NOT_FOUND");return lease;}
 return request=>{
  const {op,args}=request;
  if(op==="library.open"){
   if(lease&&lease.expires>now())throw new ErrorType("BUSY");
   clear();
   const rows=readRows();if(rows.length>MAX_ROWS)throw new ErrorType("UNAVAILABLE");
   const token=randomUUID();lease={token,rows,expires:now()+ttl};
   timer=setTimeout(clear,ttl);timer.unref?.();
   return {token,total:rows.length};
  }
  const current=get(args.token);
  if(op==="library.close"){clear();return {closed:true};}
  if(args.offset>current.rows.length)throw new ErrorType("INVALID_REQUEST");
  const rows=[];let next=args.offset;
  while(next<current.rows.length&&rows.length<MAX_PAGE){
   const candidate=[...rows,current.rows[next]];
   const result={token:current.token,total:current.rows.length,offset:args.offset,next:next+1,rows:candidate};
   if(Buffer.byteLength(JSON.stringify({v:1,id:request.id,ok:true,result}),"utf8")>MAX_REPLY_BYTES)break;
   rows.push(current.rows[next++]);
  }
  if(next===args.offset&&next<current.rows.length)throw new ErrorType("UNAVAILABLE");
  return {token:current.token,total:current.rows.length,offset:args.offset,next,rows};
 };
}
async function readLibrary(request){
 const opened=await request("library.open",{});
 const {token,total}=opened,rows=[],seen=new Set();let failed=false;
 try{
  for(let offset=0;offset<total;){
   const page=await request("library.page",{token,offset});
   if(page.token!==token||page.total!==total||page.offset!==offset||page.next<=offset||page.next!==offset+page.rows.length||page.next>total)throw Error("Inconsistent library page");
   for(const row of page.rows){if(seen.has(row.id))throw Error("Duplicate library row");seen.add(row.id);rows.push(row);}
   offset=page.next;
  }
  return rows;
 }catch(error){failed=true;throw error;}finally{try{await request("library.close",{token});}catch(error){if(!failed)throw error;}}
}
module.exports={createLibrary,readLibrary,MAX_ROWS,MAX_PAGE};
