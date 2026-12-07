"use strict";
// Executed using Downbound.exe with ELECTRON_RUN_AS_NODE=1.
const path=require("node:path");
const resources=__dirname;
if (process.argv[2] === "--download")
 require(path.join(resources,"app.asar","src","main","cli","main.js")).launch(process.argv.slice(3));
else
 require(path.join(resources,"app.asar","src","main","remote","headless-cli.js")).run(process.argv[2],resources).catch(()=>{console.error("Headless startup failed. Check the configuration and dedicated profile lock.");process.exitCode=1});
