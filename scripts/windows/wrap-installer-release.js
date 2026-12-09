"use strict";

console.error("The legacy shell-prefix NSIS wrapper is disabled because it duplicates package payloads. Run scripts/windows/build-split-installer.js instead.");
process.exitCode = 1;
