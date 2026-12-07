# Downbound command line

Use the command line to download HTTP and HTTPS files, inspect a destination, and resume a saved transfer. Commands run without opening the desktop window or starting a service.

## Run a command

From a checkout with Node.js 24 and the locked dependencies installed with `npm ci`:

```powershell
npm run cli -- --help
npm run cli -- get 'https://example.org/file.zip' --output 'C:\Downloads\file.zip' --connections 8
npm run cli -- inspect --output 'C:\Downloads\file.zip' --json
npm run cli -- resume 'https://example.org/file.zip' --output 'C:\Downloads\file.zip'
```

Scripts that need stdout to contain only newline-delimited JSON can invoke `node src/main/cli/main.js` directly or use `npm run --silent cli -- …`. Supply a complete output filename inside an existing directory. Use `--sha256` with a trusted 64-digit hexadecimal digest when available. Use the same digest when resuming.

For a Windows build that includes this command, run the following from the application's installed directory. The environment variable is needed only for the bundled runtime:

```powershell
$previousRunAsNode = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & .\Downbound.exe .\resources\headless-launcher.js --download get 'https://example.org/file.zip' --output 'C:\Downloads\file.zip'
} finally {
    $env:ELECTRON_RUN_AS_NODE = $previousRunAsNode
}
```

## Resume and inspect

Ctrl+C asks the engine to settle its writers and checkpoint recoverable bytes. Use `inspect` to check the same destination, then pass its URL again with `resume`. A byte-range source with a compatible representation can resume from the saved offsets. Downbound keeps those offsets when a source cannot be verified against the checkpoint. The workspace holds a hash of the source identity rather than its URL. Signed URLs can still appear in the invoking shell's history. Keep the workspace directory next to the requested destination until the download completes.

Only one CLI writer can own a destination at a time. If a forced termination leaves a lock, confirm that the process whose PID is in `writer.lock` has exited before removing that file from the destination's `.downbound-cli-…` workspace. Leave the checkpoint and partial files in place. Existing destination files are protected by the engine's no-overwrite publication.

## Script interface

With `--json`, each stdout line is a JSON event with `version: 1`. A transfer can report `progress` with `downloadedBytes`, `totalBytes`, and `bytesPerSecond`. It ends with `completed`, `paused`, or `error`. `completed` and `paused` include the destination and byte count. `inspect` emits `inspection` with state `present`, `checkpoint`, or `missing`. `present` reports filesystem presence. `checkpoint` reports the checkpoint's committed offsets. Errors provide a stable `code` and safe `message`. A workspace that needs cleanup after a transfer can also emit a `warning`.

Exit codes are 0 for success, 1 for transfer or I/O failure, 2 for invalid invocation, and 130 for a user interruption. Destination filenames and paths are local output. Source URLs and raw exception text are excluded from CLI events.

## Architecture

`src/main/cli/arguments.js` validates the command boundary. `download.js` drives the existing HTTP transfer engine and preserves its range, checksum, and publication checks. `workspace.js` owns destination identity, the writer lock, and checkpoint inspection. `presentation.js` and `main.js` provide the terminal and script interfaces. The checkout command and the installed launcher share the same entry point. The separate [headless service](HEADLESS.md) provides authenticated local queue control.
