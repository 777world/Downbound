export function startupTab({ installMediaToolsOnLaunch, firstRunCompleted, connected }) {
  if (installMediaToolsOnLaunch)
    return !firstRunCompleted && !connected ? "browser" : "all";
  if (!firstRunCompleted && !connected) return "browser";
  return null;
}
