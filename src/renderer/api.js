import { unwrapMediaFormatsResult } from "./utils/media-result.mjs";

// Web preview uses the SAME services against an isolated sandbox database.
// Production builds never expose a network IPC server or a mock implementation.
const desktop = window.downbound;
let source;
const listeners = new Map();
async function invoke(channel, ...args) {
  if (desktop) {
    const value = await desktop.invoke(channel, ...args);
    return channel === "media:get-formats"
      ? unwrapMediaFormatsResult(value)
      : value;
  }
  if (!import.meta.env.DEV)
    throw new Error(
      "The desktop bridge is unavailable. Reinstall Downbound or restart the application.",
    );
  const response = await fetch("/__downbound/invoke", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Downbound-Preview": "1" },
    body: JSON.stringify({ channel, args }),
  });
  const result = await response.json();
  if (!response.ok || result.error)
    throw new Error(result.error || "The preview backend is unavailable.");
  return channel === "media:get-formats"
    ? unwrapMediaFormatsResult(result.value)
    : result.value;
}

export const api = {
  desktop: desktop?.desktop === true,
  ...(desktop ? {
    getDroppedFilePath: (file) => desktop.getDroppedFilePath(file),
    window: desktop.window,
  } : {}),
  invoke,
  on(channel, callback) {
    if (desktop) return desktop.on(channel, callback);
    if (import.meta.env.DEV && !source) {
      source = new EventSource("/__downbound/events");
      source.onmessage = (event) => {
        const message = JSON.parse(event.data);
        listeners
          .get(message.channel)
          ?.forEach((listener) => listener(message.data));
      };
    }
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(callback);
    return () => listeners.get(channel)?.delete(callback);
  },
};
export function errorMessage(error) {
  return String(error?.message || error).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
}
