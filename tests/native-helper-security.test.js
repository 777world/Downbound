"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{spawn}=require("node:child_process"),{randomBytes}=require("node:crypto"),path=require("node:path");
const {temporary,waitFor}=require("./helpers");
const exe=process.env.QA_NATIVE_HELPER_EXE,dotnet=process.env.QA_PIPE_DOTNET||process.env.QA_TRAY_DOTNET,dll=process.env.QA_PIPE_DLL;
function frame(value){const data=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));const header=Buffer.alloc(4);header.writeUInt32LE(data.length);return Buffer.concat([header,data]);}
function parse(stream,cb){let buf=Buffer.alloc(0);stream.on("data",chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=4){const n=buf.readUInt32LE(0);assert.ok(n>=1&&n<=8192);if(buf.length<4+n)break;const m=JSON.parse(buf.subarray(4,4+n).toString("utf8"));buf=buf.subarray(4+n);cb(m);}});}
function done(proc){const promise=new Promise((resolve,reject)=>{proc.once("error",reject);proc.once("close",resolve)});promise.catch(()=>{});return promise;}
test("consolidated native helper rejects malformed or unauthenticated peers and continues serving",{skip:process.platform!=="win32"||!exe||!dotnet||!dll,timeout:45000},async t=>{
 const root=await temporary(t,"downbound-native-security-"),name="downbound-test-"+randomBytes(16).toString("hex"),key=randomBytes(32);
 let helperStderr="";
 const helper=spawn(exe,["tray",name,require("electron"),path.resolve("assets/icon.ico"),root],{stdio:["pipe","pipe","pipe"],windowsHide:true,env:{...process.env,DOWNBOUND_SUPERVISOR_TRACE:"1"}});
 const closed=done(helper);helper.stdin.on("error",()=>{});helper.stderr.on("data",chunk=>{helperStderr=(helperStderr+chunk.toString()).slice(-4000);});
 let ready,forwarded=0,quit=false;
 parse(helper.stdout,m=>{
  if(m.ready){ready=m;return;}
  if(m.event==="quit-request"){quit=true;return;}
  forwarded++;
  const result=m.op==="health"?{v:1,id:m.id,ok:true,result:{ready:true}}:{v:1,id:m.id,ok:false,code:"INVALID_REQUEST"};
  helper.stdin.write(frame(Buffer.concat([Buffer.from("R"),Buffer.from(JSON.stringify(result))])));
 });
 helper.stdin.write(frame(key));
 async function client({secret=key,pid=ready.pid,mode="request",request={v:1,id:1,op:"health",args:{}}}={}){
  const c=spawn(dotnet,[dll,"client",name,String(pid),mode],{stdio:["pipe","pipe","pipe"],windowsHide:true});
  const stopped=done(c);let response,stderr="";
  parse(c.stdout,m=>response=m);c.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-2000);});c.stdin.on("error",()=>{});
  c.stdin.end(Buffer.concat([frame(secret),frame(request)]));
  const timer=setTimeout(()=>c.kill(),8000);
  try{return{code:await stopped,response,stderr};}finally{clearTimeout(timer);}
 }
 try{
  await waitFor(()=>ready||helper.exitCode!==null,5000,"native helper ready");assert.ok(ready, "Native helper exited before readiness: "+helper.exitCode);assert.equal(ready.pid,helper.pid);
  assert.equal((await client({secret:randomBytes(32)})).code,3);
  assert.equal((await client({pid:ready.pid+1})).code,3);
  assert.equal((await client({mode:"oversize"})).code,3);
  assert.equal(forwarded,0);
  const good=await client();assert.equal(good.code,0,`authenticated client failed: ${good.stderr||"(no client stderr)"}; native helper: ${helperStderr||"(no helper stderr)"}`);assert.deepEqual(good.response.result,{ready:true});
  const mutation=await client({request:{v:1,id:1,op:"download.cancel",args:{}}});assert.equal(mutation.code,0);assert.equal(mutation.response.code,"INVALID_REQUEST");
  assert.equal(forwarded,2);
  // WM_CLOSE is a quit request, not permission to terminate the owner.
  // Target only this test helper PID and its exact native window class.
  const source='using System; using System.Text; using System.Runtime.InteropServices; public class QA_Tray { public delegate bool Callback(IntPtr h, IntPtr p); [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c,IntPtr p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l); public static bool Quit(uint pid) { bool sent=false; EnumWindows((h,p)=>{uint owner; GetWindowThreadProcessId(h,out owner); if(owner!=pid)return true; var s=new StringBuilder(128); GetClassName(h,s,s.Capacity); if(s.ToString()!="DownboundCandidateTray")return true; sent=PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero);return false;},IntPtr.Zero);return sent;} }';
  require("node:child_process").execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command","Add-Type -TypeDefinition '"+source+"'; if(![QA_Tray]::Quit("+helper.pid+")){exit 1}"],{windowsHide:true,timeout:10000});
  await waitFor(()=>quit,5000,"native quit request");assert.equal(helper.exitCode,null);
  // Q is the owner's subsequent approval to stop.
  helper.stdin.write(frame(Buffer.from("Q")));assert.equal(await closed,0);assert.equal(quit,true);
  t.diagnostic(JSON.stringify({wrongKeyRejected:true,wrongPidRejected:true,oversizeRejected:true,validAfterRejection:true,mutationRejected:true,forwarded}));
 }finally{key.fill(0);if(helper.exitCode===null)helper.kill();await closed.catch(()=>{});}
});
