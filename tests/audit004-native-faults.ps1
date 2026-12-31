[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Launcher,[Parameter(Mandatory=$true)][string]$Installer,[Parameter(Mandatory=$true)][string]$OldPackage)
$ErrorActionPreference='Stop'
$binding=[Reflection.BindingFlags]'Public,NonPublic,Static'
$l=[Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Launcher).Path)
$startup=$l.GetType('Backend',$true).GetMethod('StartupHint',$binding)
foreach($row in @(
  @('Error: 数据目录锁无效，请由维护人员核实原服务是否已关闭。','锁异常'),
  @('Error: 此数据目录已有运行中的班镜服务。','其他班镜服务'),
  @('Error: 数据已存在但模型主密钥缺失，token=FIXTURE_TEST_SECRET','主密钥缺失'),
  @('Error: 该数据由更高版本班镜创建。','勿直接降级')
)){
  $hint=[string]$startup.Invoke($null,[object[]]@([string]$row[0]))
  if($hint -notmatch $row[1] -or $hint -match 'FIXTURE_TEST_SECRET'){throw 'Unsafe or incorrect startup hint'}
}
if($startup.Invoke($null,[object[]]@('function acquire(){throw Error(此数据目录已有运行中的班镜服务);throw Error(数据目录锁无效)}'))){throw 'Source line misclassified as real runtime error'}
if($startup.Invoke($null,[object[]]@('Error: FIXTURE_TEST_SECRET'))){throw 'Unknown raw stderr must not reach UI'}
'PASS: fixed Chinese startup hints, including lock and keys, with no raw stderr leakage'
$asset=$l.GetManifestResourceStream('sdk.core')
try{$buffer=New-Object IO.MemoryStream;$asset.CopyTo($buffer);[Reflection.Assembly]::Load($buffer.ToArray())|Out-Null}finally{$asset.Dispose();$buffer.Dispose()}
$safe=$l.GetType('WorkbenchContext',$true).GetMethod('IsSafeExternalHttps',$binding)
foreach($uri in @('https://example.invalid/resource','http://example.invalid','https://localhost:1234','https://127.0.0.1','https://user@example.invalid','javascript:alert(1)','file:///C:/fixture.txt')){
 $args=[object[]]@([string]$uri,$null)
 $allowed=[bool]$safe.Invoke($null,$args)
 if($allowed -ne ($uri -eq 'https://example.invalid/resource')){throw "Unexpected external navigation policy: $uri"}
}
'PASS: external-link URI policy allows normal HTTPS; rejects insecure schemes, credentials and loopback'
$i=[Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Installer).Path)
$install=$i.GetType('Installer',$true).GetMethod('Install',$binding)
$qa=Join-Path $env:TEMP ('ClassLensInstallerFailureQA-'+[guid]::NewGuid().ToString('N'))
$programs=Join-Path $qa 'Programs';$desktop=Join-Path $qa 'Desktop';$start=Join-Path $qa 'StartMenu'
New-Item -ItemType Directory -Path $programs,$desktop,$start | Out-Null
$sentinel=Join-Path $programs 'old-release-do-not-touch.txt'; Set-Content -LiteralPath $sentinel -Value 'fixture sentinel'
$script:copied=$false
$callback=[Action[string]]{param($msg)if($msg.StartsWith('正在安装文件')){$script:copied=$true;throw 'Injected copy interruption after first copied file'}}
try{$install.Invoke($null,[object[]]@([string](Resolve-Path -LiteralPath $OldPackage).Path,[string]$programs,[string]$desktop,[string]$start,[Action[string]]$callback))|Out-Null;throw 'Expected injected failure'}
catch{if(!$script:copied){throw}}
if(Get-ChildItem -LiteralPath $programs -Directory | Where-Object {$_.Name -match '^正在安装-'}){throw 'Partial installation directory persisted'}
if((Get-Content -LiteralPath $sentinel -Raw).Trim() -ne 'fixture sentinel'){throw 'Unrelated old file was altered'}
'PASS: injected installation interruption removed only its own staging directory and preserved unrelated older files'

