[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$OutputPath,[Parameter(Mandatory=$true)][string]$ManifestFile)
$ErrorActionPreference='Stop'
$fx="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$csc=Join-Path $fx 'csc.exe'
if(!(Test-Path -LiteralPath $csc)){throw '64-bit .NET Framework compiler not available'}
$exe=[IO.Path]::GetFullPath($OutputPath)
New-Item -ItemType Directory -Path (Split-Path -Parent $exe) -Force|Out-Null
$compilerArgs=@('/nologo','/target:winexe','/platform:x64','/codepage:65001','/optimize+',"/out:$exe","/resource:$ManifestFile,ClassLens.PayloadManifest","/win32icon:$(Join-Path $PSScriptRoot 'icon.ico')","/reference:$fx\System.dll","/reference:$fx\System.Core.dll","/reference:$fx\System.Windows.Forms.dll","/reference:$fx\System.Drawing.dll","/reference:$fx\System.Web.Extensions.dll","/reference:$fx\Microsoft.CSharp.dll",(Join-Path $PSScriptRoot 'Installer.cs'))
& $csc @compilerArgs
if($LASTEXITCODE){throw 'Installer compilation failed'}
Get-Item -LiteralPath $exe|Select-Object FullName,Length
Get-FileHash -LiteralPath $exe -Algorithm SHA256
