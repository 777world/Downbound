$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
# Discover the installed Visual Studio edition and toolset rather than assuming BuildTools.
$vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if(!(Test-Path -LiteralPath $vswhere)){throw 'Visual Studio Installer (vswhere) is required.'}
$vsPath=(& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1)
if($LASTEXITCODE -ne 0 -or !$vsPath){
    # Component registration may be incomplete after servicing. Discover only
    # registered Visual Studio installations, then validate real x64 tools.
    $vsPath=(& $vswhere -latest -products '*' -property installationPath | Select-Object -First 1)
    if($LASTEXITCODE -ne 0 -or !$vsPath){throw 'No registered Visual Studio installation was found.'}
}
$msvcRoot=Join-Path $vsPath 'VC\Tools\MSVC'
if(!(Test-Path -LiteralPath $msvcRoot -PathType Container)){throw 'The registered installation has no MSVC toolset.'}
$msvc=Get-ChildItem -LiteralPath $msvcRoot -Directory | Where-Object {
    (Test-Path -LiteralPath (Join-Path $_.FullName 'bin\Hostx64\x64\cl.exe')) -and
    (Test-Path -LiteralPath (Join-Path $_.FullName 'lib\x64'))
} | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if(!$msvc){throw 'The x64 MSVC compiler and libraries are missing.'}
$cl=Join-Path $msvc.FullName 'bin\Hostx64\x64\cl.exe'
$sdkRoot=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10'
$sdk=Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'Include') -Directory | Where-Object {
    $libs=Join-Path $sdkRoot ('Lib\'+$_.Name)
    (Test-Path -LiteralPath (Join-Path $_.FullName 'um\fwpmu.h')) -and
    (Test-Path -LiteralPath (Join-Path $libs 'um\x64\fwpuclnt.lib')) -and
    (Test-Path -LiteralPath (Join-Path $libs 'ucrt\x64\ucrt.lib'))
} | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if(!$sdk){throw 'A complete Windows SDK with x64 libraries is required.'}
$libRoot=Join-Path $sdkRoot ('Lib\'+$sdk.Name)
$env:INCLUDE=($msvc.FullName+'\include;'+$sdk.FullName+'\um;'+$sdk.FullName+'\shared;'+$sdk.FullName+'\ucrt;'+$sdk.FullName+'\winrt')
$env:LIB=($msvc.FullName+'\lib\x64;'+$libRoot+'\um\x64;'+$libRoot+'\ucrt\x64')
$env:PATH=(Split-Path $cl)+';'+$env:PATH
$bin=Join-Path $root 'bin';New-Item -ItemType Directory $bin -Force|Out-Null
$source=Join-Path $PSScriptRoot 'NetworkGuard.cpp'
$out=Join-Path $bin 'Downbound.NetworkGuard.exe'
& $cl /nologo /std:c++20 /EHsc /O2 /W4 /MT /DUNICODE /D_UNICODE $source "/Fo:$bin\NetworkGuard.obj" "/link" "/out:$out" fwpuclnt.lib iphlpapi.lib shell32.lib ole32.lib advapi32.lib
if($LASTEXITCODE -ne 0){throw "WFP helper build failed with exit code $LASTEXITCODE."}
if(!(Test-Path $out)){throw 'WFP helper executable was not created.'}
& $out --list
if($LASTEXITCODE -ne 0){throw 'WFP helper adapter enumeration failed.'}
(Get-Item $out).VersionInfo|Select-Object FileDescription,ProductName,FileVersion|Format-List