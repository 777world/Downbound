# Fail-closed assembly from disposable Windows EXE verification only.
$ErrorActionPreference='Stop'
$evidenceRoot = 'test-results/windows'
$version = node -p "require('./package.json').version"
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version.' }
$overall = Get-Content "$evidenceRoot/installer-report.json" -Raw | ConvertFrom-Json
if (-not $overall.passed) { throw 'Cannot assemble an installer from failed EXE evidence.' }
# Keep the release gate aligned with the installer identity and browser-test
# scope written by test-installers.ps1. Do not silently certify an older target.
$expectedInstaller = 'Dark WPF setup shell with embedded NSIS x64 engine'
$expectedBrowserScope = 'Extension source regression tests run in the browser-handoff workflow gate; real-browser matrix remains owner validation.'
if ($overall.installer -cne $expectedInstaller) {
  throw 'Unexpected installer target; expected the branded WPF shell with its embedded NSIS x64 engine.'
}
if ($overall.browserExtensionTests -cne $expectedBrowserScope) {
  throw 'Browser-test scope was not recorded accurately.'
}
if ($overall.sourceCommit -ne $env:GITHUB_SHA) {
  throw 'Installer evidence belongs to a different source commit.'
}
node scripts/ffmpeg/verify-build.js --required
if ($LASTEXITCODE -ne 0) { throw 'The source-built FFmpeg and corresponding-source ZIP did not verify.' }
$ffmpegSourceArchive = 'work/ffmpeg-source-build/Downbound-FFmpeg-Corresponding-Source.zip'
if (-not (Test-Path -LiteralPath $ffmpegSourceArchive -PathType Leaf)) {
  throw 'The exact FFmpeg corresponding-source archive is missing.'
}
$installerPath = [string]$overall.installerWrapper.installer
if (-not $overall.installerWrapper.wrapped -or
    $overall.installerWrapper.format -cne 'split-resource-launcher' -or
    -not $overall.installerWrapper.embeddedResourcesVerified -or
    -not $overall.installerWrapper.shellArchiveExtractedAndVerified -or
    $overall.installerWrapper.targetBytes -ne 160000000 -or
    $overall.installerWrapper.fileBytes -ge 160000000 -or
    [System.IO.Path]::GetFileName($installerPath) -ne 'Downbound Setup.exe' -or
    $overall.installerWrapper.engineBytes -le 0 -or
    $overall.installerWrapper.shellBytes -le 0 -or
    $overall.installerWrapper.logicalEnd -ne $overall.installerWrapper.fileBytes -or
    -not $overall.uninstallerShell.customWpf -or
    $overall.uninstallerShell.path -ne 'Downbound Uninstall.exe') {
  throw 'The branded NSIS x64 Setup EXE and matching WPF uninstaller were not verified.'
}
if (-not $overall.exe.installed -or -not $overall.exe.reinstalled -or
    -not $overall.exe.uninstalled -or -not $overall.exe.applicationFilesRemoved) {
  throw 'The actual Setup EXE install/reinstall/uninstall evidence is incomplete.'
}
$actualInstaller = Get-Item -LiteralPath 'dist/Downbound Setup.exe'
if ($actualInstaller.Length -gt 159252992) { throw 'Release installer exceeds the owner-approved 159252992-byte maximum.' }
if ($actualInstaller.Length -ne $overall.installerWrapper.fileBytes -or
    (Get-FileHash -Algorithm SHA256 -LiteralPath $actualInstaller.FullName).Hash -cne $overall.installerWrapper.finalSha256) {
  throw 'Release installer differs from the installer that passed verification.'
}
foreach ($name in @('freshInstall','reinstall','updaterRepair')) {
  $integrity = $overall.payloadIntegrity.$name
  if (-not $integrity.passed -or $integrity.expectedFiles -le 0 -or
      $integrity.matchedFiles -ne $integrity.expectedFiles -or
      $integrity.installerSha256 -cne $overall.installerWrapper.finalSha256 -or
      -not $integrity.brandedUninstallerHashMatches -or -not $integrity.engineUninstallerPresent -or -not $integrity.updaterMarkerMatches -or -not $integrity.packageTypeMatches -or -not $integrity.uninstallerIconMatches) {
    throw "Installed payload integrity evidence missing or failed: $name."
  }
}
$retention = $overall.defaultProfileRetention.exe
if (-not $retention.retained -or -not $retention.nativeCleanupVerified -or
    $retention.ownedNativeEntries -lt 1 -or $retention.history -lt 1) {
  throw 'EXE uninstall/profile-retention checks were not verified.'
}
[xml]$junit = Get-Content "$evidenceRoot/backend-junit.xml" -Raw
$cases = $junit.SelectNodes('//testcase').Count
$failures = $junit.SelectNodes('//failure').Count
$skipped = $junit.SelectNodes('//skipped').Count
if ($cases -eq 0 -or $failures -ne 0 -or $skipped -ne 0) {
  throw 'EXE core test evidence is missing, failed or skipped.'
}
[xml]$browserJUnit = Get-Content "$evidenceRoot/browser-junit.xml" -Raw
$browserCases = $browserJUnit.SelectNodes('//testcase').Count
if ($browserCases -eq 0 -or $browserJUnit.SelectNodes('//failure|//skipped').Count -ne 0) {
  throw 'Browser handoff source test evidence is missing, failed or skipped.'
}
$measured = [System.Collections.Generic.List[string]]::new()
$measured.Add("# Downbound $version - measured branded Windows Setup EXE checks")
$measured.Add('')
$passedCases = $cases - $failures - $skipped
$measured.Add(('Desktop source tests: **{0} passed, 0 failed, {1} skipped** (pinned media tools were prepared for tests only).' -f $passedCases,$skipped))
$measured.Add(('Browser handoff and bridge source tests: **{0} passed, 0 failed, 0 skipped**.' -f $browserCases))
foreach ($name in @('exe-first-install','exe-upgrade-restart','exe-updater-repair','exe-actual-default-profile','exe-desktop-lifecycle')) {
  $record = Get-Content "$evidenceRoot/$name.json" -Raw | ConvertFrom-Json
  $minimum = if ($name -eq 'exe-desktop-lifecycle') { 4 } else { 13 }
  if (-not $record.passed -or $record.checks.Count -lt $minimum -or
      ($record.checks | Where-Object passed -ne $true)) {
    throw "Packaged EXE check failed or missing: $name"
  }
  $measured.Add(('- {0}: **{1} passed checks**.' -f $name,$record.checks.Count))
}
$tray = Get-Content "$evidenceRoot/exe-tray-idle.json" -Raw | ConvertFrom-Json
if (-not $tray.passed -or -not $tray.trayLifecycle.passed -or
    -not $tray.trayLifecycle.rendererReleased -or
    -not $tray.trayLifecycle.bridgeStayedAvailable -or
    -not $tray.trayLifecycle.browserRequestWokeWindow -or
    $null -eq $tray.trayLifecycle.idleCpuMicrosOver10Seconds -or
    $null -eq $tray.trayLifecycle.reportedWorkingSetMiB) {
  throw 'Real packaged tray/idle CPU/RAM or window lifecycle evidence missing.'
}
$measured.Add(('- Packaged tray idle 10s: **{0} CPU microseconds; {1} MiB working set**.' -f
  $tray.trayLifecycle.idleCpuMicrosOver10Seconds,$tray.trayLifecycle.reportedWorkingSetMiB))
$portable = Get-Content "$evidenceRoot/portable-release-report.json" -Raw | ConvertFrom-Json
$portableExe = 'dist/Downbound Portable.exe'
if (-not $portable.passed -or $portable.sourceCommit -ne $env:GITHUB_SHA -or $portable.version -ne $version -or $portable.checks -lt 13 -or $portable.sha256 -ne (Get-FileHash -LiteralPath $portableExe -Algorithm SHA256).Hash) { throw 'Verified portable release evidence is missing or belongs to another binary.' }
$measured.Add(('- Portable launcher: **{0} checks passed**, isolated profile and tray wake; Authenticode {1}.' -f $portable.checks,$portable.signature))
$measured.Add('')
$measured.Add('The branded WPF Setup EXE, containing the NSIS x64 installation engine, was installed, reinstalled, self-tested, and uninstalled. Shortcuts, user-data retention, completed output and registration cleanup were checked.')
$measured.Add('The installed real-browser matrix and cross-version upgrade are separate from these checks. Cloud-provider compatibility is not certified here.')
foreach ($signature in $overall.signatures) {
  $measured.Add(('- Authenticode {0}: **{1}**.' -f $signature.file,$signature.status))
}
New-Item release-assets -ItemType Directory -Force | Out-Null
Get-ChildItem release-assets -File -ErrorAction SilentlyContinue | Remove-Item -Force
$measured | Set-Content 'release-assets/MEASURED_RESULTS.md'
Copy-Item 'dist/Downbound Setup.exe' 'release-assets/Downbound.Setup.exe'
Copy-Item $portableExe 'release-assets/Downbound.Portable.exe'
Copy-Item $ffmpegSourceArchive 'release-assets/Downbound-FFmpeg-Corresponding-Source.zip'
Copy-Item 'bin/FFmpeg-BUILD.json' 'release-assets/FFmpeg-BUILD.json'
if (Test-Path -LiteralPath 'dist/Downbound Setup.exe.blockmap') {
  Copy-Item 'dist/Downbound Setup.exe.blockmap' 'release-assets/Downbound.Setup.exe.blockmap'
}
Copy-Item 'docs/INSTALL_WINDOWS.md' 'release-assets/INSTALL_WINDOWS.md'
# Raw logs and test profiles are not public release assets.
node scripts/write-update-metadata.js release-assets
if ($LASTEXITCODE -ne 0) { throw 'Update metadata generation failed.' }
node scripts/checksums.js
if ($LASTEXITCODE -ne 0) { throw 'EXE checksum generation failed.' }
