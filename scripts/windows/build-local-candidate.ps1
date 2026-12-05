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
  $rawOutput = Join-Path $resolvedCandidate "raw"
  $buildOutput = $rawOutput.Substring($root.Length).TrimStart([char[]]@(92, 47)).Replace("\", "/")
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

$priorCandidateOutput = $env:DOWNBOUND_CANDIDATE_DIRECTORY
Remove-Item Env:DOWNBOUND_CANDIDATE_DIRECTORY -ErrorAction SilentlyContinue
Push-Location $root
try {
  Invoke-BuildTask 'build:browser-bridge' @('run', 'build:browser-bridge')
  Invoke-BuildTask 'build:network-guard' @('run', 'build:network-guard')
  Invoke-BuildTask 'verify:branding' @('run', 'verify:branding')
  Invoke-BuildTask 'build-extension' @('run', 'build-extension')
  Invoke-BuildTask 'build:renderer' @('run', 'build:renderer')
  Invoke-BuildTask 'build:setup-ui' @('run', 'build:setup-ui')

  Write-Host "`n> electron-builder (local candidate output)"
  # Level 5 reduces extraction time with a small size trade-off. Scope to this local candidate only.
  $priorCompressionLevel = $env:ELECTRON_BUILDER_COMPRESSION_LEVEL
  try {
    $env:ELECTRON_BUILDER_COMPRESSION_LEVEL = '5'
    & node scripts/windows/build-nsis.js `
    "--config.directories.output=$buildOutput" "--config.electronDist=$electronDist"
    if ($LASTEXITCODE -ne 0) { throw "electron-builder failed with exit code $LASTEXITCODE." }
  } finally {
    $env:ELECTRON_BUILDER_COMPRESSION_LEVEL = $priorCompressionLevel
  }

  Write-Host "`n> wrap-installer-candidate"
  if ($candidateOutput) { $env:DOWNBOUND_CANDIDATE_DIRECTORY = $candidateOutput }
  & node scripts/windows/wrap-installer-candidate.js
  if ($LASTEXITCODE -ne 0) { throw "Candidate wrapper failed with exit code $LASTEXITCODE." }
} finally {
  if ($null -ne $priorCandidateOutput) {
    $env:DOWNBOUND_CANDIDATE_DIRECTORY = $priorCandidateOutput
  } else {
    Remove-Item Env:DOWNBOUND_CANDIDATE_DIRECTORY -ErrorAction SilentlyContinue
  }
  Pop-Location
}
