[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$ZipPath,[switch]$ExpectUnprotected)
$ErrorActionPreference='Stop'
$extract=Join-Path $env:TEMP ('ClassLens V5 Fresh '+[guid]::NewGuid().ToString('N'))
Expand-Archive -LiteralPath $ZipPath -DestinationPath $extract
# Alter an otherwise valid critical UI file after unzipping; leave the manifest untouched.
$target=Join-Path $extract 'public\index.html'
[IO.File]::AppendAllText($target,([Environment]::NewLine+'<!-- isolated integrity audit -->'),[Text.UTF8Encoding]::new($false))
$report=Join-Path $extract 'smoke-report.json'
$original=$env:CLASSLENS_SMOKE_REPORT
$env:CLASSLENS_SMOKE_REPORT=$report
try{
  $p=Start-Process -FilePath (Join-Path $extract 'ClassLens.exe') -ArgumentList '--classlens-smoke' -WindowStyle Hidden -PassThru
  if(!$p.WaitForExit(90000)){Stop-Process -Id $p.Id -Force;throw 'Tampered package smoke timeout'}
  if(!(Test-Path -LiteralPath $report)){throw 'Missing smoke report'}
  $r=Get-Content -LiteralPath $report -Encoding UTF8 -Raw|ConvertFrom-Json
  if($ExpectUnprotected){if($p.ExitCode -ne 0 -or !$r.startupPassed){throw 'Baseline expected to start despite mismatched hash'}; 'REPRODUCED: altered critical HTML still starts; baseline checks existence only'}
  else {if($p.ExitCode -eq 0 -or $r.startupPassed -or $r.error -notmatch '校验|完整'){throw 'Altered runtime did not fail closed with integrity error'}; 'PASS: altered critical HTML refused before service startup, with explicit integrity error'}
}finally{$env:CLASSLENS_SMOKE_REPORT=$original}
