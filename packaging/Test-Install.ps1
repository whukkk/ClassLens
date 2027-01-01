[CmdletBinding()]
param([string]$ZipPath,[string]$EvidenceDir)
$ErrorActionPreference='Stop'
if(!$ZipPath){$ZipPath=Join-Path $PSScriptRoot 'dist\ClassLens-v0.0.7-Windows-x64.zip'}
if(!$EvidenceDir){$EvidenceDir=Join-Path $PSScriptRoot 'evidence'}
$zipHash=(Get-FileHash -LiteralPath $ZipPath).Hash
$extract=Join-Path $env:TEMP ('ClassLensInstallSource-'+[guid]::NewGuid().ToString('N'))
$qa=Join-Path $env:TEMP ('ClassLensInstallQA-'+[guid]::NewGuid().ToString('N'))
$windowQa=Join-Path $env:TEMP ('ClassLensV5WindowQA-'+[guid]::NewGuid().ToString('N'))
& (Join-Path $PSScriptRoot 'Test-Layout.ps1') -ZipPath $ZipPath
Expand-Archive -LiteralPath $ZipPath -DestinationPath $extract
$payload=Join-Path $extract '班镜运行文件'
if(@(Get-ChildItem -LiteralPath $extract -Force).Count -ne 2 -or !(Test-Path -LiteralPath $payload -PathType Container)){throw 'Unexpected extracted layout'}
& (Join-Path $PSScriptRoot 'Verify-Package.ps1') -PackageRoot $payload
$installer=Join-Path $extract '安装班镜.exe'
$app=Start-Process -FilePath $installer -ArgumentList @('--classlens-install-qa',('"'+$qa+'"')) -WindowStyle Hidden -PassThru
if(!$app.WaitForExit(60000)){Stop-Process -Id $app.Id -Force;throw 'Isolated install timed out'}
$installReport=Join-Path $qa 'install-result.json'
if($app.ExitCode -ne 0 -or !(Test-Path -LiteralPath $installReport)){throw "Isolated install failed, exit $($app.ExitCode)"}
$it=Get-Content -LiteralPath $installReport -Raw -Encoding UTF8|ConvertFrom-Json
$target=[IO.Path]::GetFullPath($it.target)
$programRoot=[IO.Path]::GetFullPath((Join-Path $qa 'Programs'))
if(!$target.StartsWith($programRoot+'\',[StringComparison]::OrdinalIgnoreCase) -or $it.shortcuts.Count -ne 2 -or @($it.warnings).Count){throw 'Installation escaped QA root or shortcuts were not created'}
& (Join-Path $target 'packaging\Verify-Package.ps1') -PackageRoot $target
$wshell=New-Object -ComObject WScript.Shell
$desktopLink=Join-Path $qa 'Desktop\班镜 ClassLens V5.lnk'
$startLink=Join-Path $qa 'StartMenu\班镜 ClassLens V5.lnk'
foreach($link in @($desktopLink,$startLink)){
 if(!(Test-Path -LiteralPath $link -PathType Leaf)){throw "Missing QA shortcut: $link"}
 $sc=$wshell.CreateShortcut($link)
 if($sc.TargetPath -ne (Join-Path $target 'ClassLens.exe') -or $sc.WorkingDirectory -ne $target){throw 'Shortcut target/working directory mismatch'}
}
# Real Explorer shortcut route with an isolated temporary data root, not production data.
$sc=$wshell.CreateShortcut($desktopLink);$sc.Arguments='--classlens-window-qa "'+$windowQa+'"';$sc.Save()
$shell=New-Object -ComObject Shell.Application
$shell.ShellExecute($desktopLink,'',$target,'open',1)
$stateFile=Join-Path $windowQa 'window-qa-state.json'
function Wait-State([string]$stage,[int]$timeout=45){
 $end=(Get-Date).AddSeconds($timeout)
 while((Get-Date)-lt $end){
  if(Test-Path -LiteralPath $stateFile){
   try{$s=Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8|ConvertFrom-Json;if($s.stage -eq $stage){return $s}}catch{}
  }
  Start-Sleep -Milliseconds 200
 }
 throw "Native visible window did not reach $stage"
}
if(!('ClassLensInstallQaWnd' -as [type])){
 Add-Type 'using System;
using System.Runtime.InteropServices;
public static class ClassLensInstallQaWnd{
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
 [DllImport("user32.dll")] public static extern int GetWindowRgn(IntPtr h,IntPtr region);
 [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int x1,int y1,int x2,int y2);
 [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr region);
 public static int WindowRegionType(IntPtr h){IntPtr r=CreateRectRgn(0,0,0,0);if(r==IntPtr.Zero)return -1;try{return GetWindowRgn(h,r);}finally{DeleteObject(r);}}

}'
}
$ready=$null
try{
 $ready=Wait-State 'ready' 60
 $h=[IntPtr][long]$ready.mainHandle
 [uint32]$owner=0;[ClassLensInstallQaWnd]::GetWindowThreadProcessId($h,[ref]$owner)|Out-Null
 if($owner -ne $ready.launcherPid){throw 'Window owner did not match isolated launcher'}
 if(!$ready.mainVisible -or !$ready.trayVisible -or ![ClassLensInstallQaWnd]::IsWindowVisible($h)){throw 'Installed window/tray not shown'}
 if([ClassLensInstallQaWnd]::GetWindowLongPtr($h,-20).ToInt64() -band 0x80000){throw 'Native form unexpectedly layered'}
 $style=[ClassLensInstallQaWnd]::GetWindowLongPtr($h,-16).ToInt64()
 if(($style -band 0x00C00000) -ne 0x00C00000 -or ($style -band 0x000F0000) -ne 0x000F0000){throw 'Original standard Windows frame/caption/buttons not present'}
 $region=[ClassLensInstallQaWnd]::WindowRegionType($h)
 if($region -ne 0){throw 'Unexpected application-defined outer window clipping'}
 # Let WebView2 finish capturing the first frame before resizing its surface.
 $health=(Invoke-WebRequest -UseBasicParsing ($ready.origin+'api/health') -TimeoutSec 5).Content|ConvertFrom-Json
 if(!$health.ok){throw 'Installed backend health check failed'}
 $auth=(Invoke-WebRequest -UseBasicParsing ($ready.origin+'api/auth/status') -TimeoutSec 5).Content|ConvertFrom-Json
 if(!$auth.needsSetup -or $auth.authenticated){throw 'Fresh installed data unexpectedly preconfigured'}
 $preview=Join-Path $windowQa 'window-qa-preview.png';$end=(Get-Date).AddSeconds(8)
 while(!(Test-Path -LiteralPath $preview) -and (Get-Date)-lt $end){Start-Sleep -Milliseconds 250}
 if(!(Test-Path -LiteralPath $preview)){throw 'Missing visible WebView2 preview'}
 Add-Type -AssemblyName System.Drawing
 $img=$null;$end=(Get-Date).AddSeconds(12)
 while(!$img -and (Get-Date)-lt $end){
  try{if((Get-Item -LiteralPath $preview).Length -gt 10000){$img=[Drawing.Bitmap]::FromFile($preview)}}catch{}
  if(!$img){Start-Sleep -Milliseconds 300}
 }
 if(!$img){throw 'Native preview could not be decoded'}
 try{
  $colors=New-Object 'Collections.Generic.HashSet[int]'
  for($y=5;$y -lt $img.Height;$y+=17){for($x=5;$x -lt $img.Width;$x+=17){$colors.Add($img.GetPixel($x,$y).ToArgb())|Out-Null}}
  if($colors.Count -lt 16){throw 'Native preview appears blank'}
  $colorCount=$colors.Count
 }finally{$img.Dispose()}
 [ClassLensInstallQaWnd]::ShowWindowAsync($h,3)|Out-Null
 Start-Sleep -Milliseconds 500
 if(![ClassLensInstallQaWnd]::IsZoomed($h)){throw 'Standard frame maximize failed'}
 [ClassLensInstallQaWnd]::ShowWindowAsync($h,9)|Out-Null
 Start-Sleep -Milliseconds 500
 if([ClassLensInstallQaWnd]::IsZoomed($h)){throw 'Standard frame restore failed'}
 if([ClassLensInstallQaWnd]::WindowRegionType($h) -ne 0){throw 'Restore introduced custom clipping'}

 [ClassLensInstallQaWnd]::ShowWindowAsync($h,6)|Out-Null
 $min=Wait-State 'minimized-to-tray' 10
 # HWND visibility can lag the managed Resize event during the Windows animation.
 $deadline=(Get-Date).AddSeconds(2)
 while([ClassLensInstallQaWnd]::IsWindowVisible($h) -and (Get-Date) -lt $deadline){Start-Sleep -Milliseconds 50}
 if($min.mainVisible -or !$min.trayVisible -or [ClassLensInstallQaWnd]::IsWindowVisible($h)){throw 'Minimize-to-tray failed'}
 $shell.ShellExecute($desktopLink,'',$target,'open',1)
 $restored=Wait-State 'restored' 10
 if(!$restored.mainVisible -or !$restored.trayVisible -or $restored.launcherPid -ne $ready.launcherPid -or $restored.mainHandle -ne $ready.mainHandle -or ![ClassLensInstallQaWnd]::IsWindowVisible($h)){throw 'Repeated shortcut launch failed to restore original native window'}
 if(!(Get-Process -Id $ready.launcherPid).Responding){throw 'Restored launcher stopped responding'}
 if((Invoke-WebRequest -UseBasicParsing ($ready.origin+'api/health') -TimeoutSec 5).StatusCode -ne 200){throw 'Backend stopped during restore'}
 New-Item -ItemType Directory -Path $EvidenceDir -Force|Out-Null
 Copy-Item -LiteralPath $preview -Destination (Join-Path $EvidenceDir 'installed-visible-first-run.png') -Force
 $result=[ordered]@{
  packageZipSHA256=$zipHash;installerExitCode=$app.ExitCode;verifiedInstalledFiles=$it.verifiedFiles
  desktopShortcutVerified=$true;startMenuShortcutVerified=$true;runtimeDetected=$it.runtimeDetected
  isolatedDataNeedsSetup=$true;visibleWindow=$true;previewDistinctColors=$colorCount;nativeLayeredWindow=$false
  trayVisible=$true;minimizeToTray=$true;repeatShortcutRestoresSameHwndAndPid=$true
  originalStandardWindowsFrameVerified=$true;nativeCaptionAndSystemButtons=$true;nativeFrameNoCustomClip=$true;standardMaximizeRestoreVerified=$true;applicationWindowRegionType=$region
  backendHealthVersion=$health.version;launcherSignatureStatus=[string](Get-AuthenticodeSignature -LiteralPath (Join-Path $target 'ClassLens.exe')).Status
  installerSignatureStatus=[string](Get-AuthenticodeSignature -LiteralPath $installer).Status
  freshWindowsVM=$false;actualExternalModel=$false;testedUtc=[DateTime]::UtcNow.ToString('o')
 }
}finally{
 if($ready){
  $h=[IntPtr][long]$ready.mainHandle;[uint32]$owner=0
  [ClassLensInstallQaWnd]::GetWindowThreadProcessId($h,[ref]$owner)|Out-Null
  if($owner -eq $ready.launcherPid){[ClassLensInstallQaWnd]::PostMessage($h,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)|Out-Null}
  $end=(Get-Date).AddSeconds(15)
  do{Start-Sleep -Milliseconds 200;$p=Get-Process -Id $ready.launcherPid -ErrorAction SilentlyContinue;$n=Get-Process -Id $ready.backendPid -ErrorAction SilentlyContinue}while(($p -or $n) -and (Get-Date)-lt $end)
  if($p -or $n){throw 'Isolated native launcher or its backend did not exit cleanly'}
 }
}
if((Get-FileHash -LiteralPath $ZipPath).Hash -ne $zipHash){throw 'Original archive changed during installation test'}
$result.cleanLauncherAndBackendExit=$true
$result|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $EvidenceDir 'windows-install.json') -Encoding UTF8
$result|ConvertTo-Json -Depth 6

