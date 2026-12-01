// Local, read-only search over known settings. Never index values, paths, or secrets.
export function normalizeSearch(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").trim().replace(/\s+/g," ");
}
export function findSettings(entries, query, t, limit=8) {
  if (typeof query !== "string" || query.length>120) return [];
  const q=normalizeSearch(query);
  if(!q)return [];
  const words=q.split(" ");
  return entries.flatMap(entry=>{
    const title=entry.label || t(entry.key);
    const category=t("settings.tab."+entry.section);
    const heading=normalizeSearch(title), group=normalizeSearch(category);
    const detail=normalizeSearch(entry.description?t(entry.description):"");
    const corpus=heading+" "+group+" "+detail;
    if(!words.every(word=>corpus.includes(word)))return [];
    const score=heading===q?100:heading.startsWith(q)?80:heading.includes(q)?60:group===q?40:words.every(word=>heading.includes(word))?30:10;
    return [{...entry,title,category,score}];
  }).sort((a,b)=>b.score-a.score).slice(0,limit);
}
