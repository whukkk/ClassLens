[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Package,[Parameter(Mandatory=$true)][string]$Installer,[switch]$ExpectRepeatedRepair)
# Run via Windows PowerShell -STA so WScript.Shell COM behaves like the real installer.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$qa=Join-Path $env:TEMP ('ClassLensShortcutQA-'+[guid]::NewGuid().ToString('N'))
$programs=Join-Path $qa 'Programs';$desktop=Join-Path $qa 'Desktop';$start=Join-Path $qa 'StartMenu';$old=Join-Path $programs '0.0.3-fixture'
New-Item -ItemType Directory -Path $programs,$desktop,$start,$old|Out-Null
$oldExe=Join-Path $old 'ClassLens.exe';[IO.File]::WriteAllText($oldExe,'fixture')
$otherExe=Join-Path $qa 'Unrelated.exe';[IO.File]::WriteAllText($otherExe,'different fixture')
$shell=New-Object -ComObject WScript.Shell
$link=Join-Path $desktop '班镜 ClassLens V5.lnk';$otherLink=Join-Path $start '班镜 ClassLens V5.lnk';$fallback=Join-Path $start '班镜 ClassLens V5 - 新版.lnk'
function Set-Link([string]$p,[string]$target,[string]$args){$s=$shell.CreateShortcut($p);$s.TargetPath=$target;$s.Arguments=$args;$s.Save();if([Runtime.InteropServices.Marshal]::IsComObject($s)){[Runtime.InteropServices.Marshal]::FinalReleaseComObject($s)|Out-Null}}
Set-Link $link $oldExe '--classlens-window-qa old-invalid-path'
Set-Link $otherLink $otherExe '--fixture'
$otherHash=(Get-FileHash -LiteralPath $otherLink).Hash
$i=[Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Installer).Path);$binding=[Reflection.BindingFlags]'Public,NonPublic,Static';$install=$i.GetType('Installer',$true).GetMethod('Install',$binding)
function Invoke-Install([string]$source,[string]$prog,[string]$desk,[string]$menu,[Action[string]]$status=[Action[string]]{param($x)}){
 return $install.Invoke($null,[object[]]@([string]$source,[string]$prog,[string]$desk,[string]$menu,[Action[string]]$status))
}
$r1=Invoke-Install $Package $programs $desktop $start
$lnk=$shell.CreateShortcut($link)
if($lnk.TargetPath -ne $r1.executable -or $lnk.Arguments){throw 'Owned shortcut still contains stale startup arguments'}
if((Get-FileHash -LiteralPath $otherLink).Hash -ne $otherHash -or !(Test-Path -LiteralPath $fallback)){throw 'Unrelated shortcut collision was overwritten or safe fallback not created'}
'PASS: owned shortcut updated and stale arguments cleared; unrelated shortcut preserved and fallback created'
$ownedRoot=[IO.Path]::GetFullPath($r1.target)
if(!$ownedRoot.StartsWith([IO.Path]::GetFullPath($programs)+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected target escaped fixture'}
$unexpected=Join-Path $ownedRoot 'server\not-in-manifest.cjs'
[IO.File]::WriteAllText($unexpected,'// fixture');[IO.File]::SetAttributes($unexpected,[IO.FileAttributes]::Hidden)
$r2=Invoke-Install $Package $programs $desktop $start
if($r2.target -eq $r1.target -or !(Test-Path -LiteralPath $unexpected) -or (Test-Path -LiteralPath (Join-Path $r2.target 'server\not-in-manifest.cjs'))){throw 'Corrupted target was reused or original was erased'}
'PASS: corrupt hidden-module installation retained unchanged; clean repair target created'
$r3=Invoke-Install $Package $programs $desktop $start
if($ExpectRepeatedRepair){if($r3.target -eq $r2.target){throw 'Baseline unexpectedly reused repair'};'REPRODUCED: repeated install created another full repair directory';return}
if($r3.target -ne $r2.target){throw 'Repeated same-package install generated another full repair copy'}
'PASS: repeated same-package install reuses previously verified repair'
Set-Link $fallback $otherExe '--second-fixture'
$secondHash=(Get-FileHash -LiteralPath $fallback).Hash
$r4=Invoke-Install $Package $programs $desktop $start
if($r4.warnings.Count -ne 1 -or $r4.shortcuts.Count -ne 1 -or (Get-FileHash -LiteralPath $otherLink).Hash -ne $otherHash -or (Get-FileHash -LiteralPath $fallback).Hash -ne $secondHash){throw 'Both unrelated shortcut collisions not preserved'}
'PASS: two unrelated same-name shortcuts preserved; installer reports failure to create only that shortcut'
$desk2=Join-Path $qa 'Desktop2';$junctionTarget=Join-Path $qa 'JunctionTarget'
New-Item -ItemType Directory -Path $desk2,$junctionTarget|Out-Null
$sentinel=Join-Path $junctionTarget 'sentinel.txt';[IO.File]::WriteAllText($sentinel,'fixture')
$primary2=Join-Path $desk2 '班镜 ClassLens V5.lnk';New-Item -ItemType Junction -Path $primary2 -Target $junctionTarget|Out-Null
$r5=Invoke-Install $Package $programs $desk2 $start
if((Get-Item -LiteralPath $primary2 -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){
 if((Get-Content -LiteralPath $sentinel -Raw) -ne 'fixture' -or !(Test-Path -LiteralPath (Join-Path $desk2 '班镜 ClassLens V5 - 新版.lnk'))){throw 'Linked shortcut collision damaged or did not fall back'}
}else{throw 'Fixture junction missing'}
'PASS: linked directory at shortcut name untouched, fallback used'
$clone=Join-Path $qa 'copy';Copy-Item -LiteralPath $Package -Destination $clone -Recurse
$manifest=Join-Path $clone 'SHA256SUMS.txt';$beforeHash=(Get-FileHash -LiteralPath $manifest).Hash
$script:changed=$false
$callback=[Action[string]]{param($m)if(!$script:changed -and $m.StartsWith('正在安装文件')){
 $rows=[string[]]@(Get-Content -LiteralPath $manifest -Encoding UTF8);[Array]::Reverse($rows)
 [IO.File]::WriteAllLines($manifest,$rows,[Text.UTF8Encoding]::new($false));$script:changed=$true
}}
$programs2=Join-Path $qa 'RacePrograms';New-Item -ItemType Directory -Path $programs2|Out-Null
$rejected=$false
try{Invoke-Install $clone $programs2 $desktop $start $callback|Out-Null}catch{$rejected=$_.Exception.InnerException.Message -match '校验清单发生变化'}
if(!$script:changed -or (Get-FileHash -LiteralPath $manifest).Hash -eq $beforeHash -or !$rejected -or (Get-ChildItem -LiteralPath $programs2 -Force|Measure-Object).Count){throw 'Concurrent manifest change was not safely rejected and cleaned'}
'PASS: valid but changed manifest during copying rejected; no partially published or staging folder remains'

