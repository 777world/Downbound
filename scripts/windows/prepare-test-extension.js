"use strict";

const path = require("node:path");
const { getBridgeIdentity } = require("../../src/main/browser-integration/BridgeIdentity");
const { ExtensionInstaller } = require("../../src/main/browser-integration/ExtensionInstaller");

/** Prepare only the authenticated direct extension copy for a disposable app profile. */
async function prepareTestExtension(executable, userDataPath, browserId, _invoke, port = 29615) {
  if (typeof executable !== "string" || !path.isAbsolute(executable))
    throw new Error("A packaged Downbound executable path is required.");
  if (typeof userDataPath !== "string" || !path.isAbsolute(userDataPath))
    throw new Error("A disposable browser integration profile is required.");
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("The test browser port must be between 1024 and 65535.");

  const extensionPath = path.join(
    path.dirname(executable),
    "resources",
    "extension",
  );
  const identity = await getBridgeIdentity(userDataPath);
  const installer = new ExtensionInstaller({
    extensionPath,
    userDataPath,
    clientTokens: identity.clientTokens,
    port,
  });
  const result = await installer.install(browserId);
  if (!result.prepared || !result.directProvisioned || !result.path)
    throw new Error("The test extension was not provisioned for direct bridge use.");
  return result;
}

module.exports = { prepareTestExtension };
