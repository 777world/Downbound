const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

function profileDatabase(directory) {
  const preferred = path.join(directory, "downbound.db");
  if (fs.existsSync(preferred)) return preferred;
  if (!fs.existsSync(directory)) return preferred;
  const candidates = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".db"))
    .map((entry) => path.join(directory, entry.name))
    .filter((file) => {
      let database;
      try {
        database = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
        const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('downloads', 'settings')").all();
        return tables.length === 2;
      } catch { return false; }
      finally { database?.close(); }
    });
  if (candidates.length > 1) throw new Error("Multiple profile databases require manual review.");
  return candidates[0] || preferred;
}

// Preserve an existing authenticated profile in place. Its directory and
// database names come from disk, so rebranding never renames live WAL files,
// breaks checkpoint paths, or replaces browser pairing credentials.
function resolveProfilePath(appData, preferred) {
  if (fs.existsSync(profileDatabase(preferred))) return preferred;
  const candidates = fs.readdirSync(appData, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => path.join(appData, entry.name))
    .filter((directory) => {
      try {
        const identity = JSON.parse(fs.readFileSync(path.join(directory, "browser-bridge.json"), "utf8"));
        return identity.version === 2 &&
          /^[a-f0-9]{64}$/.test(identity.nativeToken || "") &&
          /^[a-f0-9]{64}$/.test(identity.recoveryToken || "") &&
          identity.clientTokens && typeof identity.clientTokens === "object" &&
          fs.existsSync(profileDatabase(directory));
      } catch { return false; }
    });
  if (candidates.length > 1) throw new Error("Multiple browser profiles require manual review before upgrading.");
  return candidates[0] || preferred;
}

module.exports = { profileDatabase, resolveProfilePath };
