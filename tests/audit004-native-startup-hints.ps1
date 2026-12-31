[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Package)
$ErrorActionPreference='Stop'
$packageRoot=(Resolve-Path -LiteralPath $Package).Path
$assembly=[Reflection.Assembly]::LoadFrom((Join-Path $packageRoot 'ClassLens.exe'))
$type=$assembly.GetType('Backend',$true)
if(!('NativeBackendFixture' -as [type])){
 Add-Type -TypeDefinition @"
using System;
using System.Reflection;
using System.Threading.Tasks;
public static class NativeBackendFixture {
  public static string Startup(Type type, string pkg, string data) {
    return Task.Run(async () => {
      object backend = Activator.CreateInstance(type, BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance, null, new object[]{pkg,data}, null);
      try {
        Task startup = (Task)type.GetMethod("Start").Invoke(backend,null);
        if (await Task.WhenAny(startup, Task.Delay(60000)) != startup) throw new TimeoutException("Fixture startup did not finish");
        await startup;
        return "UNEXPECTED STARTUP SUCCESS";
      } catch(Exception error) {
        while(error.InnerException!=null)error=error.InnerException;
        return error.Message;
      } finally {
        ((IDisposable)backend).Dispose();
      }
    }).GetAwaiter().GetResult();
  }
}
"@
}
foreach($case in @('invalid-lock-directory','missing-key')){
 $root=Join-Path $env:TEMP ('ClassLensBackendHintFixture-'+[guid]::NewGuid().ToString('N'))
 New-Item -ItemType Directory -Path $root|Out-Null
 [IO.File]::WriteAllText((Join-Path $root '.classlens-managed'),'ClassLens local data')
 if($case -eq 'invalid-lock-directory'){
  # A corrupt regular lock can be safely archived after the process inventory proves
  # no old instance owns it. A directory in its place must always fail closed.
  $lock=Join-Path $root 'server.lock';New-Item -ItemType Directory -Path $lock|Out-Null
  [IO.File]::WriteAllText((Join-Path $lock 'sentinel.txt'),'fixture')
  $expected='锁异常'
 }else{
  [IO.File]::WriteAllBytes((Join-Path $root 'classlens.sqlite3'),[byte[]]@())
  $expected='主密钥'
 }
 $message=[NativeBackendFixture]::Startup($type,$packageRoot,$root)
 if($message -notmatch $expected -or $message -match 'node:internal|\\.sqlite3|E:\\Users|C:\\Users'){throw "Invalid surfaced diagnostic for $case : $message"}
 if($case -eq 'invalid-lock-directory' -and ((Get-Content -LiteralPath (Join-Path $lock 'sentinel.txt') -Raw) -ne 'fixture')){throw 'Invalid lock directory was altered'}
 "PASS: real backend startup failure classified safely: $case"
}

