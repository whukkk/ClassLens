[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$dist=Join-Path $PSScriptRoot 'dist'
$portable=Join-Path $dist 'portable'
$zip=Join-Path $dist 'ClassLens-v0.0.5-Windows-x64.zip'
$reports=@('客户使用手册.md','部署与维护说明.md','模型接入与配置说明.md','验收报告.md','功能真实性审计.md','权限体系与升级指南.md','权限升级验收报告.md')
$testedManifest=Join-Path $PSScriptRoot 'evidence\native-tested-package-manifest.txt'
if(!(Test-Path -LiteralPath $testedManifest)){throw 'Native-tested manifest missing. Run Build-Windows/Test-Windows first.'}
& (Join-Path $PSScriptRoot 'Verify-Package.ps1') -PackageRoot $portable
if((Get-FileHash -LiteralPath (Join-Path $portable 'SHA256SUMS.txt')).Hash -ne (Get-FileHash -LiteralPath $testedManifest).Hash){throw 'The portable currently on disk differs from the native-tested manifest.'}
foreach($sub in @('public','server','desktop','packaging')){
 foreach($file in Get-ChildItem -LiteralPath (Join-Path $portable $sub) -Recurse -File){
   $relative=$file.FullName.Substring($portable.Length+1)
   $src=Join-Path $root $relative
   if(!(Test-Path -LiteralPath $src) -or (Get-FileHash -LiteralPath $src).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash){throw "Runtime/source changed since native test: $relative"}
 }
}
foreach($name in $reports){if(!(Test-Path -LiteralPath (Join-Path $root "docs\$name") -PathType Leaf)){throw "Required delivery document missing: $name"}}
$tag=[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8)
$stage=Join-Path $dist ('stage-final-'+$tag)
Copy-Item -LiteralPath $portable -Destination $stage -Recurse
foreach($name in $reports){Copy-Item -LiteralPath (Join-Path $root "docs\$name") -Destination (Join-Path $stage "docs\$name") -Force}
$manifest=Get-ChildItem -LiteralPath $stage -Recurse -File|Where-Object {$_.FullName -ne (Join-Path $stage 'SHA256SUMS.txt')}|Sort-Object FullName|ForEach-Object{
 $rel=$_.FullName.Substring($stage.Length+1).Replace('\','/')
 "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $rel"
}
$manifest|Set-Content -LiteralPath (Join-Path $stage 'SHA256SUMS.txt') -Encoding UTF8
$old=@{};foreach($line in Get-Content -LiteralPath $testedManifest -Encoding UTF8){if($line -match '^([a-fA-F0-9]{64})  (.+)$'){$old[$Matches[2]]=$Matches[1]}}
$new=@{};foreach($line in $manifest){if($line -match '^([a-fA-F0-9]{64})  (.+)$'){$new[$Matches[2]]=$Matches[1]}}
$changed=@();foreach($name in @(@($old.Keys)+@($new.Keys)|Sort-Object -Unique)){if($old[$name] -ne $new[$name]){$changed+=$name;if($name -notmatch '^docs/'){throw "Non-document payload changed: $name"}}}
& (Join-Path $PSScriptRoot 'Verify-Package.ps1') -PackageRoot $stage
$zipTmp=Join-Path $dist ('ClassLens-final-'+$tag+'.zip.tmp')
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($stage,$zipTmp,[IO.Compression.CompressionLevel]::Optimal,$false)
Move-Item -LiteralPath $portable -Destination (Join-Path $dist ('portable-previous-'+$tag))
Move-Item -LiteralPath $zip -Destination (Join-Path $dist ('ClassLens-previous-'+$tag+'.zip'))
Move-Item -LiteralPath $stage -Destination $portable
Move-Item -LiteralPath $zipTmp -Destination $zip
$final=@{
 packageSHA256=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
 packageBytes=(Get-Item -LiteralPath $zip).Length
 packageFileCount=$new.Count
 runtimePayloadMatchesNativeTest=$true
 modifiedDocs=$changed
 nativeTestManifestSHA256=(Get-FileHash -LiteralPath $testedManifest -Algorithm SHA256).Hash
 launcherSHA256=(Get-FileHash -LiteralPath (Join-Path $portable 'ClassLens.exe') -Algorithm SHA256).Hash
 unsignedLauncher=((Get-AuthenticodeSignature -LiteralPath (Join-Path $portable 'ClassLens.exe')).Status -eq 'NotSigned')
}
$final|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $PSScriptRoot 'evidence\final-package.json') -Encoding UTF8
$final|ConvertTo-Json -Depth 4
