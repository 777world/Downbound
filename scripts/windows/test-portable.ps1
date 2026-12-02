$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true' -or -not $env:RUNNER_TEMP -or -not $env:GITHUB_SHA) { throw 'Portable release checks require a disposable Windows CI runner.' }
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$binary = Join-Path $root 'dist/Downbound Portable.exe'
$results = Join-Path $root 'test-results/windows'
New-Item $results -ItemType Directory -Force | Out-Null
$profile = Join-Path $env:RUNNER_TEMP ('DownboundPortable-' + [guid]::NewGuid().ToString('N'))
$report = Join-Path $results 'portable-self-test.json'
$version = node -p "require('./package.json').version"
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid portable build version.' }
$digest = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
$p = Start-Process -FilePath $binary -ArgumentList @('--self-test','--isolated-self-test','--tray-self-test','--test-user-data',('"' + $profile + '"'),'--report',('"' + $report + '"')) -PassThru
if (-not $p.WaitForExit(420000)) { throw 'Portable launcher test timed out.' }
if ($p.ExitCode -ne 0) { throw "Portable launcher exited $($p.ExitCode)." }
$r = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
if (-not $r.passed -or -not $r.packaged -or -not $r.isolated -or $r.platform -ne 'win32' -or $r.version -ne $version -or @($r.checks).Count -lt 13 -or ($r.checks | Where-Object passed -ne $true) -or -not $r.trayLifecycle.passed -or -not $r.trayLifecycle.rendererReleased -or -not $r.trayLifecycle.bridgeStayedAvailable -or -not $r.trayLifecycle.browserRequestWokeWindow) { throw 'Portable application did not pass packaged transfer and tray lifecycle checks.' }
if ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -ne $digest) { throw 'Portable binary changed during verification.' }
@{passed=$true;sourceCommit=$env:GITHUB_SHA;version=$version;sha256=$digest;checks=@($r.checks).Count;signature=(Get-AuthenticodeSignature $binary).Status.ToString()} | ConvertTo-Json | Set-Content (Join-Path $results 'portable-release-report.json')
Write-Host "Portable launcher passed $(@($r.checks).Count) checks and tray lifecycle."
