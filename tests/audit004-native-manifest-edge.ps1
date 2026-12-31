[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Package,[Parameter(Mandatory=$true)][string]$Launcher,[Parameter(Mandatory=$true)][string]$Installer,[Parameter(Mandatory=$true)][string]$VerifyScript)
$ErrorActionPreference='Stop'
$base=(Resolve-Path -LiteralPath $Package).Path
$binding=[Reflection.BindingFlags]'Public,NonPublic,Static'
$i=[Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Installer).Path)
$l=[Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Launcher).Path)
$iv=$i.GetType('Installer',$true).GetMethod('Verify',$binding)
$lv=$l.GetType('Boot',$true).GetMethod('VerifyPackage',$binding)
$qa=Join-Path $env:TEMP ('ClassLensManifestQA-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $qa|Out-Null
$clone=Join-Path $qa 'package'
Copy-Item -LiteralPath $base -Destination $clone -Recurse
$manifest=Join-Path $clone 'SHA256SUMS.txt'
$original=[IO.File]::ReadAllBytes($manifest);$lines=@(Get-Content -LiteralPath $manifest -Encoding UTF8)
function Verify-All([string]$root,[bool]$expected,[bool]$launcherExpected=$expected){
 $iOK=$true;$lOK=$true;$sOK=$true
 try{$iv.Invoke($null,[object[]]@([string]$root,$null))|Out-Null}catch{$iOK=$false}
 try{$lv.Invoke($null,[object[]]@([string]$root))}catch{$lOK=$false}
 try{& $VerifyScript -PackageRoot $root|Out-Null}catch{$sOK=$false}
 if($iOK -ne $expected -or $sOK -ne $expected -or $lOK -ne $launcherExpected){
   throw "Verifier disagreement: Installer=$iOK Launcher=$lOK PS=$sOK expected=$expected launcherExpected=$launcherExpected"
 }
}
Verify-All $clone $true
'PASS: clean previous release accepted by all three validators'
$file=Join-Path $clone 'server\hidden-unlisted-fixture.cjs';[IO.File]::WriteAllText($file,'// fixture');[IO.File]::SetAttributes($file,[IO.FileAttributes]::Hidden)
try{Verify-All $clone $false;'PASS: all three validators reject hidden runtime file'}
finally{[IO.File]::SetAttributes($file,[IO.FileAttributes]::Normal);Remove-Item -LiteralPath $file}
$folder=Join-Path $clone 'unexpected-fixture-folder';New-Item -ItemType Directory -Path $folder|Out-Null
try{Verify-All $clone $false $true;'PASS: full-inventory installer/checker reject unexpected empty directory; runtime-only launcher intentionally ignores top-level folder'}
finally{Remove-Item -LiteralPath $folder}
$line=($lines|Where-Object {$_ -match '  server/server\.cjs$'});$hash=$line.Substring(0,64)
foreach($alias in @('server//server.cjs','server\server.cjs','SERVER/SERVER.CJS','server/server.cjs.','server/server.cjs ','server/../server/server.cjs','server/CON','server/COM¹.txt','server/server.cjs:alternate')){
 try{
  [IO.File]::WriteAllLines($manifest,[string[]]($lines+@($hash+'  '+$alias)),[Text.UTF8Encoding]::new($false))
  Verify-All $clone $false
  "PASS: all three validators reject alias/invalid manifest entry $alias"
 }finally{[IO.File]::WriteAllBytes($manifest,$original)}
}
# Same manifest with a critical file omitted and physically missing.
$file=Join-Path $clone 'server\report-ooxml.cjs';$bytes=[IO.File]::ReadAllBytes($file)
try{
 [IO.File]::WriteAllLines($manifest,[string[]]($lines|Where-Object {$_ -notmatch 'server/report-ooxml\.cjs$'}),[Text.UTF8Encoding]::new($false));Remove-Item -LiteralPath $file
 Verify-All $clone $false
 'PASS: all three validators reject jointly omitted critical file and manifest entry'
}finally{[IO.File]::WriteAllBytes($file,$bytes);[IO.File]::WriteAllBytes($manifest,$original)}
$zero=Join-Path $clone 'public\\auth-ui.css';$bytes=[IO.File]::ReadAllBytes($zero)
try{
 [IO.File]::WriteAllBytes($zero,[byte[]]@());$hash=(Get-FileHash -LiteralPath $zero).Hash.ToLowerInvariant()
 [IO.File]::WriteAllLines($manifest,[string[]]@($lines|ForEach-Object {if($_ -match '  public/auth-ui\.css$'){$hash+'  public/auth-ui.css'}else{$_}}),[Text.UTF8Encoding]::new($false))
 Verify-All $clone $false
 'PASS: all three validators reject zero-length critical file even with matching empty-file hash'
}finally{[IO.File]::WriteAllBytes($zero,$bytes);[IO.File]::WriteAllBytes($manifest,$original)}
$empty=Join-Path $qa 'empty';New-Item -ItemType Directory -Path $empty|Out-Null;[IO.File]::WriteAllText((Join-Path $empty 'SHA256SUMS.txt'),'')
Verify-All $empty $false
'PASS: all three validators reject empty decoy package with empty manifest'
Verify-All $clone $true
'PASS: clean restored fixture remains valid'

