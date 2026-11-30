import catalog from "../../shared/themes.json";
import { themeTokens } from "./themeTokens";

export const themes = catalog;
let transitionTimer;

export function themeById(id) {
  return themes.find((theme) => theme.id === id) || themes[0];
}

export function resolveTheme(id, light = false) {
  return id === "system"
    ? themeById(light ? "porcelain" : "nord")
    : themeById(id);
}

export function applyTheme(id) {
  const root = document.documentElement;
  const systemLight =
    id === "system" &&
    window.matchMedia("(prefers-color-scheme: light)").matches;
  const theme = resolveTheme(id, systemLight);
  // Switch foregrounds and surfaces in a single paint. Interpolating between
  // light and dark palettes briefly makes otherwise accessible text unreadable.
  if (root.dataset.themeResolved !== theme.id) {
    root.classList.add("theme-transition");
    clearTimeout(transitionTimer);
    transitionTimer = setTimeout(
      () => root.classList.remove("theme-transition"),
      200,
    );
  }
  for (const [token, value] of Object.entries(themeTokens(theme)))
    root.style.setProperty(token, value);
  root.dataset.theme = id;
  root.dataset.themeResolved = theme.id;
  root.dataset.colorMode = theme.mode;
  root.style.colorScheme = theme.mode;
  return theme;
}
