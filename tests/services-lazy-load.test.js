const test=require("node:test"),assert=require("node:assert/strict"),path=require("node:path");
const {execFileSync}=require("node:child_process");
test("desktop supervisor does not load transfer engines before an actual transfer",()=>{
 const output=execFileSync(process.execPath,["-e",'require("./src/main/services.js");console.log(JSON.stringify(Object.keys(require.cache)));'],{cwd:path.resolve(__dirname,".."),encoding:"utf8"});
 const loaded=JSON.parse(output).map(file=>path.basename(file));
 for(const name of ["ChunkDownloader.js","FtpDownloader.js","SftpDownloader.js","MegaDownloader.js","BrowserPayloadDownloader.js","MediaEngine.js"])assert.ok(!loaded.includes(name),name+" was eagerly loaded");
 assert.ok(!JSON.parse(output).some(file=>file.includes('tuf-js')), 'Unused provider update runtime was loaded');
 assert.ok(loaded.includes("mega-links.js"));
});
