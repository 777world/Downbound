const {test}=require("node:test");
const assert=require("node:assert/strict");
const {resolveOpenSSL}=require("./helpers");
test("TLS resolver falls back to the second Git layout and verifies executable",()=>{
  const calls=[];
  const result=resolveOpenSSL({platform:"win32",env:{ProgramFiles:"D:\\Tools"},execute:(file,args)=>{
    calls.push(file);
    assert.deepEqual(args,["version"]);
    if(!file.endsWith("\\usr\\bin\\openssl.exe"))throw Error("Not installed");
  }});
  assert.equal(result,"D:\\Tools\\Git\\usr\\bin\\openssl.exe");
  assert.equal(calls.length,2);
});
test("TLS resolver also supports a PATH installation and fails closed if missing",()=>{
  assert.equal(resolveOpenSSL({platform:"win32",env:{},execute:file=>{if(file!=="openssl")throw Error("Missing");}}),"openssl");
  assert.throws(()=>resolveOpenSSL({platform:"linux",env:{},execute:()=>{throw Error("Missing");}}),/working OpenSSL/);
});
