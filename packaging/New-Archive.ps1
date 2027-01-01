[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$PackageRoot,[Parameter(Mandatory=$true)][string]$ZipPath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$base=(Resolve-Path -LiteralPath $PackageRoot).Path.TrimEnd('\')
$installer=Join-Path (Split-Path -Parent $ZipPath) ('setup-'+[guid]::NewGuid().ToString('N')+'.exe')
try {
 & (Join-Path $PSScriptRoot '..\desktop\build-installer.ps1') -OutputPath $installer -ManifestFile (Join-Path $base 'SHA256SUMS.txt')
 $zip=[IO.Compression.ZipFile]::Open($ZipPath,[IO.Compression.ZipArchiveMode]::Create,[Text.Encoding]::UTF8)
 try {
  $level=[IO.Compression.CompressionLevel]::Optimal
  $null=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$installer,'安装班镜.exe',$level)
  $null=$zip.CreateEntry('班镜运行文件/')
  foreach($file in (Get-ChildItem -LiteralPath $base -Recurse -File -Force|Sort-Object FullName)){
   $rel=$file.FullName.Substring($base.Length+1).Replace('\','/')
   $null=[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,('班镜运行文件/'+$rel),$level)
  }
 } finally {$zip.Dispose()}
 & (Join-Path $PSScriptRoot 'Test-Layout.ps1') -ZipPath $ZipPath
} finally {
 if(Test-Path -LiteralPath $installer -PathType Leaf){Remove-Item -LiteralPath $installer}
}
