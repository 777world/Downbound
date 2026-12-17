"use strict";
// Only send a native quit request to the exact test helper process.
// The test owner still decides whether and when to acknowledge shutdown.
const {execFileSync}=require("node:child_process");
function requestQuit(helper) {
 if(!helper||helper.exitCode!==null||!Number.isSafeInteger(helper.pid)||helper.pid<=0)throw Error("Test tray is not running");
 const source='using System; using System.Text; using System.Runtime.InteropServices; public class QA_Tray { public delegate bool Callback(IntPtr h, IntPtr p); [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c,IntPtr p); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l); public static bool Quit(uint pid) { bool sent=false; EnumWindows((h,p)=>{uint owner; GetWindowThreadProcessId(h,out owner); if(owner!=pid)return true; var s=new StringBuilder(128); GetClassName(h,s,s.Capacity); if(s.ToString()!="DownboundCandidateTray")return true; sent=PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero);return false;},IntPtr.Zero);return sent;} }';
 execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command","Add-Type -TypeDefinition '"+source+"'; if(![QA_Tray]::Quit("+helper.pid+")){exit 1}"],{windowsHide:true,timeout:10000});
}
module.exports={requestQuit};
