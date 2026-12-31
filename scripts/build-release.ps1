[CmdletBinding()]
param(
  [string]$Version = '5.0.0'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $dist -Force | Out-Null

# 1. Server Deployment Package (Cross-platform Node.js / Docker)
$srvStage = Join-Path $dist "ClassLens-v$Version-Server-Package"
if (Test-Path $srvStage) { Remove-Item -Recurse -Force $srvStage }
New-Item -ItemType Directory -Path $srvStage -Force | Out-Null

foreach ($dir in @('server', 'public', 'scripts', 'docs')) {
  if (Test-Path (Join-Path $root $dir)) {
    Copy-Item -Recurse (Join-Path $root $dir) (Join-Path $srvStage $dir)
  }
}
foreach ($f in @('package.json', 'package-lock.json', '.env.example', 'Dockerfile', 'docker-compose.yml', '.dockerignore', 'README.md')) {
  if (Test-Path (Join-Path $root $f)) {
    Copy-Item (Join-Path $root $f) (Join-Path $srvStage $f)
  }
}
$batSrc = [IO.File]::ReadAllText((Join-Path $root 'scripts\start-windows.bat'), [Text.UTF8Encoding]::new($false))
$batRoot = $batSrc.Replace('cd /d "%~dp0\.."', 'cd /d "%~dp0"')
[IO.File]::WriteAllText((Join-Path $srvStage 'Start-ClassLens.bat'), $batRoot, [Text.UTF8Encoding]::new($false))

$srvZip = Join-Path $dist "ClassLens-v$Version-Server-Package.zip"
if (Test-Path $srvZip) { Remove-Item -Force $srvZip }
& tar.exe -a -c -f $srvZip -C $srvStage .
if ($LASTEXITCODE -ne 0) { throw 'Failed to create server zip' }
Write-Host "Built Server Package:" $srvZip ((Get-Item $srvZip).Length)

# 2. Windows x64 Full-Stack Desktop Package (EXE + bundled Node.js runtime + full server + SQLite init + node_modules)
$winStage = Join-Path $dist "ClassLens-v$Version-Windows-x64-FullStack"
if (Test-Path $winStage) { Remove-Item -Recurse -Force $winStage }
New-Item -ItemType Directory -Path $winStage -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $winStage 'app') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $winStage 'runtime') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $winStage 'licenses') -Force | Out-Null

& (Join-Path $root 'desktop\build.ps1') -OutExe (Join-Path $winStage 'ClassLens.exe')

$nodeExe = (Get-Command node).Source
Copy-Item $nodeExe (Join-Path $winStage 'runtime\node.exe')

foreach ($dir in @('server', 'public', 'node_modules')) {
  Copy-Item -Recurse (Join-Path $root $dir) (Join-Path $winStage "app\$dir")
}
foreach ($f in @('package.json', '.env.example')) {
  Copy-Item (Join-Path $root $f) (Join-Path $winStage "app\$f")
}
if (Test-Path (Join-Path $root 'docs')) {
  Copy-Item -Recurse (Join-Path $root 'docs') (Join-Path $winStage 'docs')
}
if (Test-Path (Join-Path $root 'desktop\licenses')) {
  Copy-Item -Recurse (Join-Path $root 'desktop\licenses\*') (Join-Path $winStage 'licenses')
}
if (Test-Path (Join-Path $root 'README.md')) {
  Copy-Item (Join-Path $root 'README.md') (Join-Path $winStage 'README.md')
}

$winZip = Join-Path $dist "ClassLens-v$Version-Windows-x64-FullStack.zip"
if (Test-Path $winZip) { Remove-Item -Force $winZip }
& tar.exe -a -c -f $winZip -C $winStage .
if ($LASTEXITCODE -ne 0) { throw 'Failed to create Windows full-stack zip' }
Write-Host "Built Windows FullStack Package:" $winZip ((Get-Item $winZip).Length)

Get-FileHash -Algorithm SHA256 $srvZip, $winZip | Format-Table -AutoSize
