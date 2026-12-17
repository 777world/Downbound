[CmdletBinding()]
param([string] $CandidateDirectory)

$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$buildOutput = "installer/artifacts/raw"
$candidateOutput = $null
if ($CandidateDirectory) {
  if ([IO.Path]::IsPathRooted($CandidateDirectory)) {
    $resolvedCandidate = [IO.Path]::GetFullPath($CandidateDirectory)
  } else {
    $resolvedCandidate = [IO.Path]::GetFullPath((Join-Path $root $CandidateDirectory))
  }
  $artifactsRoot = [IO.Path]::GetFullPath((Join-Path $root "installer\artifacts")).TrimEnd([char[]]@(92, 47)) + [IO.Path]::DirectorySeparatorChar
  if (-not $resolvedCandidate.StartsWith($artifactsRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Candidate output must stay under '$artifactsRoot'."
  }
  if (Test-Path -LiteralPath $resolvedCandidate) {
    throw "Candidate output already exists: $resolvedCandidate"
  }
  New-Item -ItemType Directory -Path $resolvedCandidate -Force | Out-Null
  $candidateOutput = $resolvedCandidate
  $buildOutput = $candidateOutput.Substring($root.Length).TrimStart([char[]]@(92, 47)).Replace("\", "/")
}
$cache = Join-Path $root 'installer\.cache'
$temporary = Join-Path $cache 'tmp'
$electronDist = Join-Path $root 'node_modules\electron\dist'
if (-not (Test-Path -LiteralPath (Join-Path $electronDist 'electron.exe'))) {
  throw 'The local Electron runtime is missing from node_modules/electron/dist; the local-only build will not download it.'
}
New-Item -ItemType Directory -Path $temporary -Force | Out-Null

# Keep Electron Builder downloads and temp renames in the local workspace. This
# is needed on packaged Windows hosts where the profile temp directory is
# redirected and may reject cache moves.
$env:TEMP = $temporary
$env:TMP = $temporary
$env:ELECTRON_BUILDER_CACHE = Join-Path $cache 'electron-builder'
$env:ELECTRON_CACHE = Join-Path $cache 'electron'
$env:DOTNET_CLI_HOME = Join-Path $cache 'dotnet-cli-home'
$env:NUGET_PACKAGES = Join-Path $cache 'nuget-packages'
$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'

function Invoke-BuildTask([string] $Name, [string[]] $Arguments) {
  Write-Host "`n> $Name $($Arguments -join ' ')"
  & npm.cmd @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Build task '$Name' failed with exit code $LASTEXITCODE." }
}

Push-Location $root
try {
  Invoke-BuildTask 'build:browser-bridge' @('run', 'build:browser-bridge')
  Invoke-BuildTask 'build:network-guard' @('run', 'build:network-guard')
  Invoke-BuildTask 'build:supervisor-native' @('run', 'build:supervisor-native')
  Invoke-BuildTask 'verify:branding' @('run', 'verify:branding')
  Invoke-BuildTask 'build-extension' @('run', 'build-extension')
  Invoke-BuildTask 'build:renderer' @('run', 'build:renderer')

  Write-Host "`n> build split-payload Windows candidate"
  & node scripts/windows/build-split-installer.js "--output-dir=$buildOutput"
  if ($LASTEXITCODE -ne 0) { throw "Split installer candidate failed with exit code $LASTEXITCODE." }
  & node scripts/windows/verify-installer-wrapper.js
  if ($LASTEXITCODE -ne 0) { throw "Split installer verification failed with exit code $LASTEXITCODE." }
} finally {
  Pop-Location
}
