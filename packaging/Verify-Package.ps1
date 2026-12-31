[CmdletBinding()]
param([string]$PackageRoot)
if(!$PackageRoot){$PackageRoot=Split-Path -Parent $PSScriptRoot}
$ErrorActionPreference='Stop'
$base=(Resolve-Path -LiteralPath $PackageRoot).Path.TrimEnd('\')
$manifest=Join-Path $base 'SHA256SUMS.txt'
if((Get-Item -LiteralPath $base).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked package root'}
if(Get-ChildItem -LiteralPath $base -Recurse -Force | Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}){throw 'Linked package content'}
$seen=@{}
foreach($line in Get-Content -LiteralPath $manifest -Encoding UTF8){
 if($line -notmatch '^([0-9a-fA-F]{64})  (.+)$'){throw 'Malformed SHA256 manifest'}
 $hash=$Matches[1];$rel=$Matches[2]
 if($rel -match '(^[/\\]|[:]|(^|[/\\])\.\.?([/\\]|$))' -or $seen.ContainsKey($rel)){throw "Unsafe or duplicate path: $rel"}
 $file=[IO.Path]::GetFullPath((Join-Path $base $rel))
 if(!$file.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase) -or $file -eq $manifest){throw "Unsafe path: $rel"}
 if(!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $hash){throw "Missing or modified: $rel"}
 $seen[$rel]=$true
}
$extra=@(Get-ChildItem -LiteralPath $base -File -Recurse|Where-Object {$_.FullName -ne $manifest -and !$seen.ContainsKey($_.FullName.Substring($base.Length+1).Replace('\','/'))})
if($extra.Count){throw "Unlisted package files: $($extra.Name -join ', ')"}
Write-Output "Package integrity verified: $($seen.Count) files."
