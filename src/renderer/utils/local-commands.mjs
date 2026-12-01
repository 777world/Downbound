// Exact, bounded phrase matching. No fuzzy execution, arbitrary parameters,
// network calls, shell commands, or interpretation of unsupported instructions.
export const commands = Object.freeze([
  ["all","nav.all",["show downloads","show all downloads","open downloads"]],
  ["active","nav.active",["show active downloads","show running downloads","open active downloads"]],
  ["completed","nav.completed",["show completed downloads","show finished downloads"]],
  ["paused","nav.paused",["show paused downloads","open paused downloads"]],
  ["failed","nav.failed",["show failed downloads","open failed downloads"]],
  ["torrent","nav.torrents",["show torrents","open torrents"]],
  ["media","nav.media",["open media studio","show media studio"]],
  ["browser","nav.browser",["open browser integration","show browser integration"]],
  ["themes","nav.themes",["open themes","show themes"]],
  ["settings","nav.settings",["open settings","show settings"]],
  ["new","shell.newDownload",["new download","add download","add a download"]],
].map(([id,key,phrases])=>Object.freeze({id,key,phrases:Object.freeze(phrases)})));

function normalized(value) {
  if(typeof value!=="string" || value.length>160 || /[\p{Cc}\p{Bidi_Control}]/u.test(value))return null;
  return value.trim().replace(/ +/g," ").toLowerCase();
}
export function resolveCommand(value, translate) {
  const query=normalized(value);
  if(!query)return null;
  const matches=commands.filter(c=>[...c.phrases,translate(c.key)].some(p=>normalized(p)===query));
  return matches.length===1 ? matches[0] : null;
}
