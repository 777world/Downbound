// Restore the approved, offline Downbound welcome animation.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "..");
const raw = fs.readFileSync(path.join(root,"assets/brand/welcome-motion.b64"),"utf8").trim();
if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error("Invalid Downbound motion source");
const clip = Buffer.from(raw,"base64");
if (clip.toString("ascii",4,8) !== "ftyp" || createHash("sha256").update(clip).digest("hex") !== "e32fa803322519549534af967f631e7505cf6c1dfe5dfa57108dd3ebcbf13e9b") throw new Error("Downbound motion checksum mismatch");
const output = path.join(root,"public/welcome-motion.mp4");
fs.mkdirSync(path.dirname(output),{recursive:true});
fs.writeFileSync(output,clip);
console.log("Prepared verified Downbound welcome motion.");
