[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ZipPath)
$ErrorActionPreference='Stop'
$previous=$env:CLASSLENS_SMOKE_REPORT
function Reject-Package([string]$case,[scriptblock]$mutate){
 $extract=Join-Path $env:TEMP ('ClassLens V5 Fresh '+[guid]::NewGuid().ToString('N'))
 Expand-Archive -LiteralPath $ZipPath -DestinationPath $extract
 & $mutate $extract
 $report=Join-Path $extract 'smoke-report.json'
 $env:CLASSLENS_SMOKE_REPORT=$report
 $p=Start-Process -FilePath (Join-Path $extract 'ClassLens.exe') -ArgumentList '--classlens-smoke' -WindowStyle Hidden -PassThru
 if(!$p.WaitForExit(30000)){Stop-Process -Id $p.Id -Force;throw "$case timeout"}
 if($p.ExitCode -eq 0 -or !(Test-Path -LiteralPath $report)){throw "$case unexpectedly launched"}
 $r=Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
 if($r.startupPassed -or $r.error -notmatch '校验|完整'){throw "$case wrong rejection"}
 "PASS: $case"
}
try{
 Reject-Package 'report-ooxml absent from both file and manifest' {param($root)
  $manifest=Join-Path $root 'SHA256SUMS.txt'
  $lines=@(Get-Content -LiteralPath $manifest -Encoding UTF8|Where-Object {$_ -notmatch 'server/report-ooxml\.cjs$'})
  [IO.File]::WriteAllLines($manifest,[string[]]$lines,[Text.UTF8Encoding]::new($false))
  Remove-Item -LiteralPath (Join-Path $root 'server\report-ooxml.cjs')
 }
 Reject-Package 'unlisted runtime module injected' {param($root)
  Set-Content -LiteralPath (Join-Path $root 'server\fixture-unlisted.cjs') -Value '// synthetic fixture'
 }
 $zip=Join-Path $env:TEMP ('ClassLens-native-list-'+[guid]::NewGuid().ToString('N'))
 Expand-Archive -LiteralPath $ZipPath -DestinationPath $zip
 $unexpected=@(Get-ChildItem -LiteralPath (Join-Path $zip 'desktop'),(Join-Path $zip 'packaging') -File -Recurse|Where-Object {$_.Extension -eq '.cs' -or $_.Name -match '^Build-|^Test-|^build'})
 if($unexpected.Count){throw "Customer ZIP has developer code: $($unexpected.Name -join ',')"}
 'PASS: customer archive contains no desktop/packaging developer build or test code'
}finally{$env:CLASSLENS_SMOKE_REPORT=$previous}

