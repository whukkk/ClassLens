[CmdletBinding()]
param([string]$SdkDir,[string]$OutputPath)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$build=Join-Path $root 'packaging\build-cache'
New-Item -ItemType Directory -Path $build -Force|Out-Null
$version='1.0.4402.50'
$expectedPackage='CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
$checks=[ordered]@{
 'lib/net462/Microsoft.Web.WebView2.Core.dll'='E0D7CE1A7CD11F5BA3CA15986EEF8FEE405B40B72AA69D0FA98030BAA910B9E7'
 'runtimes/win-x64/native/WebView2Loader.dll'='AAB9CEDC175F7C4173A864E4D8B5708CCDE7A2BD5FD07EA7365E85944E6AAFF3'
 'LICENSE.txt'='0AF8F1B807512AAE39C2AC1AA4D0CAE65CABECB6FD554B8439A5162A0D6ECA55'
 'NOTICE.txt'='106423785C5B7EBA0A8E61D1837F2132E9C828E20AD530F565D981C1DF60DD90'
}
if(!$SdkDir){
 $known=Join-Path $env:LOCALAPPDATA "DesktopGlassBuild\WebView2\$version"
 if(Test-Path -LiteralPath $known){$SdkDir=$known}
}
if(!$SdkDir){
 $SdkDir=Join-Path $build "webview2-$version"
 $nupkg=Join-Path $build "microsoft.web.webview2.$version.nupkg"
 if(!(Test-Path -LiteralPath $nupkg)){
   Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $nupkg -TimeoutSec 90
 }
 if((Get-FileHash -LiteralPath $nupkg -Algorithm SHA256).Hash -ne $expectedPackage){throw 'Microsoft.Web.WebView2 package hash mismatch'}
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $zip=[IO.Compression.ZipFile]::OpenRead($nupkg)
 try{foreach($file in $checks.Keys){$dest=Join-Path $SdkDir $file;New-Item -ItemType Directory -Path (Split-Path -Parent $dest) -Force|Out-Null;if(!(Test-Path -LiteralPath $dest)){[IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($file),$dest)}}}finally{$zip.Dispose()}
}
$SdkDir=(Resolve-Path -LiteralPath $SdkDir).Path
foreach($file in $checks.Keys){$path=Join-Path $SdkDir $file;if(!(Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $checks[$file]){throw "WebView2 SDK verification failed: $file"}}
$fx="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$csc=Join-Path $fx 'csc.exe';if(!(Test-Path -LiteralPath $csc)){throw '64-bit .NET Framework compiler not available'}
if(!$OutputPath){$OutputPath=Join-Path $build 'ClassLens.exe'}
$exe=[IO.Path]::GetFullPath($OutputPath)
New-Item -ItemType Directory -Path (Split-Path -Parent $exe) -Force|Out-Null
$core=Join-Path $SdkDir 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$loader=Join-Path $SdkDir 'runtimes\win-x64\native\WebView2Loader.dll'
$compilerArgs=@('/nologo','/target:winexe','/platform:x64','/codepage:65001','/optimize+',"/out:$exe","/win32icon:$(Join-Path $PSScriptRoot 'icon.ico')","/reference:$core","/reference:$fx\System.dll","/reference:$fx\System.Core.dll","/reference:$fx\System.Windows.Forms.dll","/reference:$fx\System.Drawing.dll","/reference:$fx\System.Web.Extensions.dll","/resource:$core,sdk.core","/resource:$loader,sdk.loader","/resource:$(Join-Path $PSScriptRoot 'icon.png'),app.png","/resource:$(Join-Path $PSScriptRoot 'icon.ico'),app.ico","/resource:$(Join-Path $SdkDir 'LICENSE.txt'),sdk.license","/resource:$(Join-Path $SdkDir 'NOTICE.txt'),sdk.notice", (Join-Path $PSScriptRoot 'Launcher.cs'))
& $csc @compilerArgs
if($LASTEXITCODE){throw 'Desktop compilation failed'}
New-Item -ItemType Directory -Path (Join-Path $root 'packaging\licenses') -Force|Out-Null
Copy-Item -LiteralPath (Join-Path $SdkDir 'LICENSE.txt') -Destination (Join-Path $root 'packaging\licenses\WebView2-SDK-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $SdkDir 'NOTICE.txt') -Destination (Join-Path $root 'packaging\licenses\WebView2-SDK-NOTICE.txt') -Force
Get-Item -LiteralPath $exe|Select-Object FullName,Length
Get-FileHash -LiteralPath $exe -Algorithm SHA256
