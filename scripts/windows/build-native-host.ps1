$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $compiler)) { throw '.NET Framework C# compiler is required to build the native-host launcher.' }
New-Item (Join-Path $root 'bin') -ItemType Directory -Force | Out-Null
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.+-]+)?$') {
    throw 'Invalid package version for the Downbound Browser Bridge.'
}
$fileVersion = "$($Matches[1]).0"
$metadata = [IO.Path]::Combine([IO.Path]::GetTempPath(), "Downbound-BrowserBridge-$([guid]::NewGuid()).cs")
try {
    @"
using System.Reflection;
[assembly: AssemblyTitle("Downbound Browser Bridge")]
[assembly: AssemblyDescription("Connects the Downbound browser extension to the desktop app")]
[assembly: AssemblyProduct("Downbound")]
[assembly: AssemblyCompany("Downbound Team")]
[assembly: AssemblyVersion("$fileVersion")]
[assembly: AssemblyFileVersion("$fileVersion")]
[assembly: AssemblyInformationalVersion("$version")]
"@ | Set-Content -LiteralPath $metadata -Encoding UTF8
    & $compiler /nologo /target:exe /platform:anycpu /optimize+ /reference:System.Web.Extensions.dll "/win32icon:$root\assets\icon.ico" "/out:$root\bin\Downbound.NativeHost.exe" "$PSScriptRoot\NativeHost.cs" $metadata
    if ($LASTEXITCODE -ne 0) { throw 'Downbound Browser Bridge compilation failed.' }
    & $compiler /nologo /target:exe /platform:anycpu /optimize+ "/out:$root\bin\Downbound.SparseFile.exe" "$PSScriptRoot\SparseFileHelper.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Downbound sparse-file helper compilation failed.' }
    $identity = (Get-Item -LiteralPath (Join-Path $root 'bin/Downbound.NativeHost.exe')).VersionInfo
    if ($identity.FileDescription -ne 'Downbound Browser Bridge' -or
        $identity.ProductName -ne 'Downbound' -or
        $identity.CompanyName -ne 'Downbound Team' -or
        $identity.ProductVersion -ne $version) {
        throw 'Downbound Browser Bridge executable metadata did not match the app.'
    }
} finally {
    Remove-Item -LiteralPath $metadata -Force -ErrorAction SilentlyContinue
}
