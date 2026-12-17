[CmdletBinding()]
param([string]$Compiler=$env:DOWNBOUND_SUPERVISOR_CXX)
$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (!$Compiler) {
  $command=Get-Command g++.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (!$command) { throw 'Set DOWNBOUND_SUPERVISOR_CXX to an installed MinGW-w64 x64 g++.exe compiler.' }
  $Compiler=$command.Source
}
$compilerPath=(Resolve-Path -LiteralPath $Compiler).Path
$target=(& $compilerPath -dumpmachine).Trim()
if ($LASTEXITCODE -ne 0 -or $target -notin @('x86_64-w64-mingw32','x86_64-w64-windows-gnu')) { throw 'The supervisor requires an x64 MinGW-w64 or LLVM-MinGW compiler.' }
$oldPath=$env:PATH
try {
  $env:PATH=(Split-Path $compilerPath)+';'+$oldPath
  & $compilerPath -std=c++20 -O2 -municode -static -Wall -Wextra -Werror -Wno-misleading-indentation (Join-Path $PSScriptRoot 'SupervisorNative.cpp') -o (Join-Path $root 'bin/Downbound.Supervisor.exe') -lbcrypt -ladvapi32 -lshell32 -luser32 -lcrypt32
  if($LASTEXITCODE -ne 0){throw 'Supervisor native build failed.'}
} finally {$env:PATH=$oldPath}
