// URL classification is kept separate from the transfer engine so the desktop
// supervisor can route ordinary links without loading the MEGA engine.
function isMegaShare(url) {
  let source;
  try {
    source = new URL(url);
  } catch {
    return false;
  }
  return (
    source.protocol === "https:" &&
    ["mega.nz", "mega.co.nz"].includes(source.hostname) &&
    (/^\/(?:file|folder)\//.test(source.pathname) ||
      /^#(?:F)?!/.test(source.hash))
  );
}
module.exports = { isMegaShare };
