"use strict";

const HELP = `Downbound command line

  downbound get URL --output FILE [--connections 8] [--sha256 DIGEST] [--json]
  downbound resume URL --output FILE [--connections 8] [--sha256 DIGEST] [--json]
  downbound inspect --output FILE [--json]

Choose an existing destination directory. Ctrl+C saves a resumable checkpoint.
`;

/** @param {{stdout:NodeJS.WriteStream,stderr:NodeJS.WriteStream,json:boolean}} streams */
function makeOutput({ stdout, stderr, json }) {
  /** @param {string} event @param {object} payload @param {string} text @param {boolean} [isError] */
  function emit(event, payload, text, isError = false) {
    if (event === "progress" && stdout.writableNeedDrain) return;
    if (json)
      stdout.write(JSON.stringify({ version: 1, event, ...payload }) + "\n");
    else (isError ? stderr : stdout).write(text + "\n");
  }
  return { emit };
}

module.exports = { HELP, makeOutput };
