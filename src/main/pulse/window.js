const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { installRendererSecurity, isTrustedRendererSender } = require("../renderer-security");
const { translate } = require("../translate");
const themes = require("../../shared/themes.json");
const active = new Set(["connecting", "downloading", "processing"]);
const number = value => Number.isFinite(value) && value >= 0 ? value : 0;

function selectTransfer(items, preferred) {
  let current = null, first = null, paused = null, count = 0;
  for (const item of items) {
    if (active.has(item.status)) {
      count++;
      first ||= item;
      if (item.id === preferred) current = item;
    } else if (item.status === "paused") {
      if (item.id === preferred) paused = item;
      else paused ||= item;
    }
  }
  return { count, item: displayTransfer(current || first || paused) };
}
function displayTransfer(item) {
  return item ? {
    id: item.id, filename: String(item.filename || "").slice(0, 512),
    status: item.status, speed: number(item.speed),
    downloadedSize: number(item.downloadedSize), totalSize: number(item.totalSize),
  } : null;
}

// Cache only IDs/counts, not private transfer metadata or stale progress.
function createPulseSelection(manager) {
  let selection = null;
  let attached = false;
  const refresh = () => { const state = selectTransfer(manager.items.values(), selection?.id); selection = {id:state.item?.id ?? null,count:state.count}; };
  return {
    attach() { if(attached)return; attached=true; refresh(); manager.on("activity",refresh); },
    detach() { if(!attached)return; manager.off("activity",refresh); attached=false; selection=null; },
    read() {
      if(!attached) return selectTransfer(manager.items.values());
      if(!selection)refresh();
      let item=selection.id===null?null:manager.items.get(selection.id);
      if(selection.id!==null&&(!item||(!active.has(item.status)&&item.status!=="paused"))) { refresh(); item=selection.id===null?null:manager.items.get(selection.id); }
      return {count:selection.count,item:displayTransfer(item)};
    },
  };
}
function createPulseWindow({ BrowserWindow, ipcMain, screen, nativeTheme, app, manager, settings, mainWindow, showMainWindow, logger }) {
  let window = null, busy = false, closing = false;
  const selection = createPulseSelection(manager);
  const document = path.join(__dirname, "pulse.html");
  const expected = pathToFileURL(document).href;
  const verify = event => {
    if (!isTrustedRendererSender(event, window)) throw new Error("Untrusted Pulse sender.");
  };
  const close = () => { if (window && !window.isDestroyed()) window.close(); };
  ipcMain.handle("pulse:snapshot", event => {
    verify(event);
    const language = settings.get("language");
    const t = (key, values) => translate(language, key, values);
    const state = selection.read();
    const themeId = settings.get("theme");
    const theme = themes.find(theme => theme.id === (themeId === "system" ? (nativeTheme.shouldUseDarkColors ? "nord" : "porcelain") : themeId)) || themes[0];
    return { ...state, busy, language, direction: language === "ar" ? "rtl" : "ltr", mode: theme.mode,
      colors: Object.fromEntries(["--panel","--raised","--line","--text","--secondary","--accent","--accent-text"].map(key=>[key,theme.colors[key]])),
      labels: { title:t("experience.pulse"), idle:t("experience.idle"), open:t("nav.all"), close:t("common.closeDialog"),
        transfer:state.item ? t("status."+state.item.status) : "",
        action:state.item ? t(active.has(state.item.status)?"downloads.pauseLabel":"downloads.resumeLabel",{name:state.item.filename}) : "",
        failed:t("experience.pulseError") }
    };
  });
  ipcMain.handle("pulse:control", async (event, action, id) => {
    verify(event);
    if (action === "close") { close(); return true; }
    if (action === "open") { showMainWindow(); return true; }
    if (!["pause","resume"].includes(action) || typeof id !== "string" || id.length > 160 || busy) return false;
    // Recheck authoritative state on actions, not cached metadata.
    const current = selection.read().item;
    if (!current || id !== current.id) return false;
    if (action === "pause" && !active.has(current.status) || action === "resume" && current.status !== "paused") return false;
    busy = true;
    try { return await manager[action](id); }
    catch (error) { logger.warn("Pulse transfer action failed"); throw new Error("Pulse transfer action failed."); }
    finally { busy = false; }
  });
  async function toggle() {
    if (closing) return false;
    if (window && !window.isDestroyed()) { close(); return false; }
    const main = mainWindow();
    const display = main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay();
    const work = display.workArea;
    const width = Math.min(348, work.width), height = Math.min(198, work.height);
    const created = new BrowserWindow({
      title:"Downbound Pulse", width, height, x:work.x+work.width-width-16, y:work.y+work.height-height-16,
      frame:false, show:false, resizable:false, minimizable:false, maximizable:false,
      alwaysOnTop:true, skipTaskbar:true, backgroundColor:"#101010",
      webPreferences:{preload:path.join(__dirname,"preload.js"),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,partition:"downbound-pulse"}
    });
    window = created;
    selection.attach();
    created.once("closed",()=>{if(window===created){window=null;selection.detach();}});
    installRendererSecurity(created.webContents, expected);
    created.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
    created.webContents.session.setPermissionCheckHandler(()=>false);
    try { await created.loadFile(document); if(!created.isDestroyed())created.showInactive(); return !created.isDestroyed(); }
    catch(error) { if(!created.isDestroyed())created.destroy(); throw error; }
  }
  app.once("before-quit",()=>{closing=true;close();});
  return { toggle, close };
}
module.exports = { createPulseWindow, selectTransfer, createPulseSelection };

