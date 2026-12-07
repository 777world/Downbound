#!/usr/bin/env node
"use strict";

const { CliError, parseCommand } = require("./arguments");
const { makeOutput, HELP } = require("./presentation");

/** @param {string[]} args */
async function main(args) {
  const stdout = process.stdout;
  const stderr = process.stderr;
  const { emit } = makeOutput({
    stdout,
    stderr,
    json: args.includes("--json"),
  });
  const controller = new AbortController();
  let outputFailed = false;
  const interrupt = () => controller.abort();
  const onOutputError = () => {
    outputFailed = true;
    interrupt();
  };
  stdout.on("error", onOutputError);
  stderr.on("error", onOutputError);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const command = parseCommand(args);
    if (command.kind === "help") {
      emit("help", { text: HELP }, HELP.trimEnd());
      return 0;
    }
    const { runDownload } = require("./download");
    const result = await runDownload(command, controller.signal, (update) => {
      if (!outputFailed)
        emit(
          "progress",
          update,
          `${update.downloadedBytes} / ${update.totalBytes || "?"} bytes at ${update.bytesPerSecond} B/s`,
        );
    });
    if (outputFailed) return 1;
    if (result.event === "inspection") {
      emit(
        result.event,
        result,
        `${result.state}: ${result.downloadedBytes} / ${result.totalBytes} bytes`,
      );
      return 0;
    }
    emit(
      result.event,
      result,
      `${result.event}: ${result.downloadedBytes} bytes for ${result.output}`,
    );
    if (result.cleanupPending)
      emit(
        "warning",
        { code: "LOCK_CLEANUP_FAILED" },
        "The download lock needs cleanup.",
        true,
      );
    return result.event === "paused" ? 130 : 0;
  } catch (error) {
    const safe =
      error instanceof CliError
        ? error
        : new CliError(
            "IO_ERROR",
            "Downbound could not read or write the download state.",
          );
    if (!outputFailed)
      emit(
        "error",
        { code: safe.code, message: safe.message },
        safe.message,
        true,
      );
    return safe.exitCode;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

/** @param {string[]} args */
function launch(args) {
  void main(args).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 1;
    },
  );
}

if (require.main === module) launch(process.argv.slice(2));
module.exports = { launch };
