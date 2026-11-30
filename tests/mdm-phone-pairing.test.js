"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),https=require("node:https"),{randomBytes}=require("node:crypto"),{execFileSync}=require("node:child_process");
const lan=require("../src/main/remote/lan-policy");
const makeCert=async(ip)=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),"db-phone-cert-"));const keyFile=path.join(dir,"key.pem"),certFile=path.join(dir,"cert.pem");execFileSync("C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=Downbound Test","-addext","subjectAltName=IP:"+ip,"-keyout",keyFile,"-out",certFile],{stdio:"ignore",windowsHide:true});return{dir,key:await fs.readFile(keyFile),cert:await fs.readFile(certFile)}};
test("LAN pairing verifies local interface, subnet, TLS SAN and rejects public or mismatched peers",async t=>{
 const cert=await makeCert("192.168.10.2");t.after(()=>fs.rm(cert.dir,{recursive:true,force:true}));
 const interfaces={WiFi:[{address:"192.168.10.2",netmask:"255.255.255.0",internal:false}]};
 const options={address:"192.168.10.2",peer:"192.168.10.3",cert:cert.cert,interfaces};
 assert.deepEqual(lan.verifyLan(options),{address:options.address,peer:options.peer});
 for(const input of [{peer:"8.8.8.8"},{peer:"192.168.11.2"},{address:"0.0.0.0"},{address:"192.168.10.3",peer:"192.168.10.2",interfaces:{x:[{address:"192.168.10.3",netmask:"255.255.255.0",internal:false}]}}])assert.throws(()=>lan.verifyLan({...options,...input}));
});
test("real TLS browser-control endpoints use scoped public HTTPS submission and reject foreign origins; loopback transport fixture",async t=>{
 const cert=await makeCert("127.0.0.1");t.after(()=>fs.rm(cert.dir,{recursive:true,force:true}));
 // Test only: replace the bind authorization with a loopback fixture.
 // No LAN-facing listener or firewall rule is created.
 const original=lan.verifyLan;lan.verifyLan=()=>({address:"127.0.0.1",peer:"127.0.0.1"});
 const {RemoteControlServer}=require("../src/main/remote/RemoteControlServer");lan.verifyLan=original;
 const token=randomBytes(32).toString("base64url"),calls=[];
 const manager={getAll:()=>[{id:"12345678-1234-1234-1234-123456789abc",filename:"safe.zip",status:"paused"},{id:"private",privateSession:true,filename:"SECRET"}],addDownload:async input=>{calls.push(input);return"fixture"},resume:async id=>calls.push(id)};
 const server=new RemoteControlServer({manager,key:cert.key,cert:cert.cert,token,lan:{address:"fixture",peer:"fixture"}});const {port}=await server.start();t.after(()=>server.close());
 const base="https://127.0.0.1:"+port;
 const call=(route,method="GET",body,auth=token,headers={})=>new Promise((resolve,reject)=>{const raw=body&&JSON.stringify(body);const req=https.request(base+route,{method,ca:cert.cert,headers:{...(auth?{Authorization:"Bearer "+auth}:{}),...(raw?{"Content-Type":"application/json","Content-Length":Buffer.byteLength(raw)}:{}),...headers}},res=>{let b="";res.on("data",c=>b+=c);res.on("end",()=>resolve({status:res.statusCode,body:b,headers:res.headers}))});req.on("error",reject);req.end(raw)});
 const page=await call("/","GET",null,"");assert.equal(page.status,200);assert.match(page.body,/Remote downloads/);assert.match(page.headers["content-security-policy"],/frame-ancestors 'none'/);
 assert.equal((await call("/remote.js","GET",null,"")).status,200);
 assert.equal((await call("/v1/downloads","GET",null,"")).status,401);
 assert.equal((await call("/v1/downloads","GET",null,token,{Origin:"https://evil.invalid"})).status,403);
 const list=await call("/v1/downloads","GET",null,token,{Origin:base});assert.equal(list.status,200);assert.equal(list.body.includes("SECRET"),false);
 for(const url of ["http://example.com/file","https://127.0.0.1/file","https://localhost/file","https://example.com:444/file"])assert.equal((await call("/v1/downloads","POST",{url})).status,400);
 assert.equal((await call("/v1/downloads","POST",{url:"https://example.com/file"},token,{Origin:base})).status,201);assert.deepEqual(calls[0],{url:"https://example.com/file",startImmediately:true,networkPolicy:"phone-public"});
 assert.equal((await call("/v1/downloads/12345678-1234-1234-1234-123456789abc/resume","POST")).status,200);
 server.expires=Date.now()-1;assert.equal((await call("/v1/downloads")).status,403);
});
