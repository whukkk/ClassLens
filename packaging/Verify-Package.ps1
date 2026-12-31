[CmdletBinding()]
param([string]$PackageRoot)
if(!$PackageRoot){$PackageRoot=Split-Path -Parent $PSScriptRoot}
$ErrorActionPreference='Stop'
$base=(Resolve-Path -LiteralPath $PackageRoot).Path.TrimEnd('\')
$manifest=Join-Path $base 'SHA256SUMS.txt'
function Check-LocalPath([string]$value) {
 $p=[IO.Path]::GetFullPath($value)
 for($ancestor=$p;$ancestor;$ancestor=[IO.Path]::GetDirectoryName($ancestor)){
  $attr=[IO.File]::GetAttributes($ancestor)
  if($attr -band [IO.FileAttributes]::ReparsePoint){throw 'Linked package path'}
 }
 return $p
}
function Canonical-Relative([string]$value){
 $rel=$value.Replace('\','/')
 foreach($part in $rel.Split('/')){
  if(!$part -or $part.EndsWith('.') -or $part.EndsWith(' ') -or $part -match '[<>:"|?*\x00-\x1F]' -or $part -match '^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)'){
   throw 'Unsafe package path'
  }
 }
 return $rel
}
$null=Check-LocalPath $base
$null=Check-LocalPath $manifest
$seen=@{}
$dirs=@{}
foreach($line in Get-Content -LiteralPath $manifest -Encoding UTF8){
 if($line -notmatch '^([0-9a-fA-F]{64})  (.+)$'){throw 'Malformed SHA256 manifest'}
 $hash=$Matches[1];$rel=Canonical-Relative $Matches[2]
 if($seen.ContainsKey($rel) -or $rel -eq 'SHA256SUMS.txt'){throw 'Duplicate package path'}
 $file=[IO.Path]::GetFullPath((Join-Path $base $rel))
 if(!$file.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase) -or $file -eq $manifest){throw 'Unsafe package path'}
 if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw "Missing package file: $rel"}
 $null=Check-LocalPath $file
 if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $hash){throw "Modified package file: $rel"}
 $seen[$rel]=$true
 $parent=[IO.Path]::GetDirectoryName($rel).Replace('\','/')
 while($parent){$dirs[$parent]=$true;$parent=[IO.Path]::GetDirectoryName($parent).Replace('\','/')}
}
$required=@('ClassLens.exe','安装班镜.exe','runtime/node.exe','server/server.cjs','server/schema.sql','server/auth.cjs','server/preferences.cjs','server/ai.cjs','server/ai-office.cjs','server/ai-tools.cjs','server/business.cjs','server/business-legacy.cjs','server/business-store.cjs','server/database.cjs','server/report-ooxml.cjs','public/index.html','public/business-ui.js','public/ai-ui.js','public/ai-ui.css','public/classlens-glass.js','public/classlens-glass.css','public/auth-ui.css','public/auth-campus.svg','public/grade-glass.css','public/legacy-content-cards.css','desktop/icon.ico','desktop/icon.png','licenses/Node-v22.22.0-LICENSE.txt','licenses/WebView2-SDK-LICENSE.txt','licenses/WebView2-SDK-NOTICE.txt','prerequisites/MicrosoftEdgeWebview2Setup.exe','packaging/Verify-Package.ps1','package-info.json','开始使用.txt')
foreach($rel in $required){
 if(!$seen.ContainsKey($rel)){throw "Missing required manifest file: $rel"}
 if((Get-Item -LiteralPath (Join-Path $base $rel)).Length -eq 0){throw "Empty required package file: $rel"}
}
# Walk only expected directories and include Hidden/System files.
$pending=New-Object 'System.Collections.Generic.Stack[string]'
$pending.Push($base)
while($pending.Count){
 foreach($item in Get-ChildItem -LiteralPath ($pending.Pop()) -Force){
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked package content'}
  $rel=Canonical-Relative $item.FullName.Substring($base.Length+1)
  if($item.PSIsContainer){
   if(!$dirs.ContainsKey($rel)){throw "Unlisted package folder: $rel"}
   $pending.Push($item.FullName)
  }elseif($rel -ne 'SHA256SUMS.txt' -and !$seen.ContainsKey($rel)){throw "Unlisted package file: $rel"}
 }
}
Write-Output "Package integrity verified: $($seen.Count) files."

