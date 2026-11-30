$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$msvcRoot='C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC'
$msvc=Get-ChildItem $msvcRoot -Directory|Sort-Object Name|Select-Object -Last 1
if(!$msvc){throw 'The MSVC toolchain is missing.'}
$cl=Join-Path $msvc.FullName 'bin\Hostx64\x64\cl.exe'
if(!(Test-Path $cl)){throw 'The x64 MSVC compiler is missing.'}
$sdkRoot='C:\Program Files (x86)\Windows Kits\10'
$sdk=Get-ChildItem (Join-Path $sdkRoot 'Include') -Directory|Sort-Object Name|Select-Object -Last 1
if(!$sdk){throw 'The Windows SDK is missing.'}
$libRoot=Join-Path $sdkRoot ('Lib\'+$sdk.Name)
$env:INCLUDE=($msvc.FullName+'\include;'+$sdk.FullName+'\um;'+$sdk.FullName+'\shared;'+$sdk.FullName+'\ucrt;'+$sdk.FullName+'\winrt')
$env:LIB=($msvc.FullName+'\lib\x64;'+$libRoot+'\um\x64;'+$libRoot+'\ucrt\x64')
$env:PATH=(Split-Path $cl)+';'+$env:PATH
$bin=Join-Path $root 'bin';New-Item -ItemType Directory $bin -Force|Out-Null
$source=Join-Path $PSScriptRoot 'NetworkGuard.cpp'
$out=Join-Path $bin 'Downbound.NetworkGuard.exe'
& $cl /nologo /std:c++20 /EHsc /O2 /W4 /MT /DUNICODE /D_UNICODE $source "/link" "/out:$out" fwpuclnt.lib iphlpapi.lib shell32.lib ole32.lib advapi32.lib
if($LASTEXITCODE -ne 0){throw "WFP helper build failed with exit code $LASTEXITCODE."}
if(!(Test-Path $out)){throw 'WFP helper executable was not created.'}
& $out --list
if($LASTEXITCODE -ne 0){throw 'WFP helper adapter enumeration failed.'}
(Get-Item $out).VersionInfo|Select-Object FileDescription,ProductName,FileVersion|Format-List