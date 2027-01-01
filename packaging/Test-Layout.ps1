[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ZipPath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive=[IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $ZipPath).Path)
try {
 $names=@($archive.Entries|ForEach-Object FullName)
 if($names[0] -cne '安装班镜.exe' -or $archive.Entries[0].Length -eq 0){throw 'First ZIP entry must be the installer'}
 if(@($names|Sort-Object -Unique).Count -ne $names.Count){throw 'Duplicate ZIP entries'}
 foreach($name in ($names|Select-Object -Skip 1)){
  if(!$name.StartsWith('班镜运行文件/',[StringComparison]::Ordinal) -or $name -match '(^|/)\.\.?(/|$)|\\|:|//|/安装班镜\.exe$'){throw "Unexpected ZIP entry: $name"}
 }
 foreach($required in 'ClassLens.exe','SHA256SUMS.txt','public/index.html','runtime/node.exe','server/server.cjs','开始使用.txt','package-info.json'){
  if($names -cnotcontains ('班镜运行文件/'+$required)){throw "Missing payload: $required"}
 }
 Write-Output 'ZIP verified: installer first, one payload directory.'
} finally {$archive.Dispose()}
