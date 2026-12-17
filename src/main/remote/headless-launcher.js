"use strict";
// Executed using Downbound.exe with ELECTRON_RUN_AS_NODE=1.
const path=require("node:path");
const resources=__dirname;
if (process.argv[2] === "--supervisor-background-owner")
 require(path.join(resources,"app.asar","src","main","supervisor","background-owner.js")).run(process.argv[3],resources).catch(()=>{process.exitCode=1;});
else if (process.argv[2] === "--supervisor-candidate-owner")
 require(path.join(resources,"app.asar","src","main","supervisor","candidate-owner.js")).run(process.argv[3],resources).catch(()=>{process.exitCode=1;if(process.connected)process.disconnect();});
else if (process.argv[2] === "--download")
 require(path.join(resources,"app.asar","src","main","cli","main.js")).launch(process.argv.slice(3));
else
 require(path.join(resources,"app.asar","src","main","remote","headless-cli.js")).run(process.argv[2],resources).catch(()=>{console.error("Headless startup failed. Check the configuration and dedicated profile lock.");process.exitCode=1});
