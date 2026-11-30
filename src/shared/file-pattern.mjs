import { BATCH_LIMIT, classifyLink } from "./link-intake.mjs";

const MARKER = "DOWNBOUNDNUMBERPLACEHOLDER";
export function expandFilePattern(pattern, first, last, padding = 0) {
  if (typeof pattern !== "string" || pattern.length > 4096 ||
      pattern.includes(MARKER) || (pattern.match(/\{n\}/g) || []).length !== 1 ||
      /[{}\r\n]/.test(pattern.replace("{n}", "")))
    throw new Error("pattern");
  if (![first,last,padding].every(Number.isSafeInteger) ||
      first < 0 || last < first || last > 999999999 || padding < 0 || padding > 9 ||
      last - first + 1 > BATCH_LIMIT)
    throw new Error("range");
  let base;
  try { base = new URL(pattern.replace("{n}", MARKER)); }
  catch { throw new Error("pattern"); }
  if (!["http:","https:"].includes(base.protocol) || !base.hostname ||
      base.username || base.password || base.search || base.hash ||
      !base.pathname.includes(MARKER) || base.hostname.toUpperCase().includes(MARKER))
    throw new Error("pattern");
  const urls=[];
  for (let n=first; n<=last; n++) {
    const candidate = base.href.replace(MARKER,String(n).padStart(padding,"0"));
    const parsed = new URL(candidate);
    const link = classifyLink(candidate);
    if (parsed.origin !== base.origin || !link || link.kind !== "file" || link.requiresAuth)
      throw new Error("pattern");
    urls.push(link.url);
  }
  if (new Set(urls).size !== urls.length) throw new Error("pattern");
  return urls;
}
