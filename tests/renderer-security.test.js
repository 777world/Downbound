"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {trustedDocument,installRendererSecurity}=require("../src/main/renderer-security");
test("trusted desktop document is exact, with no cross-origin, alternate file or query substitution",()=>{
 const page="file:///C:/Downbound/dist-renderer/index.html";
 assert.ok(trustedDocument(page+"#settings",page));
 for(const u of ["https://example.invalid/","file:///C:/Downbound/other.html",page+"?x=1","invalid"])assert.equal(trustedDocument(u,page),false);
 assert.equal(trustedDocument("http://127.0.0.1:5173/other","http://127.0.0.1:5173/"),false);
});
test("desktop permission policy defaults to denial and prevents renderer-created navigation",()=>{
 const page="file:///C:/Downbound/dist-renderer/index.html", handlers={},events={};
 let current=page,destroyed=false;
 const wc={getURL:()=>current,isDestroyed:()=>destroyed,session:{
 setPermissionRequestHandler:f=>handlers.request=f,setPermissionCheckHandler:f=>handlers.check=f,
 setDevicePermissionHandler:f=>handlers.device=f,setDisplayMediaRequestHandler:f=>handlers.display=f
 },on:(n,f)=>events[n]=f,setWindowOpenHandler:f=>handlers.popup=f};
 installRendererSecurity(wc,page);
 const request=(sender,permission,details={})=>{let result;handlers.request(sender,permission,v=>result=v,details);return result};
 for(const permission of ["media","geolocation","notifications","usb","hid","serial","display-capture","openExternal","unknown"])assert.equal(request(wc,permission),false);
 assert.equal(request(wc,"clipboard-read",{isMainFrame:true,requestingUrl:page}),true);
 assert.equal(request(wc,"clipboard-sanitized-write"),true);
 assert.equal(request(wc,"clipboard-read",{isMainFrame:false}),false);
 assert.equal(request(wc,"clipboard-read",{requestingUrl:"https://example.invalid"}),false);
 assert.equal(request({},"clipboard-read"),false);
 assert.equal(handlers.check(wc,"clipboard-read","https://example.invalid",{}),false);
 assert.equal(handlers.device({}),false);
 handlers.display({},result=>assert.deepEqual(result,{}));
 assert.deepEqual(handlers.popup({url:"https://example.invalid"}),{action:"deny"});
 for(const event of ["will-attach-webview","will-navigate","will-frame-navigate","will-redirect"]){let denied=false;events[event]({preventDefault:()=>denied=true});assert.ok(denied,event)}
 current="https://example.invalid/";assert.equal(request(wc,"clipboard-read"),false);
 current=page;destroyed=true;assert.equal(request(wc,"clipboard-read"),false);
});

test("privileged IPC requires the exact registered top-level renderer document and live contents",()=>{
 const {isTrustedRendererSender}=require("../src/main/renderer-security");
 const page="file:///C:/Downbound/dist-renderer/index.html";
 const frame={url:page}; let current=page,destroyed=false;
 const wc={mainFrame:frame,getURL:()=>current,isDestroyed:()=>destroyed,session:{
 setPermissionRequestHandler(){},setPermissionCheckHandler(){},setDevicePermissionHandler(){},setDisplayMediaRequestHandler(){}
 },on(){},setWindowOpenHandler(){}};
 const win={isDestroyed:()=>destroyed,webContents:wc},event={sender:wc,senderFrame:frame};
 assert.equal(isTrustedRendererSender(event,win),false);
 installRendererSecurity(wc,page);
 assert.equal(isTrustedRendererSender(event,win),true);
 frame.url=page+"#settings";assert.equal(isTrustedRendererSender(event,win),true);
 assert.equal(isTrustedRendererSender({...event,senderFrame:{url:page}},win),false);
 assert.equal(isTrustedRendererSender({...event,sender:{}},win),false);
 frame.url="file:///C:/Downbound/other.html";assert.equal(isTrustedRendererSender(event,win),false);
 frame.url=page;current="https://example.invalid/";assert.equal(isTrustedRendererSender(event,win),false);
 current=page;destroyed=true;assert.equal(isTrustedRendererSender(event,win),false);
 assert.equal(isTrustedRendererSender(null,win),false);
});

test("portable Windows 8.3 file URL encoding preserves strict document identity",()=>{
  const expected="file:///C:/Users/RUNNER%7E1/AppData/Local/Temp/Downbound/resources/app.asar/dist-renderer/index.html";
  const actual=expected.replace("%7E","~");
  assert.equal(trustedDocument(actual,expected),true);
  assert.equal(trustedDocument(expected,actual),true);
  assert.equal(trustedDocument(expected.replace("%7E","%7e"),expected),true);
  for(const different of [
    actual.replace("RUNNER~1","RUNNER~2"),
    actual.replace("RUNNER~1","RUNNER%257E1"),
    actual.replace("RUNNER~1/AppData","RUNNER~1%2FAppData"),
    actual.replace("RUNNER~1/AppData","RUNNER~1%5CAppData"),
    actual.replace("index.html","other.html"),
    actual.replace("index.html","INDEX.html"),
    actual+"?other=1",
    actual.replace("file:///","file://remote-host/"),
    actual.replace("file:///","https://example.invalid/")
  ])assert.equal(trustedDocument(different,expected),false,different);
  const frame={url:actual},wc={mainFrame:frame,getURL:()=>actual,isDestroyed:()=>false,session:{
    setPermissionRequestHandler(){},setPermissionCheckHandler(){},setDevicePermissionHandler(){},setDisplayMediaRequestHandler(){}
  },on(){},setWindowOpenHandler(){}};
  const win={isDestroyed:()=>false,webContents:wc};
  const {isTrustedRendererSender}=require("../src/main/renderer-security");
  installRendererSecurity(wc,expected);
  assert.equal(isTrustedRendererSender({sender:wc,senderFrame:frame},win),true);
  assert.equal(isTrustedRendererSender({sender:wc,senderFrame:{url:actual}},win),false);
});
