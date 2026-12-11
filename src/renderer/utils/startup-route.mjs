export function startupTab({ installMediaToolsOnLaunch, firstRunCompleted, connected }) {
  if (installMediaToolsOnLaunch)
    return !firstRunCompleted && !connected ? "browser" : "all";
  if (!firstRunCompleted && !connected) return "browser";
  return null;
}

// The shell needs only these fields. Download history, pending handoffs,
// settings and updater state already have independent owners.
export function shellBootstrap(data) {
  return {
    version: data.version,
    platform: data.platform,
    capabilities: data.capabilities,
    tools: data.tools,
    installMediaToolsOnLaunch: data.installMediaToolsOnLaunch,
  };
}
