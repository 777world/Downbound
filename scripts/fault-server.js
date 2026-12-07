"use strict";

// Start the local fault server for manual testing. Example:
//   node scripts/fault-server.js --size 16777216 --bot-check --latency 40
const { startFaultServer } = require("../tests/helpers/fault-server");

const NUMBER_UNITS = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 };

function size(value) {
  const match = /^(\d+(?:\.\d+)?)([kmg])?$/i.exec(String(value));
  if (!match) throw new Error(`Invalid size: ${value}`);
  return Math.round(
    Number(match[1]) * (NUMBER_UNITS[match[2]?.toLowerCase()] || 1),
  );
}

function pair(value, label) {
  const separator = String(value).indexOf("=");
  if (separator < 1) throw new Error(`${label} must be name=value`);
  return {
    name: String(value).slice(0, separator),
    value: String(value).slice(separator + 1),
  };
}

function parse(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const next = () => {
      const value = argv[++index];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      return value;
    };
    switch (flag) {
      case "--tls":
        options.tls = true;
        break;
      case "--no-ranges":
        options.ranges = false;
        break;
      case "--bot-check":
        options.botCheck = true;
        break;
      case "--html":
        options.htmlInterstitial = true;
        break;
      case "--size":
        options.size = size(next());
        break;
      case "--latency":
        options.latencyMs = Number(next());
        break;
      case "--rate":
        options.perConnectionBytesPerSecond = size(next());
        break;
      case "--drop-after":
        options.dropAfterBytes = size(next());
        break;
      case "--drop-every":
        options.dropEvery = Number(next());
        break;
      case "--max-connections":
        options.maxConnections = Number(next());
        break;
      case "--429":
        options.status429Burst = Number(next());
        break;
      case "--503":
        options.status503Burst = Number(next());
        break;
      case "--retry-after":
        options.retryAfterSeconds = Number(next());
        break;
      case "--cookie":
        options.requireCookie = pair(next(), "--cookie");
        break;
      case "--header":
        options.requireHeader = pair(next(), "--header");
        break;
      case "--redirect":
        options.redirectTo = next();
        break;
      case "--etag":
        options.etagMode = next();
        break;
      case "--content-disposition":
        options.contentDisposition = next();
        break;
      default:
        throw new Error(`Unknown option: ${flag}`);
    }
  }
  return options;
}

async function main() {
  const options = parse(process.argv.slice(2));
  const fixture = await startFaultServer(null, options);
  console.log(
    JSON.stringify({ url: fixture.url, options: fixture.settings }, null, 2),
  );
  console.log("Press Ctrl+C to stop.");
  const stop = async () => {
    await fixture.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
