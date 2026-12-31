[CmdletBinding()]
param(
  [string]$SdkDir,
  [string]$OutExe
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $out -Force | Out-Null

$version = '1.0.4402.50'
$expectedPackage = 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
$checks = [ordered]@{
  'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'E0D7CE1A7CD11F5BA3CA15986EEF8FEE405B40B72AA69D0FA98030BAA910B9E7'
  'runtimes/win-x64/native/WebView2Loader.dll' = 'AAB9CEDC175F7C4173A864E4D8B5708CCDE7A2BD5FD07EA7365E85944E6AAFF3'
  'LICENSE.txt' = '0AF8F1B807512AAE39C2AC1AA4D0CAE65CABECB6FD554B8439A5162A0D6ECA55'
  'NOTICE.txt' = '106423785C5B7EBA0A8E61D1837F2132E9C828E20AD530F565D981C1DF60DD90'
}

if (!$SdkDir) {
  $SdkDir = Join-Path $out "webview2-$version"
  $package = Join-Path $out "microsoft.web.webview2.$version.nupkg"
  if (!(Test-Path -LiteralPath $package)) {
    Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $package
  }
  if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $expectedPackage) {
    throw 'WebView2 SDK package SHA-256 mismatch'
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($package)
  try {
    foreach ($file in $checks.Keys) {
      $dest = Join-Path $SdkDir $file
      New-Item -ItemType Directory -Path (Split-Path -Parent $dest) -Force | Out-Null
      if (!(Test-Path -LiteralPath $dest)) {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($file), $dest)
      }
    }
  } finally {
    $zip.Dispose()
  }
}

$SdkDir = (Resolve-Path -LiteralPath $SdkDir).Path
foreach ($file in $checks.Keys) {
  $path = Join-Path $SdkDir $file
  if (!(Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $checks[$file]) {
    throw "SDK verification failed: $file"
  }
}

$fx = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$csc = Join-Path $fx 'csc.exe'
if (!(Test-Path -LiteralPath $csc)) { throw '64-bit .NET Framework compiler (csc.exe) not found' }

$exe = if ($OutExe) { $OutExe } else { Join-Path $out 'ClassLens.exe' }
$core = Join-Path $SdkDir 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$loader = Join-Path $SdkDir 'runtimes\win-x64\native\WebView2Loader.dll'

$args = @(
  '/nologo',
  '/target:winexe',
  '/platform:x64',
  '/codepage:65001',
  '/optimize+',
  "/out:$exe",
  "/win32icon:$(Join-Path $PSScriptRoot 'icon.ico')",
  "/reference:$core",
  "/reference:$fx\System.dll",
  "/reference:$fx\System.Core.dll",
  "/reference:$fx\System.Windows.Forms.dll",
  "/reference:$fx\System.Drawing.dll",
  "/resource:$core,sdk.core",
  "/resource:$loader,sdk.loader",
  "/resource:$(Join-Path $PSScriptRoot 'icon.png'),app.png",
  "/resource:$(Join-Path $PSScriptRoot 'icon.ico'),app.ico",
  (Join-Path $PSScriptRoot 'Program.cs')
)

& $csc @args
if ($LASTEXITCODE -ne 0) { throw 'Desktop launcher compilation failed' }

Get-Item -LiteralPath $exe | Select-Object FullName, Length
Get-FileHash -LiteralPath $exe -Algorithm SHA256
