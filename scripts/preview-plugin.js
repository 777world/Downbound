const path = require("node:path");
const { createServices } = require("../src/main/services");
const { createHandlers } = require("../src/main/ipc-handlers");
// The runner supplies an exact ephemeral loopback fixture URL. This adapter is
// development-only and is not included in the packaged application's files.
function fixtureProviderConfiguration(raw) {
  if (!raw) return null;
  const url = new URL(raw);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
      !url.port || url.pathname !== "/watch.html" || url.search ||
      url.hash || url.username || url.password)
    throw new Error("Invalid local UI media fixture URL.");
  return (registry) => {
    const provider = registry.byId.get("youtube");
    const supports = provider.supports.bind(provider);
    provider.supports = (value) => value === url.href || supports(value);
  };
}

module.exports = function previewPlugin() {
  const plugin = {
    name: "downbound-real-backend-preview",
    apply: "serve",
    transformIndexHtml(html) {
      return html.replace(
        /\s*<meta http-equiv="Content-Security-Policy"[^>]*>/,
        "",
      );
    },
    async configureServer(server) {
      const root = path.resolve(__dirname, "..");
      const runId = process.env.DOWNBOUND_UI_RUN_ID;
      if (runId && !/^[a-f0-9]{32}$/.test(runId)) throw new Error("Invalid UI test run ID.");
      const configuredDataRoot = process.env.DOWNBOUND_UI_DATA_ROOT;
      const previewRoot = configuredDataRoot
        ? path.resolve(configuredDataRoot)
        : runId
          ? path.join(root, ".downbound-work", "ui-runs", runId)
          : path.join(root, ".downbound-work");
      const services = await createServices({
        userDataPath: path.join(previewRoot, "preview-data"),
        downloadPath: path.join(previewRoot, "preview-downloads"),
        binPath: path.join(root, "bin"),
        extensionPath: path.join(root, "dist-extension"),
        port: 0,
        configureMediaProviders: fixtureProviderConfiguration(process.env.DOWNBOUND_UI_MEDIA_FIXTURE),
      });
const handlers = createHandlers({ services });
      // Local visual fixture only: create a paused magnet, then persist it as
      // queued without pushing it to the transfer pump or contacting peers.
      handlers["preview:seed-torrent"] = async ({ torrent, torrentName }) => {
        const id = await services.manager.addTorrent({ torrent, torrentName, startImmediately: false });
        const item = services.manager.requireItem(id);
        item.status = "queued";
        item.manualQueueStart = false;
        services.manager.persist(item);
        services.manager.snapshot();
        return id;
      };
      const streams = new Set();
      services.events.on("event", (channel, data) => {
        for (const response of streams)
          response.write(`data: ${JSON.stringify({ channel, data })}\n\n`);
      });
      server.middlewares.use("/__downbound/events", (request, response) => {
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        response.write(": Downbound real backend events\n\n");
        streams.add(response);
        request.on("close", () => streams.delete(response));
      });
      server.middlewares.use("/__downbound/invoke", async (request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.setHeader("Cache-Control", "no-store");
        const origin = request.headers.origin;
        if (
          request.method !== "POST" ||
          request.headers["x-downbound-preview"] !== "1" ||
          (origin && new URL(origin).host !== request.headers.host)
        ) {
          response.statusCode = 403;
          response.end(
            JSON.stringify({ error: "Preview requests must be same-origin." }),
          );
          return;
        }
        try {
          let body = "";
          for await (const chunk of request) {
            body += chunk.toString();
            if (body.length > 128 * 1024) throw new Error("Request too large.");
          }
          const { channel, args = [] } = JSON.parse(body);
          if (!Object.hasOwn(handlers, channel) || !Array.isArray(args))
            throw new Error("Unsupported preview action.");
          response.end(
            JSON.stringify({ value: await handlers[channel](...args) }),
          );
        } catch (error) {
          response.statusCode = 400;
          response.end(JSON.stringify({ error: error.message }));
        }
      });
      server.httpServer?.once("close", async () => {
        for (const response of streams) response.end();
        await services.close();
      });
      console.log(
        "Downbound web preview: real SQLite/download backend in an isolated test profile. Desktop-only actions are unavailable.",
      );
    },
  };
  plugin.configurePreviewServer = plugin.configureServer;
  return plugin;
};
