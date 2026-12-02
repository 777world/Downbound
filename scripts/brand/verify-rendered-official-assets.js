const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const hashes = {
  "assets/appx/Square150x150Logo.png": "7a54e2a81db7bd9d1b33f9064ffa0f672f8fb0d85d9e9d6fac3c7ea43af9b5cd",
  "assets/appx/Square44x44Logo.png": "d60d69ccbdf0d8a3ebd41932785bf15862ad5e6d8cba661d8c545f42c91ca69e",
  "assets/appx/StoreLogo.png": "4c47b01b1799c2936c7b143023a70706ab3921d3aa289501393e8ae5374ba989",
  "assets/appx/Wide310x150Logo.png": "f733502381a20fb0195626f671c5f26d7ccebb0771643c3e5448acbae9d9e215",
  "assets/brand/app-icon-1024.png": "b649ac5b4cd1a9760b34637415d8d98a3fa5f4a445159d74efd014bc3904f8f7",
  "assets/brand/app-icon-256.png": "f18d32efe266418a9f77f6887ad86fc652506976b3eca2bf55b77bb887c4786d",
  "assets/brand/lockup-horizontal-black.png": "06cd1f850e84481de9a2845d18323148b8301830e589a14aecf1826643794c27",
  "assets/brand/lockup-horizontal-black.svg": "5cad5d20e4f275e337d9c783c9d6a8b297b2b194c23ce4e0137311f1ce3d1785",
  "assets/brand/lockup-horizontal-currentcolor.svg": "6ee7cbf6735157be4d99ea3d4ee4b1055bba350c65be3c18416908477066fb25",
  "assets/brand/lockup-horizontal-white.png": "cb5e30a9f3bb54aa0a5b5415990a075c11840d0d0066b6b2c804ed5a15fc6542",
  "assets/brand/lockup-horizontal-white.svg": "e82b1debb301ca726e0f49f940e5b0e0d209f3ebe3f8491713c3b4e2f7fb0e43",
  "assets/brand/lockup-stacked-black.png": "1d8a92a606e2af79ff55e7ea6d51097b0598af3f6ac2b5d4a7d5d14a065b8b3b",
  "assets/brand/lockup-stacked-black.svg": "2e6cc24a7e645299ef9f37bb8849682062fa8f035c57d5596237c908511f4ccc",
  "assets/brand/lockup-stacked-currentcolor.svg": "218796c9d2445230e50164ee078e8a88c2408bcbc2bd51c8c6dea460546287b9",
  "assets/brand/lockup-stacked-white.png": "ce441ad0e3e7062e764e2a93eebb42b2e36ec00cf351738a7ae129c1c9d909bc",
  "assets/brand/lockup-stacked-white.svg": "4b86ad5da6b504c08e07a2139d5cf90dfa282e949c30c00bf0355b8a2c2f426b",
  "assets/brand/source/approved-icon.png": "ee68e71a7030a8465253b94a777d66462a2f5459125f2189591b046cd933b339",
  "assets/brand/source/approved-mobile-lockup.png": "e7cb12fb707e475b80a24d84522499785b7412013165fa40a3f315adb92699a5",
  "assets/brand/source/approved-original.png": "d8d7179b18fca32d95c16447a72d5e12e172538c3503efda494c8ede9e836bd8",
  "assets/brand/source/lockup-horizontal.png": "e450d2d9dd75df5b115d2edb8bc94cc12bd282ca4efd3263581ee6046dc64363",
  "assets/brand/source/lockup-stacked.png": "f77165f82d2989a424586c1a765fc4f9394a71b525696b90057040743787140c",
  "assets/brand/source/symbol.png": "9cdc08949a936df0a206d3f404d22c0b03dcee5b0df0e3cfe7be584b65869593",
  "assets/brand/source/wordmark.png": "b36638ab33037e0221b5ce5cbbc059ba500eec5fa64c9ca801dce45eb1de4244",
  "assets/brand/symbol-black.png": "eb0f6efb570234f91e64b9f400645d3135372278f5a9eb4e7494bf8922af8b69",
  "assets/brand/symbol-black.svg": "d8bd578890aaadeabe1abdd7afac475117c0b22c3a2173fc1a466e94b557a83f",
  "assets/brand/symbol-currentcolor.svg": "ab75b04258274fe778320e368c76cb3e3bb01685b3fef89d163e3c0662c30e1d",
  "assets/brand/symbol-white.png": "10282dc2131a37bba38dc76b37f45b4f9b3c35b3a8e2d3e54ff0d2986d8904f7",
  "assets/brand/symbol-white.svg": "ebb21fad9814535297d7278323240afef0217b5780229bc94b8c96fc16d1788c",
  "assets/brand/tray-icon-16.png": "89fffcf8feeef8b9b6aa3d6fc65abeff9367460a4bd71703102b4dcbc1a91953",
  "assets/brand/tray-icon-20.png": "523c59b8c924531196922890e9a81176038fdbfeb1108856de6f9555851b90e3",
  "assets/brand/tray-icon-24.png": "86cebc2207b0be4466caa0640120a4436ecf5732912de3d15fdbe8e2d5c3657d",
  "assets/brand/tray-icon-32.png": "9f834c98494fe27fe080868f1522d08c6fd18b393448900acc527a0455a6e046",
  "assets/brand/tray-icon-48.png": "13cdf8a9b73bb1f6f288d79cbfd8709a20da00c9daa2a239faaf163c024c06cd",
  "assets/brand/tray-icon-black-16.png": "95a6f41a8b59873a4f90efdd16814b166ab9c1e1b01dceb686c7650cbdcda8f3",
  "assets/brand/tray-icon-black-20.png": "dc89a6f86f6d2a922fbecbb1415226cea9ec19aec26db07579f9f93bd05d28cc",
  "assets/brand/tray-icon-black-24.png": "703d29ac4055e82d76f97fe033cfdd279d35a567da2ddafe06669936044300fe",
  "assets/brand/tray-icon-black-32.png": "4603455e07765ea0d24a0a82cc990ada48f07f14444713c0b4bd3c3641dcdd90",
  "assets/brand/tray-icon-black-48.png": "2ace53181c6701fbfc416b33270b331899ca9c893da8b36dbc8ef1b496a841ae",
  "assets/brand/tray-icon-universal-16.png": "08f158c7febf54328227987be738982e2b7cd731623e6b158b66c0ea5a891f90",
  "assets/brand/tray-icon-universal-20.png": "d2ee8c4bd4e959ee2c0cdd139039f0111cd6567b791ebed6e7b9c54a3b1384e8",
  "assets/brand/tray-icon-universal-24.png": "81098b1b0118eecdcc1031a3d3e892469a457c7409b7ca3e90685cb0748ba21a",
  "assets/brand/tray-icon-universal-32.png": "77b981519718c4fd6f8f72c0f011ff8545cba241f3686bed5cb44ec38d51a547",
  "assets/brand/tray-icon-universal-48.png": "818915dc294a6b655bc7cf4afc16d13bc25db9ba95e314668fb7ccc352632d82",
  "assets/brand/welcome-motion.b64": "f6562c31b8189d14e67b92fecc5484053a215c3279c5db246074315c3e29db59",
  "assets/brand/wordmark-black.png": "27b02eb1a034352be545d58eb2ade3effe0cc46a1a8f65d708d45b833aa097dd",
  "assets/brand/wordmark-black.svg": "a8f8b016304881e7448909ab68ab2d06368e383d2c021c0f485c7eee4773e6b3",
  "assets/brand/wordmark-currentcolor.svg": "f0c56fea251ffd4565fc4af09f47ffdd5d3ec8942c2d1fd25b881067f195f9e2",
  "assets/brand/wordmark-white.png": "50320615047f319fadd402cdcbe8dde62f7dce2bc8b16cc19e3090182e1d8cc9",
  "assets/brand/wordmark-white.svg": "075b1ed26ecb6b3a9d94c56e15b60f4aff3d0e3ae15696110491c1ef5019ad52",
  "assets/icon.icns": "1bdd74490e471b62a8770fd7163c2ff5bb61be58585c899867b259ad12b8d6d3",
  "assets/icon.ico": "3cafbf71be3ad5d0d67fe3ff6106c73bbf741436ebf8270b6ddcd1659a257833",
  "assets/icon.png": "d36d3fdf049e5d2f3a63bb6c50839778b9297fcc3cfb3f4f132a79d1878e8a6c",
  "assets/installerHeader.bmp": "547ff2cecc00a70d347ddc0246bd19f142143a2d1fde3c4105571ed95dbbe41e",
  "assets/installerSidebar.bmp": "0959198c1e0db2dca6a84b174be0c832502649ae953025055bd0f9680a80fec2",
  "assets/logo.jpg": "38eca32ce4d30f75c36acd08c467432d859a534a095ad7ab1385370347781434",
  "assets/tray-icon.png": "77b981519718c4fd6f8f72c0f011ff8545cba241f3686bed5cb44ec38d51a547",
  "installer/Downbound.Setup/Assets/brand/downbound-logo-animation.gif": "0df9086efe9d1e2afa40a93b918133c55d19343b16d37e8228de1d0b13874481",
  "public/icon.png": "f18d32efe266418a9f77f6887ad86fc652506976b3eca2bf55b77bb887c4786d",
  "public/logo.jpg": "38eca32ce4d30f75c36acd08c467432d859a534a095ad7ab1385370347781434",
  "src/extension/icons/icon128.png": "e639e9b2c966b2991a71aaa8eedc11737b197791b637ff3ae56915187388e87d",
  "src/extension/icons/icon16.png": "08f158c7febf54328227987be738982e2b7cd731623e6b158b66c0ea5a891f90",
  "src/extension/icons/icon48.png": "818915dc294a6b655bc7cf4afc16d13bc25db9ba95e314668fb7ccc352632d82",
  "src/extension/icons/wordmark-black.png": "88387eaed5ff8f4d9e6600ccb9fe9ab7ee6bc81ee02190d43f54d9dbe0d9482d",
  "src/extension/icons/wordmark.png": "1217883bff1eded3cb9034b799fcae48953b8dbda77e38f4ae5f75abba7a25fa"
};
function verifyInstallerAnimation() {
  const gif = fs.readFileSync(path.join(root, "installer/Downbound.Setup/Assets/brand/downbound-logo-animation.gif"));
  assert.ok(gif.length > 1000, "Installer logo animation is unexpectedly small.");
  assert.equal(gif.toString("ascii", 0, 6), "GIF89a", "Installer logo must be an animated GIF.");
  assert.equal(gif.readUInt16LE(6), 553, "Installer logo GIF width changed.");
  assert.equal(gif.readUInt16LE(8), 309, "Installer logo GIF height changed.");
  assert.equal(gif.includes(Buffer.from("NETSCAPE2.0")), true, "Installer logo must retain its classic looping animation.");
}
function verifyBranding() {
  verifyInstallerAnimation();
  for (const [file, expected] of Object.entries(hashes)) {
    const bytes = fs.readFileSync(path.join(root, file));
    // Git may check this base64 text asset out with CRLF on Windows.
    const normalized = file.endsWith(".b64")
      ? Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"), "utf8")
      : bytes;
    const actual = createHash("sha256").update(normalized).digest("hex");
    assert.equal(actual,expected,"Approved Downbound artwork changed: "+file);
  }
}
if (require.main === module) { verifyBranding(); console.log("Downbound branding verified."); }
module.exports = { verifyBranding };
