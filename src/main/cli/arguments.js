"use strict";

const { parseArgs } = require("node:util");
const { MAX_FILE_CONNECTIONS } = require("../engine/transfer-integrity");
const { validateUrl } = require("../engine/utils");

/** @typedef {{kind:"help",json:boolean}|{kind:"inspect",output:string,json:boolean}|{kind:"get"|"resume",output:string,json:boolean,url:string,connections:number,expectedSha256:string|undefined}} Command */

class CliError extends Error {
  /** @param {string} code @param {string} message @param {number} [exitCode] */
  constructor(code, message, exitCode = 1) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** @param {string} message */
const usage = (message) => new CliError("USAGE", message, 2);

/** @param {string[]} args @returns {Command} */
function parseCommand(args) {
  let options;
  try {
    options = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      tokens: true,
      options: {
        output: { type: "string", short: "o" },
        connections: { type: "string", short: "c" },
        sha256: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch {
    throw usage(
      "Invalid option or missing option value. Run downbound --help.",
    );
  }
  const { values, positionals, tokens } = options;
  const names = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (names.has(token.name)) throw usage("Supply each option once.");
    names.add(token.name);
  }
  const [kind, source] = positionals;
  const json = values.json === true;
  if (
    !args.length ||
    values.help ||
    (kind === "help" && positionals.length === 1)
  )
    return { kind: "help", json };
  const output = values.output;
  if (
    typeof output !== "string" ||
    !output.trim() ||
    /[\x00-\x1f\x7f]/u.test(output)
  )
    throw usage("Supply a destination filename with --output.");
  if (kind === "inspect") {
    if (
      positionals.length !== 1 ||
      values.connections !== undefined ||
      values.sha256 !== undefined
    )
      throw usage("Inspect accepts --output and --json.");
    return { kind, output, json };
  }
  if ((kind !== "get" && kind !== "resume") || positionals.length !== 2)
    throw usage(
      "Use get or resume with one HTTP(S) URL, or inspect with --output.",
    );
  if (!source || source.length > 8192 || /[\x00-\x1f\x7f]/u.test(source))
    throw usage("Supply a valid HTTP(S) URL.");
  let url;
  try {
    url = validateUrl(source);
  } catch {
    throw usage("Supply an HTTP(S) URL without embedded credentials.");
  }
  const rawConnections = values.connections ?? "8";
  const connections = Number(rawConnections);
  if (!/^[1-9]\d?$/u.test(rawConnections) || connections > MAX_FILE_CONNECTIONS)
    throw usage(
      `Connections must be an integer between 1 and ${MAX_FILE_CONNECTIONS}.`,
    );
  const expectedSha256 = values.sha256?.toLowerCase();
  if (expectedSha256 !== undefined && !/^[a-f0-9]{64}$/u.test(expectedSha256))
    throw usage("SHA-256 must be a 64-digit hexadecimal digest.");
  return { kind, output, json, url, connections, expectedSha256 };
}

module.exports = { CliError, parseCommand };
