"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

test("Windows branded Setup harness waits for async uninstall and CI collects separate browser source evidence", async () => {
  const script = await fs.readFile(
    "scripts/windows/test-installers.ps1",
    "utf8",
  );
  assert.match(script, /function Wait-ProductRemoved/);
  assert.match(
    script,
    /Wait-ProductRemoved \$installedExe \$uninstaller\.FullName/,
  );
  assert.doesNotMatch(script, /Start-Sleep -Seconds 2/);
  assert.doesNotMatch(script, /test-browser-matrix\.ps1/);
  assert.match(
    script,
    /browserExtensionTests='Extension source regression tests run in the browser-handoff workflow gate; real-browser matrix remains owner validation\.'/,
  );
  const uninstall = script.indexOf("Run-Checked $uninstaller.FullName");
  const wait = script.indexOf("Wait-ProductRemoved $installedExe");
  const catchFailure = script.indexOf("EXE cleanup gate failed");
  const report = script.indexOf("installer-report.json");
  const finalFailure = script.indexOf('if ($exeCleanupError) { throw');
  assert.ok(uninstall > -1 && uninstall < wait);
  assert.ok(wait < catchFailure && catchFailure < report && report < finalFailure);
  assert.doesNotMatch(script, /Installing the actual MSI package|portable-first-launch/);
  assert.match(script, /sourceCommit=\$env:GITHUB_SHA/);
  assert.match(script, /\$signatures/);

  const workflow = await fs.readFile(".github/workflows/release.yml", "utf8");
  const browser = workflow.indexOf("Test browser handoff and authenticated local bridge");
  const browserReport = workflow.indexOf("--test-reporter-destination=test-results/windows/browser-junit.xml");
  const installer = workflow.indexOf("./scripts/windows/test-installers.ps1");
  assert.ok(browser > -1 && browser < browserReport && browserReport < installer);
  const assembly = await fs.readFile("scripts/windows/assemble-release.ps1", "utf8");
  assert.match(assembly, /Browser handoff source test evidence is missing, failed or skipped/);
  assert.match(script, /installer='Dark WPF setup shell with embedded NSIS x64 engine'/);
  assert.match(assembly, /\$expectedInstaller = 'Dark WPF setup shell with embedded NSIS x64 engine'/);
  assert.match(assembly, /\$overall\.installer -cne \$expectedInstaller/);
  assert.match(assembly, /\$expectedBrowserScope = 'Extension source regression tests run in the browser-handoff workflow gate; real-browser matrix remains owner validation\.'/);
  assert.match(assembly, /\$overall\.sourceCommit -ne \$env:GITHUB_SHA/);
  assert.match(assembly, /installerWrapper\.wrapped/);
  assert.match(assembly, /installerWrapper\.engineBytes/);
  assert.match(assembly, /uninstallerShell\.customWpf/);
  assert.match(assembly, /\$overall\.exe\.reinstalled/);
  assert.match(assembly, /\$overall\.browserExtensionTests -cne \$expectedBrowserScope/);
});

test("real-browser harnesses use current privileged Firefox startup and bounded Vivaldi/UI cleanup", async () => {
  const firefox = await fs.readFile("scripts/windows/test-firefox.js", "utf8");
  assert.match(
    firefox,
    /new firefox\.ServiceBuilder\(geckoExe\)\.addArguments\([\s\S]*"--allow-system-access"/,
  );
  assert.doesNotMatch(firefox, /remote-allow-system-access/);
  assert.match(firefox, /session\.credential === "provisioned"/);
  assert.match(firefox, /Connected · Secure local bridge/);

  const chromium = await fs.readFile(
    "scripts/windows/test-extension.js",
    "utf8",
  );
  assert.match(chromium, /new Set\(\[externalPid, externalProcess\?\.pid\]\)/);
  assert.match(
    chromium,
    /externalBrowser\.close\(\)[\s\S]*setTimeout\(resolve, 3000\)/,
  );

  const picker = await fs.readFile(
    "scripts/windows/select-extension-folder.ps1",
    "utf8",
  );
  assert.match(picker, /try\{\$dialog\.SetFocus\(\)\}catch\{\}/);
  assert.match(picker, /Folder-dialog address field is not focused/);
});

test("installed-app smoke fixtures are unique across reinstalls", async () => {
  const source = await fs.readFile("src/main/self-test.js", "utf8");
  assert.ok(source.includes("downbound-selftest=${randomUUID()}"));
  assert.ok(source.includes('payload.write(randomUUID(), 0, "utf8")'));
  assert.ok(source.includes("`local-${fixtureTag}.torrent`"));
  assert.ok(source.includes("`seed-${fixtureTag}.txt`"));
  assert.ok(source.includes("priorRunObserved: !!priorRun"));
});

test("Windows verification stays read-only and release publishing requires verified main", async () => {
  const workflow = await fs.readFile(".github/workflows/release.yml", "utf8");
  const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));
  const builder = await fs.readFile("electron-builder.yml", "utf8");
  const verification = workflow.split(/\r?\n  publish-release:\r?\n/)[0];
  const publisher = workflow.match(/\r?\n  publish-release:\r?\n([\s\S]*)$/)?.[1] ?? "";
  assert.match(verification, /permissions:\s*contents:\s*read\s+pull-requests:\s*read/);
  assert.match(verification, /workflow_dispatch:/);
  assert.match(verification, /node scripts\/windows\/build-split-installer\.js/);
  assert.match(verification, /Install, exercise, reinstall and uninstall NSIS Setup EXE/);
  assert.match(verification, /npm run build:network-guard/);
  assert.doesNotMatch(verification, /contents:\s*write|gh release|gh api|cleanup-published-release/);
  assert.match(publisher, /name: Publish verified Windows release/);
  assert.match(publisher, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && startsWith\(github\.event\.head_commit\.message, 'Release Downbound '\)/);
  assert.match(publisher, /needs: windows/);
  assert.match(publisher, /permissions:\s*contents:\s*write/);
  assert.match(publisher, /name: Downbound-tested-windows-release/);
  assert.match(publisher, /test -s "release-assets\/Downbound\.Setup\.exe"/);
  assert.match(publisher, /test -s "release-assets\/Downbound\.Portable\.exe"/);
  assert.match(publisher, /gh release create/);
  assert.match(builder, /toolsets:\s*\n\s+nsis:\s*1\.2\.1/);
  assert.equal(pkg.scripts.dist, "npm run build:win");
  assert.match(pkg.scripts["build:win:store"], /disabled until the owner explicitly requests and approves a Store release/);
  assert.match(pkg.scripts.build, /node scripts\/windows\/build-split-installer\.js/);
});
test("installed Chromium handoff waits for asynchronous native cleanup acknowledgement", async () => {
  const script = await fs.readFile("scripts/windows/test-extension.js", "utf8");
  assert.match(script, /native browser download cancelled and history erased/);
  assert.match(script, /browser handoff ownership map cleared/);
  assert.match(script, /desktopQueued: entry\.desktopQueued/);
  const services = await fs.readFile("src/main/services.js", "utf8");
  assert.match(services, /Browser cleanup still unacknowledged/);
  assert.match(services, /ownerSessions\.delete\(id\)/);
});

test("Windows Chrome folder chooser bounds retries and never types outside the verified browser dialog", async () => {
  const picker = await fs.readFile("scripts/windows/select-extension-folder.ps1", "utf8");
  assert.match(picker, /GetForegroundWindow/);
  assert.match(picker, /for\(\$attempt=0;\$attempt -lt 6;\$attempt\+\+\)/);
  assert.match(picker, /\$focusKey = if\(\$attempt -ge 4\)\{'%n'\}/);
  assert.match(picker, /\$dialog\.GetRuntimeId\(\)/);
  assert.match(picker, /TreeWalker\]::ControlViewWalker\.GetParent/);
  assert.match(picker, /\$allowed\.Contains\(\[int\]\$candidate\.Current\.ProcessId\)/);
  assert.match(picker, /if\(-not \$address\)\{throw/);
});

test("Firefox actual browser cleanup waits for native history erase and never accepts search errors", async () => {
  const source = await fs.readFile("scripts/windows/test-firefox.js", "utf8");
  assert.match(source, /Firefox native entry was not cancelled and erased after handoff/);
  assert.match(source, /await waitFor\([\s\S]*?driver\.executeAsyncScript\(function \(url, done\)/);
  assert.match(source, /browser\.downloads\.search\(\{\}\)/);
  assert.match(source, /\(\) => done\(false\)/);
  assert.doesNotMatch(source, /const remainingNative = await driver\.executeAsyncScript/);
});
test("Vivaldi file chooser attempts both standard focus shortcuts but requires browser-owned Edit", async () => {
  const picker = await fs.readFile("scripts/windows/select-extension-folder.ps1", "utf8");
  assert.match(picker, /if\(\$attempt % 2 -eq 0\)\{'%d'\}else\{'\^l'\}/);
  assert.match(picker, /GetForegroundWindow/);
  assert.match(picker, /\$allowed\.Contains\(\[int\]\$candidate\.Current\.ProcessId\)/);
  assert.match(picker, /\$isDialogChild/);
  assert.match(picker, /Folder-dialog address field is not focused/);
});

test("Windows picker permits a direct UIA address child only after dialog and process ancestry checks", async () => {
  const source = await fs.readFile("scripts/windows/select-extension-folder.ps1", "utf8");
  assert.match(source, /\$edit\.Current\.ProcessId/);
  assert.match(source, /Address\|Location/);
  assert.match(source, /\$verifiedAddress -or -not \$underDialog/);
  assert.match(source, /\$address\.SetFocus\(\)/);
  assert.match(source, /\$focusedForEnter\.GetRuntimeId\(\)/);
  assert.match(source, /Folder dialog lost foreground before path selection/);
});

test("NSIS harness restores default native hosts before ownership and uninstall checks", async () => {
  const ps = await fs.readFile("scripts/windows/test-installers.ps1","utf8");
  const restore = ps.indexOf("Run-Checked $installedExe @('--setup-browser-hosts','--quiet') 90000");
  const owner = ps.indexOf("Owned-NativeEntries $defaultData",restore);
  const uninstall = ps.indexOf("Run-Checked $uninstaller.FullName @('/S')",owner);
  assert.ok(restore > -1 && restore < owner && owner < uninstall);
  assert.match(ps,/Native owner restore\/verification failed\. Continue real uninstall then fail/);
  assert.match(ps,/if \(\$nativeRestoreError\) \{ throw "NSIS native registration gate failed/);
  assert.match(ps,/Missing or overwritten:/);
});

test("Chrome real folder picker falls back to verified Windows UIA file-dialog control 1148", async () => {
  const picker = await fs.readFile("scripts/windows/select-extension-folder.ps1", "utf8");
  assert.match(picker, /\$node\.Current\.AutomationId -eq '1148'/);
  assert.match(picker, /if\(-not \$is1148 -or -not \$underDialog\)\{continue\}/);
  assert.match(picker, /if\(\$folderPathEdit\)/);
  assert.match(picker, /GetForegroundWindow\(\) -ne \$dialogHandle/);
  assert.match(picker, /\$folderPathEdit\.GetCurrentPattern\(\[System\.Windows\.Automation\.ValuePattern\]::Pattern\)\.SetValue\(\$Directory\)/);
  assert.match(picker, /Unexpected folder chooser button/);
  assert.match(picker, /if\(-not \$address\)\{throw/);
});

test("Chrome and Edge use the developer installer and Vivaldi uses real extension tabs", async () => {
  const source = await fs.readFile("scripts/windows/test-extension.js", "utf8");
  assert.match(source, /\["chrome", "edge"\]\.includes\(browserId\)/);
  assert.match(source, /Extensions\.loadUnpacked/);
  assert.match(source, /installed\.id !== CHROMIUM_ID/);
  assert.match(source, /chrome\.tabs\.create/);
  assert.match(source, /ordinary browser-download interception/);
  assert.match(source, /Ordinary intercepted download hash mismatch/);
  assert.match(source, /native browser download cancelled and history erased/);
});

test("NSIS uninstaller waits for real shortcut removal and fails closed if links survive", async () => {
  const script = await fs.readFile("scripts/windows/test-installers.ps1", "utf8");
  assert.match(script, /Wait-ProductRemoved \$installedExe \$uninstaller\.FullName \$exeShortcuts/);
  assert.match(script, /\(@\(\$Shortcuts \| Where-Object \{ Test-Path -LiteralPath \$_\.path \}\)\.Count -gt 0\)/);
  assert.match(script, /remainingShortcuts=\$links/);
  assert.match(script, /Uninstallation left shortcut \$\(\$link\.path\)/);
  assert.match(script, /exe-uninstall-timeout\.json/);
});

test("NSIS asynchronous uninstall waits for owned shortcuts and preserves strict cleanup", async () => {
  const script = await fs.readFile("scripts/windows/test-installers.ps1", "utf8");
  assert.match(script, /function Wait-ProductRemoved\(\[string\] \$InstalledExe, \[string\] \$UninstallerPath, \$Shortcuts/);
  assert.match(script, /Wait-ProductRemoved \$installedExe \$uninstaller\.FullName \$exeShortcuts/);
  assert.match(script, /remainingShortcuts=\$links/);
  assert.match(script, /EXE uninstallation did not remove all product files and shortcuts/);
  assert.match(script, /foreach \(\$link in \$Shortcuts\) \{ if \(Test-Path \$link\.path\) \{ throw/);
  assert.doesNotMatch(script, /Remove-Item[^\n]*Downbound\.lnk/);
});

test("Chrome picker tries native Alt+N only after proving browser-owned dialog focus", async () => {
  const ps = await fs.readFile("scripts/windows/select-extension-folder.ps1","utf8");
  assert.match(ps,/for\(\$attempt=0;\$attempt -lt 6;\$attempt\+\+\)/);
  assert.match(ps,/\$focusKey = if\(\$attempt -ge 4\)\{'%n'\}/);
  assert.match(ps,/if\(\$isDialogChild\)\{\$address=\$candidate;break\}/);
  assert.match(ps,/if\(-not \$address\)\{throw/);
});
test("browser matrix runs the actual Edge binary and keeps unexpected browser failures strict", async () => {
  const ps = await fs.readFile("scripts/windows/test-browser-matrix.ps1", "utf8");
  assert.ok(ps.includes("msedge.exe"));
  assert.ok(ps.includes("'firefox','chrome','edge'"));
  assert.ok(ps.includes("An available browser failed real extension/native/download tests"));
});

test("NSIS harness exit status reflects native ownership and product cleanup", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows PowerShell harness");
  const { spawnSync } = require("node:child_process");
  const script = await fs.readFile("scripts/windows/test-installers.ps1", "utf8");
  const outcome = script.slice(script.lastIndexOf("if ($exeCleanupError) { throw"));
  for (const result of ["", "ownership failure", "cleanup failure"]) {
    const setup = [
      "$ErrorActionPreference = 'Stop'",
      "cmd.exe /d /c exit 1",
      "$exeCleanupError = " + (result === "cleanup failure" ? "'cleanup failure'" : "$null"),
      "$nativeRestoreError = " + (result === "ownership failure" ? "'ownership failure'" : "$null"),
    ].join("\n");
    const encoded = Buffer.from(setup + "\n" + outcome, "utf16le").toString("base64");
    const run = spawnSync("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.ifError(run.error);
    assert.equal(run.status, result ? 1 : 0, run.stdout + run.stderr);
    if (result) assert.ok(run.stderr.includes(result), run.stderr);
  }
});

test("packaged NSIS verification measures idle tray CPU and RAM and validates bridge wake", async () => {
  const ps = await fs.readFile("scripts/windows/test-installers.ps1", "utf8");
  const app = await fs.readFile("src/main/main.js", "utf8");
  assert.match(ps, /Self-Test \$installedExe 'exe-tray-idle' \(Join-Path \$installRoot 'exe-tray-data'\) -Tray/);
  assert.match(ps, /if \(\$Tray\) \{ \$arguments \+= '--tray-self-test' \}/);
  assert.match(ps, /\$idle\.rendererReleased/);
  assert.match(ps, /\$idle\.bridgeStayedAvailable/);
  assert.match(ps, /\$idle\.browserRequestWokeWindow/);
  assert.match(ps, /\$idle\.reportedWorkingSetMiB/);
  assert.match(ps, /\$idle\.idleCpuMicrosOver10Seconds/);
  assert.match(app, /await delay\(10000\)/);
});

test("setup repair delegates product replacement to NSIS and verifies all current executables without legacy deletion", async () => {
  const service = await fs.readFile("installer/Downbound.Setup/Core/InstallService.cs", "utf8");
  const verification = await fs.readFile("installer/Downbound.Setup/Core/InstallVerification.cs", "utf8");
  assert.doesNotMatch(service, /RemoveLegacyExecutables/);
  assert.match(service, /InstallVerification\.RequireInstalledFiles\(targetDir\)/);
  assert.match(verification, /Product\.ExecutableName/);
  assert.match(verification, /Product\.EngineUninstallerFileName/);
  assert.match(verification, /Product\.ShellUninstallerFileName/);
  assert.doesNotMatch(verification, /File\.(?:Delete|Move|Copy|WriteAllBytes)/);
});


test("release verification exercises both logo animations and safely reads absent registry keys", async () => {
  const workflow = await fs.readFile(".github/workflows/release.yml", "utf8");
  const capture = await fs.readFile("installer/Downbound.Setup/Views/UiCapture.cs", "utf8");
  assert.ok(workflow.includes("@('install-welcome','uninstall-progress')"));
  assert.ok(workflow.includes("$page/animation/before.png"));
  assert.ok(workflow.includes("$page/animation/during.png"));
  assert.ok(capture.includes('Path.Combine(directory, pageName, "animation")'));
  const script = await fs.readFile("scripts/windows/test-installers.ps1", "utf8");
  const cleanup = script.slice(script.indexOf("function Assert-Uninstalled"), script.indexOf("if (-not (Test-Path $exePackage))"));
  assert.ok(cleanup.includes("OpenSubKey"));
  assert.ok(cleanup.includes("$null -ne $key"));
  assert.ok(cleanup.includes("Owned native registry entry survived uninstall"));
  assert.ok(!cleanup.includes("reg.exe query"));
});

test("WPF engine pinning accepts LF and CRLF without weakening unique-pin validation", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows PowerShell build harness");
  const { spawnSync } = require("node:child_process");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$tokens=$null; $errors=$null",
    "$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) 'scripts/windows/build-setup-ui.ps1'),[ref]$tokens,[ref]$errors)",
    "if($errors.Count){throw ($errors|Out-String)}",
    "$fn=@($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-PinnedBootstrapSource'},$true))",
    "if($fn.Count -ne 1){throw 'Pin function missing or ambiguous'}",
    ". ([scriptblock]::Create($fn[0].Extent.Text))",
    "$original=[IO.File]::ReadAllText((Join-Path (Get-Location) 'installer/Downbound.Setup/Core/BootstrapPayload.cs')).Replace([string][char]13,'')",
    "$digest='A'*64",
    "foreach($newline in @([string][char]10,([string][char]13+[char]10))){",
    "  $source=$original.Replace([string][char]10,$newline)",
    "  $expected=[regex]::Replace($source,'EngineLength = \\d+L;','EngineLength = 987654321L;')",
    "  $expected=[regex]::Replace($expected,'EngineHash = \"[0-9A-Fa-f]{64}\";',('EngineHash = \"'+$digest+'\";'))",
    "  $actual=Get-PinnedBootstrapSource $source 987654321 $digest",
    "  if($actual -cne $expected){throw 'Pinned source or line endings changed unexpectedly'}",
    "  $duplicate=$source+$newline+'    internal const long EngineLength = 1L;'",
    "  $missing=$source.Replace('EngineHash =','OtherHash =')",
    "  foreach($bad in @($duplicate,$missing)){",
    "    $rejected=$false; try {Get-PinnedBootstrapSource $bad 987654321 $digest | Out-Null} catch {$rejected=$true}",
    "    if(-not $rejected){throw 'Invalid pin source accepted'}",
    "  }",
    "}",
    "foreach($badHash in @('bad','a'*64)){",
    "  $rejected=$false; try {Get-PinnedBootstrapSource $original 1 $badHash|Out-Null} catch {$rejected=$true}",
    "  if(-not $rejected){throw 'Invalid digest accepted'}",
    "}",
    "Write-Output 'Both line endings and fail-closed checks passed'"
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], {
    encoding: "utf8", windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Both line endings and fail-closed checks passed/);
});
