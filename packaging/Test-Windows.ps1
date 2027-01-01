[CmdletBinding()]
param([string]$ZipPath,[string]$EvidenceDir)
if(!$ZipPath){$ZipPath=Join-Path $PSScriptRoot 'dist\ClassLens-v0.0.7-Windows-x64.zip'}
if(!$EvidenceDir){$EvidenceDir=Join-Path $PSScriptRoot 'evidence'}
$ErrorActionPreference='Stop'
$extract=Join-Path $env:TEMP ('ClassLens V5 Fresh '+[guid]::NewGuid().ToString('N'))
& (Join-Path $PSScriptRoot 'Test-Layout.ps1') -ZipPath $ZipPath
Expand-Archive -LiteralPath $ZipPath -DestinationPath $extract
$payload=Join-Path $extract '班镜运行文件'
if(@(Get-ChildItem -LiteralPath $extract -Force).Count -ne 2 -or !(Test-Path -LiteralPath $payload -PathType Container)){throw 'Unexpected extracted layout'}
& (Join-Path $PSScriptRoot 'Verify-Package.ps1') -PackageRoot $payload
$report=Join-Path $extract 'smoke-report.json'
$previous=$env:CLASSLENS_SMOKE_REPORT
$env:CLASSLENS_SMOKE_REPORT=$report
try{
 $app=Start-Process -FilePath (Join-Path $payload 'ClassLens.exe') -ArgumentList '--classlens-smoke' -WindowStyle Hidden -PassThru
 $end=(Get-Date).AddSeconds(90)
 while(!$app.HasExited -and (Get-Date) -lt $end){Start-Sleep -Milliseconds 500;$app.Refresh()}
 if(!$app.HasExited){Stop-Process -Id $app.Id -Force;throw 'Smoke startup timeout'}
 if(!(Test-Path -LiteralPath $report -PathType Leaf)){throw 'Smoke report missing'}
 $r=Get-Content -LiteralPath $report -Raw -Encoding UTF8|ConvertFrom-Json
 if($app.ExitCode -ne 0 -or !$r.startupPassed -or !$r.jobProtected -or !$r.needsSetup -or $r.authenticated){throw "Smoke startup failed: $($r|ConvertTo-Json -Compress)"}
 if(Get-Process -Id $r.backendPid -ErrorAction SilentlyContinue){throw 'Backend process still running after launcher exited'}
 $acl=Get-Acl -LiteralPath $r.reportDir
 $current=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $allowed=@($current.Value,'S-1-5-18','S-1-5-32-544')
 $aclRules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 if(!$acl.AreAccessRulesProtected -or @($aclRules|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed}).Count){throw 'Data root ACL is not private'}
 $r|Add-Member -NotePropertyName dataRootProtectedDacl -NotePropertyValue $true
 $r|Add-Member -NotePropertyName launcherSignatureStatus -NotePropertyValue ([string](Get-AuthenticodeSignature -LiteralPath (Join-Path $payload 'ClassLens.exe')).Status)
 New-Item -ItemType Directory -Path $EvidenceDir -Force|Out-Null
 foreach($item in @(@{src='splash.png';dst='splash.png'},@{src='desktop.png';dst='first-run.png'})){
  $f=Join-Path $r.reportDir $item.src
  if(!(Test-Path -LiteralPath $f)){throw "Missing screenshot: $($item.src)"}
  Copy-Item -LiteralPath $f -Destination (Join-Path $EvidenceDir $item.dst) -Force
 }
 $r|Add-Member -NotePropertyName packageZipSHA256 -NotePropertyValue ((Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash)
 $r|Add-Member -NotePropertyName archiveBytes -NotePropertyValue ((Get-Item -LiteralPath $ZipPath).Length)
 $r|Add-Member -NotePropertyName backendExited -NotePropertyValue $true
 $r|Add-Member -NotePropertyName cleanExtractFreshData -NotePropertyValue $true
 $r|Add-Member -NotePropertyName freshWindowsVM -NotePropertyValue $false
 $r|Add-Member -NotePropertyName testedUtc -NotePropertyValue ([DateTime]::UtcNow.ToString('o'))
 $r|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $EvidenceDir 'windows-smoke.json') -Encoding UTF8
 $r|ConvertTo-Json -Depth 6
}finally{$env:CLASSLENS_SMOKE_REPORT=$previous}
