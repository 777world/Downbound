/* Downbound Browser Assistant popup navigation and controls. */
(() => {
  "use strict";
  const api = globalThis.browser || globalThis.chrome;
  const prefs = globalThis.DownboundDownloadPreferences;
  const byId = (id) => document.getElementById(id);
  const views = ["activity", "capture", "media", "images", "settings"];

  function openView(name) {
    if (!views.includes(name)) return;
    for (const view of views) {
      const pane = byId("view-" + view);
      const tab = document.querySelector('[data-view="' + view + '"]');
      if (!pane || !tab) continue;
      pane.hidden = view !== name;
      tab.classList.toggle("is-active", view === name);
      tab.setAttribute("aria-selected", String(view === name));
      tab.tabIndex = view === name ? 0 : -1;
    }
    document.dispatchEvent(new CustomEvent("downbound:view",{detail:name}));
  }

  for (const tab of document.querySelectorAll("[data-view]")) {
    tab.addEventListener("click", () => openView(tab.dataset.view));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
      event.preventDefault();
      const index = views.indexOf(tab.dataset.view);
      const step = event.key === "ArrowRight" ? 1 : -1;
      const next = event.key==="Home"?0:event.key==="End"?views.length-1:(index + step + views.length) % views.length;
      openView(views[next]);
      document.querySelector('[data-view="' + views[next] + '"]').focus();
    });
  }
  for(const button of document.querySelectorAll("[data-open-view]"))button.addEventListener("click",()=>{openView(button.dataset.openView);byId("tab-"+button.dataset.openView)?.focus();});
  openView("activity");
  // Display only a hostname, never a query string, path or credentials.
  void api.tabs.query({active:true,currentWindow:true}).then(([tab])=>{const label=byId("page-domain");if(!label)return;try{const url=new URL(tab?.url||"");label.textContent=["http:","https:"].includes(url.protocol)&&!tab.incognito?url.hostname:"Page unavailable";}catch{label.textContent="Page unavailable";}}).catch(()=>{byId("page-domain").textContent="Page unavailable";});

  const master = byId("extension-enabled");
  const automatic = byId("automatic-capture");
  async function applyEnabled(enabled) {
    document.body.classList.toggle("extension-off", !enabled);
    for(const button of document.querySelectorAll("[data-open-view]"))button.disabled=!enabled;
    for (const id of [
      "automatic-capture", "keep-site", "include-site-cookies", "hide-overlay",
      "send", "tab", "url", "kind", "download-social",
    ]) {
      const node = byId(id);
      if (node) node.disabled = !enabled;
    }
    if (enabled) {
      try {
        const saved = await api.storage.local.get([prefs.automaticKey]);
        automatic.checked = saved[prefs.automaticKey] !== false;
      } catch { /* Keep the last visible preference if storage is unavailable. */ }
    }
  }

  void api.storage.local.get([prefs.enabledKey]).then((saved) => {
    master.checked = saved[prefs.enabledKey] !== false;
    return applyEnabled(master.checked);
  }).catch(() => applyEnabled(true));

  master.addEventListener("change", async () => {
    const enabled = master.checked;
    master.disabled = true;
    try {
      await api.storage.local.set({ [prefs.enabledKey]: enabled });
      await applyEnabled(enabled);
    } catch (error) {
      master.checked = !enabled;
      await applyEnabled(master.checked);
      byId("message").textContent = "Could not change extension state: " + error.message;
    } finally {
      master.disabled = false;
    }
  });

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[prefs.enabledKey]) return;
    master.checked = changes[prefs.enabledKey].newValue !== false;
    void applyEnabled(master.checked);
  });
  const cookie = byId("include-site-cookies");
  if (cookie) cookie.title = "Matching download-site cookies only, enabled by default; never exported to the popup";
})();
