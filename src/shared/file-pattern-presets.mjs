import { expandFilePattern } from "./file-pattern.mjs";

export const MAX_PATTERN_PRESETS = 20;
export function validatePatternPresets(value) {
  if (!Array.isArray(value) || value.length > MAX_PATTERN_PRESETS) throw new Error("Invalid saved patterns.");
  const ids = new Set(), names = new Set();
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        Object.keys(row).length !== 6 ||
        !["id","name","pattern","first","last","padding"].every(key=>Object.hasOwn(row,key)) ||
        typeof row.id !== "string" || !/^[a-f0-9-]{36}$/i.test(row.id) ||
        typeof row.name !== "string" || row.name !== row.name.trim() ||
        !row.name || row.name.length > 80 || /[\x00-\x1f\x7f]/.test(row.name) ||
        typeof row.pattern !== "string" || row.pattern !== row.pattern.trim())
      throw new Error("Invalid saved pattern.");
    const name = row.name.normalize("NFKC").toLowerCase();
    if (ids.has(row.id) || names.has(name)) throw new Error("Duplicate saved pattern.");
    ids.add(row.id); names.add(name);
    expandFilePattern(row.pattern,row.first,row.last,row.padding);
  }
  return value;
}
