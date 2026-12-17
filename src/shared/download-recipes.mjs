export const MAX_RECIPES = 12;
const safe = (s, max) => typeof s === "string" && s.length <= max && !/[\p{Cc}\p{Bidi_Control}]/u.test(s);
export function validateDownloadRecipes(value, isAbsolute) {
  if (!Array.isArray(value) || value.length > MAX_RECIPES) throw Error("Invalid download recipes.");
  const names = new Set();
  for (const recipe of value) {
    if (!recipe || typeof recipe !== "object" || Array.isArray(recipe) ||
      Object.keys(recipe).sort().join(",") !== "folder,name,queueId,startPaused" ||
      !safe(recipe.name,60) || !recipe.name.trim() || recipe.name !== recipe.name.trim() ||
      !safe(recipe.queueId,128) || !recipe.queueId ||
      !safe(recipe.folder,1024) || (recipe.folder && !isAbsolute(recipe.folder)) ||
      typeof recipe.startPaused !== "boolean") throw Error("Invalid download recipe.");
    const name=recipe.name.normalize("NFKC").toLowerCase();
    if(names.has(name))throw Error("Recipe names must be unique.");
    names.add(name);
  }
  return value;
}
