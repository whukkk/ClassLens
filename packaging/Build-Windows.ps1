[CmdletBinding()]
param([string]$NodeExe=(Join-Path $env:ProgramFiles 'nodejs\node.exe'),[string]$SdkDir,[string]$OutputDirectory)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$cache=Join-Path $PSScriptRoot 'build-cache'
$dist=if($OutputDirectory){[IO.Path]::GetFullPath($OutputDirectory)}else{Join-Path $PSScriptRoot 'dist'}
$stage=Join-Path $dist ('stage-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $cache,$dist,$stage -Force|Out-Null
function Require-Hash([string]$file,[string]$expected){
 if(!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected){throw "SHA256 verification failed: $file"}
}
function Copy-Tree([string]$sub,[string[]]$ext){
 $src=Join-Path $root $sub
 $dest=Join-Path $stage $sub
 New-Item -ItemType Directory -Path $dest -Force|Out-Null
 Get-ChildItem -LiteralPath $src -Recurse -File|ForEach-Object{
   $rel=$_.FullName.Substring($src.Length+1)
   if($rel -match '(^|[\\/])(\.git|node_modules|fixtures|tests|cache|data|logs|secrets|dist)([\\/]|$)' -or $_.Name -match '[.-](test|spec|mock|fixture|smoke)\.' -or $_.Name.StartsWith('.') -or $ext -notcontains $_.Extension){return}
   if($_.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Refusing linked file: $rel"}
   $dst=Join-Path $dest $rel
   New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force|Out-Null
   Copy-Item -LiteralPath $_.FullName -Destination $dst
 }
}
if(!(Test-Path -LiteralPath $NodeExe) -and (Test-Path -LiteralPath (Join-Path $root 'runtime\node.exe'))){$NodeExe=Join-Path $root 'runtime\node.exe'}
if(!(Test-Path -LiteralPath $NodeExe)){
 $NodeExe=Join-Path $cache 'node.exe'
if(!(Test-Path -LiteralPath $NodeExe)){Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/v22.22.0/win-x64/node.exe' -OutFile $NodeExe -TimeoutSec 180}
}
Require-Hash $NodeExe 'BAE898ADD4643FCF890A83AD8AE56E20DCE7E781CAB161A53991CEBA70C99FFB'
$version=(& $NodeExe -p 'process.version+String.fromCharCode(32)+process.arch')
if($LASTEXITCODE -or $version -ne 'v22.22.0 x64'){throw "Unexpected Node runtime: $version"}
& $NodeExe -e "const { DatabaseSync }=require('node:sqlite'); const d=new DatabaseSync(':memory:'); d.exec('CREATE TABLE t(x)'); d.close();"
if($LASTEXITCODE){throw 'Node SQLite is not usable'}
$licenses=Join-Path $PSScriptRoot 'licenses'
New-Item -ItemType Directory -Path $licenses -Force|Out-Null
$license=Join-Path $licenses 'Node-v22.22.0-LICENSE.txt'
if(!(Test-Path -LiteralPath $license)){Invoke-WebRequest -UseBasicParsing -Uri 'https://nodejs.org/dist/v22.22.0/LICENSE' -OutFile $license -TimeoutSec 90}
Require-Hash $license 'E991D81497A85BB24FC6BFFAE0A3637A6ACCD6C6BC5CE1F2C5698BD555CF9D49'
$bootstrapper=Join-Path $cache 'MicrosoftEdgeWebview2Setup.exe'
if(!(Test-Path -LiteralPath $bootstrapper)){Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper -TimeoutSec 120}
$sig=Get-AuthenticodeSignature -LiteralPath $bootstrapper
if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation(?:,|$)'){throw 'Microsoft WebView2 bootstrapper signature verification failed'}
$buildArgs=@{OutputPath=(Join-Path $stage 'ClassLens.exe')}
if($SdkDir){$buildArgs.SdkDir=$SdkDir}
& (Join-Path $root 'desktop\build.ps1') @buildArgs
& (Join-Path $root 'desktop\build-installer.ps1') -OutputPath (Join-Path $stage '安装班镜.exe')
Copy-Tree 'server' @('.cjs','.mjs','.js','.sql')
Copy-Tree 'public' @('.html','.js','.css','.svg','.png','.jpg','.jpeg','.gif','.webp','.ico','.woff','.woff2','.ttf')
Copy-Tree 'desktop' @('.ico','.png')
foreach($name in @('server\server.cjs','server\schema.sql','server\auth.cjs','server\preferences.cjs','server\ai.cjs','server\ai-office.cjs','server\ai-tools.cjs','server\business.cjs','server\business-legacy.cjs','server\business-store.cjs','server\database.cjs','server\report-ooxml.cjs','public\index.html','public\business-ui.js','public\ai-ui.js','public\ai-ui.css','public\auth-ui.css','public\auth-campus.svg','public\classlens-glass.css','public\classlens-glass.js','public\grade-glass.css','public\legacy-content-cards.css','ClassLens.exe','安装班镜.exe')){ $required=Join-Path $stage $name;if(!(Test-Path -LiteralPath $required -PathType Leaf) -or (Get-Item -LiteralPath $required).Length -eq 0){throw "Missing or empty required file: $name"}}
foreach($js in Get-ChildItem -LiteralPath (Join-Path $stage 'server') -File -Recurse|Where-Object {$_.Extension -in '.cjs','.mjs','.js'}){
 & $NodeExe --check $js.FullName
 if($LASTEXITCODE){throw "JavaScript syntax check failed: $($js.Name)"}
}
foreach($dir in @('runtime','licenses','prerequisites','packaging')){New-Item -ItemType Directory -Path (Join-Path $stage $dir) -Force|Out-Null}
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $stage 'runtime\node.exe')
Copy-Item -LiteralPath $bootstrapper -Destination (Join-Path $stage 'prerequisites\MicrosoftEdgeWebview2Setup.exe')
foreach($name in @('runtime\node.exe','prerequisites\MicrosoftEdgeWebview2Setup.exe')){ $file=Get-Item -LiteralPath (Join-Path $stage $name);if($file.Length -eq 0){throw "Empty required file: $name"} }
foreach($name in @('Node-v22.22.0-LICENSE.txt','WebView2-SDK-LICENSE.txt','WebView2-SDK-NOTICE.txt')){Copy-Item -LiteralPath (Join-Path $licenses $name) -Destination (Join-Path $stage 'licenses')}
foreach($name in @('Verify-Package.ps1','Windows-运行说明.txt')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $stage 'packaging')}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Windows-运行说明.txt') -Destination (Join-Path $stage '开始使用.txt')
# Include approved customer docs only; development QA report and synthetic fixtures remain in source checkout.
foreach($name in @('用户手册.md','部署与维护说明.md','模型接入与配置说明.md','客户使用手册.md','部署维护说明.md','模型配置说明.md','USER_GUIDE.md','DEPLOYMENT.md','MODEL_CONFIGURATION.md','验收报告.md','功能真实性审计.md','权限体系与升级指南.md','权限升级验收报告.md','界面升级说明.md','后端完善与使用说明.md','新手使用手册.md')){
 $src=Join-Path $root "docs\$name"
 if(Test-Path -LiteralPath $src -PathType Leaf){New-Item -ItemType Directory -Path (Join-Path $stage 'docs') -Force|Out-Null; Copy-Item -LiteralPath $src -Destination (Join-Path $stage 'docs')}
}
@{product='ClassLens';version='0.0.6';architecture='Windows x64';runtime='Node.js v22.22.0';entry='ClassLens.exe';installer='安装班镜.exe';distribution='per-user installer and portable';builtUtc=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $stage 'package-info.json') -Encoding UTF8
$manifest=Get-ChildItem -LiteralPath $stage -Recurse -File|Sort-Object FullName|ForEach-Object{
 $rel=$_.FullName.Substring($stage.Length+1).Replace('\','/')
 "$( (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $rel"
}
$manifest|Set-Content -LiteralPath (Join-Path $stage 'SHA256SUMS.txt') -Encoding UTF8
& (Join-Path $PSScriptRoot 'Verify-Package.ps1') -PackageRoot $stage
$portable=Join-Path $dist 'portable'
$zipPath=Join-Path $dist 'ClassLens-v0.0.6-Windows-x64.zip'
$tag=[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipTmp=Join-Path $dist ('ClassLens-'+$tag+'.zip.tmp')
[IO.Compression.ZipFile]::CreateFromDirectory($stage,$zipTmp,[IO.Compression.CompressionLevel]::Optimal,$false)
if(Test-Path -LiteralPath $portable){
 $resolved=(Resolve-Path -LiteralPath $portable).Path
 if($resolved -ne [IO.Path]::GetFullPath($portable) -or !(Test-Path -LiteralPath (Join-Path $portable 'package-info.json'))){throw 'Existing portable folder not recognized; preserving it'}
 Move-Item -LiteralPath $portable -Destination (Join-Path $dist ('portable-previous-'+$tag))
}
if(Test-Path -LiteralPath $zipPath){Move-Item -LiteralPath $zipPath -Destination (Join-Path $dist ('ClassLens-previous-'+$tag+'.zip'))}
Move-Item -LiteralPath $stage -Destination $portable
Move-Item -LiteralPath $zipTmp -Destination $zipPath
Get-Item -LiteralPath $zipPath|Select-Object FullName,Length
Get-FileHash -LiteralPath $zipPath -Algorithm SHA256


