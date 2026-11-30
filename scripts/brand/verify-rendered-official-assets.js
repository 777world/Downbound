const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const hashes = {
  "assets/appx/Square150x150Logo.png": "3221c70385dd4d7e2a5a4b19d7abd31039f2d219b7eab36e8ae80e2ca202811d",
  "assets/appx/Square44x44Logo.png": "91a2213a8be3809df479064769f608d3541cbd5bda2a628a7833712400782de5",
  "assets/appx/StoreLogo.png": "e6fcfe61232da82abb0dbc4829f1826e325394e2066ad4d16441adae59c60717",
  "assets/appx/Wide310x150Logo.png": "467017cde3b0712809ed53b09639d083e7fdd98834b31d2d64691de342c279cd",
  "assets/brand/app-icon-1024.png": "f9ebb71997d62892d25ff4dda6945d1844fb8466cf149494bd688c93e76ab58c",
  "assets/brand/app-icon-256.png": "8a408b9a96f90d60dd2d6b54726ec97f138ec4960efad1e400898e6d6ce05632",
  "assets/brand/lockup-horizontal-black.png": "42b86f327d50ab4946884c01dd2c23d748ceca314f44bc61ba14fbb50b70c278",
  "assets/brand/lockup-horizontal-black.svg": "c0e8e15d3cd40fb05e4ebd29e5872752c7c450f645588a12e8e3f1297b13f6b6",
  "assets/brand/lockup-horizontal-currentcolor.svg": "4e79ddc334aea6f39645764f0c6050981565f6fce043f92c3df264196adc35a6",
  "assets/brand/lockup-horizontal-white.png": "d26bd236da6bd2520fcc17732fa6a8c0973182603207c6290c05acd604c03919",
  "assets/brand/lockup-horizontal-white.svg": "b5d924f535debc4a53f7e1744f5d29740089c477a4587a6f97358fc8469a9bfe",
  "assets/brand/lockup-stacked-black.png": "933b147d6de4f2b71bc813016d3e8c64667e2413c014d968e1b2a9157039295e",
  "assets/brand/lockup-stacked-black.svg": "276bd1a211581c59392095ab80b9661b500d2136e54b534c5bee801383f34f85",
  "assets/brand/lockup-stacked-currentcolor.svg": "e30ee0242b1b40b274be770328c83dd93d091473dd8e3a9adc59233abf33c8ee",
  "assets/brand/lockup-stacked-white.png": "ab9e1e2b3446f83c466f6d636e4d0a486ae3d38f736574cb49de9371136c66e0",
  "assets/brand/lockup-stacked-white.svg": "8f44b4cf095c9e9373d4237e2e1e23c7e2eacf6313696240f295a312432f0ed8",
  "assets/brand/source/approved-original.png": "e276a8d6ab0a42d6ce4df9fb3b3b1ed8926e658646a88aebdde7b0ced7587e6d",
  "assets/brand/source/lockup-horizontal.png": "67073368bdf4be2197b3ff7a0ffb844033fc7fbc65e15eb5781eece58d74773a",
  "assets/brand/source/lockup-stacked.png": "c8edf29f9a5fc9b75ed212c321e9d3d9c8fad480fa7becc47a3af53bc3255a3f",
  "assets/brand/source/symbol.png": "03e1ab3e323b2be26265a22ef00605e39d4999849bdc254c0d492f1ee4171971",
  "assets/brand/source/wordmark.png": "cb1c6680438c3c95588bf5e33a082abae2d4fd5d6bdfaaa92ce34a29bbc2d8ad",
  "assets/brand/symbol-black.png": "2ec738210a60be84961ccfd4ea7de397205727c97b11ef834ea3623219240200",
  "assets/brand/symbol-black.svg": "d87293ed8537edf69624b96ac9331923b7fd3411aadc1878d9b74f1c8db531ef",
  "assets/brand/symbol-currentcolor.svg": "f2af18f79e90b1505f3ba0ca9a600745fbd0bb615b86a957ca673074d24b6bfe",
  "assets/brand/symbol-white.png": "76f1c7d99b0508a761e11449029b3591665c02c38c75e5a9283970cacc51099d",
  "assets/brand/symbol-white.svg": "acb8c834b0e30c3e3cb1abb58bfe6001fd74ae38641d3fbc430bd3b2666850b5",
  "assets/brand/tray-icon-16.png": "2e3414f5a0fcb2befe258c58377065da10b90c501bbe39341bd098bbbea0d402",
  "assets/brand/tray-icon-20.png": "437f653dccb178eba75f127c26666d7ff8de01e149e572629cb2e16e140b115c",
  "assets/brand/tray-icon-24.png": "082630d559e3ad54d55220722a0f00e9b0e629c002ecb9801677f319a183b113",
  "assets/brand/tray-icon-32.png": "93243995b9a5229e0b1ff8bd282d17f987fa6bdcdc593651888dcc99c0765fda",
  "assets/brand/tray-icon-48.png": "4109cc3a851e6e5facf67680a94937e8360db5ba68c0179114d9adceba348e17",
  "assets/brand/tray-icon-black-16.png": "67c9a1c03fcfed5d400057d02f379cfee24297b0e39c28d18defae7a28ce0d28",
  "assets/brand/tray-icon-black-20.png": "00b1f1082099e5be1992d8656e9e3e71f324b59d79af085b629f9248b8a50611",
  "assets/brand/tray-icon-black-24.png": "7cf861eaf71523e296eaafa6190e16ebc5f6a006084bf7dc50d1c2f82e78c41c",
  "assets/brand/tray-icon-black-32.png": "5bc8d27c5b3ec33d78dc057cf9a19053119769cca93fe60c2ca4706c0dea41f6",
  "assets/brand/tray-icon-black-48.png": "7c17cbbe93bd6da9831bd54677f7431bf84686660737f12cefdb8f857750ae6b",
  "assets/brand/tray-icon-universal-16.png": "cc665b5873093ec7511bb185fafcaf9636c9f41ad00146d3c921d66048dd2e27",
  "assets/brand/tray-icon-universal-20.png": "708cdf83e60781156ce4ab25dbc0b7266262caaff69addc20c7b106c3a71b336",
  "assets/brand/tray-icon-universal-24.png": "19eb64fa6f145e2186e172f1d54fd8632c1b0840970ea62ac6dc3f1560742140",
  "assets/brand/tray-icon-universal-32.png": "5a5436e3cacb0994b1a472129e140b6027d4b5aed062b0fafea32cdcaf0a4776",
  "assets/brand/tray-icon-universal-48.png": "2ccf2545108ff0e6aeac21cdf687b302f458808ffd010124d6988996ced2badc",
  "assets/brand/welcome-motion.b64": "a122a798f581fde8bb32d809dab61d109977b5207127cf80e1f2058a15894348",
  "assets/brand/wordmark-black.png": "49789cddaded625093e2f60fada455f3214f35945c4b4455d37f5e631e162e6a",
  "assets/brand/wordmark-black.svg": "c7800cb953d4be9372dce0f5d2e0afc00698cb87a22eb61ae741de2e763b56d8",
  "assets/brand/wordmark-currentcolor.svg": "8fa723aeb73e4d9a59d774397ef83e57f994c3c8dd507cea386ad2f60c4a95ad",
  "assets/brand/wordmark-white.png": "22b7d6af528911f946e65b0c18a06564b85c422d62fa969c76aa4540ed2a29ce",
  "assets/brand/wordmark-white.svg": "e141f95a30bbfec4362aa84583b97b1f8d0b548092b48da0a37f4fe5310c882e",
  "assets/icon.icns": "793133671aa1160967514a82d7cede44f4f36c6804650695da471b9d8d68396e",
  "assets/icon.ico": "0237234588e40c026d8994ca0acb065130cd1a112825545496fe816b7d4bf6c6",
  "assets/icon.png": "159b80f23c18b2808e3d2c9a967c051cc02e64b1478ef19ae393295a5e2da0fa",
  "assets/installerHeader.bmp": "8a3ff03ee9589d641b73a904f14ee9fcd2c1097219f2bac8e39b3d0ecad5ded1",
  "assets/installerSidebar.bmp": "c3dbcfe7a0f598bd96896426e0ee4cbcf4e28e58a5f6b4cfaf2d32a8dc6b746a",
  "assets/logo.jpg": "263fec78a42f01b850c09fa800c02ad06821ad6a4e046810caa4d021410e6f88",
  "assets/tray-icon.png": "5a5436e3cacb0994b1a472129e140b6027d4b5aed062b0fafea32cdcaf0a4776",
  "installer/Downbound.Setup/Assets/brand/downbound-logo-animation.gif": "c3013270a0876ad76d081f0b9ee4d90d823dd8b39c5ee3aa96fff257dbfcf2d9",
  "public/icon.png": "8a408b9a96f90d60dd2d6b54726ec97f138ec4960efad1e400898e6d6ce05632",
  "public/logo.jpg": "263fec78a42f01b850c09fa800c02ad06821ad6a4e046810caa4d021410e6f88",
  "src/extension/icons/icon128.png": "f08baaea560de8c7b34f5ea19a8e32009a4adfacb55f5d28c16caf958e4abf88",
  "src/extension/icons/icon16.png": "cc665b5873093ec7511bb185fafcaf9636c9f41ad00146d3c921d66048dd2e27",
  "src/extension/icons/icon48.png": "2ccf2545108ff0e6aeac21cdf687b302f458808ffd010124d6988996ced2badc",
  "src/extension/icons/wordmark-black.png": "47c022b0309e2261e64b1740044ad3b8800be55b383acc32b136e88bc4a909f2",
  "src/extension/icons/wordmark.png": "0834ab88b4b04c770bbb3b9e770a0999054d83769dd4b5148e4c77a8dac30c5a"
};
function verifyBranding() {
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
