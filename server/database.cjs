'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

function dpapi(mode, input) {
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());$r=[Security.Cryptography.ProtectedData]::" +
    (mode === 'protect' ? "Protect" : "Unprotect") + "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write([Convert]::ToBase64String($r))";
  const out = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script], {
    input: input.toString('base64'), encoding:'utf8', windowsHide:true, timeout:15000, maxBuffer:65536
  }).trim();
  return Buffer.from(out,'base64');
}
function masterKey(dataDir, hadDatabase) {
  if (process.platform === 'win32') {
    const file=path.join(dataDir,'model-master-key.dpapi');
    if (!fs.existsSync(file)) {
      if(hadDatabase)throw Error('数据已存在但模型主密钥缺失，请恢复原密钥文件后再启动。');
      const protectedKey=dpapi('protect',crypto.randomBytes(32));
      try { fs.writeFileSync(file,protectedKey,{flag:'wx',mode:0o600}); }
      catch(e){if(e.code!=='EEXIST')throw e;}
    }
    const key=dpapi('unprotect',fs.readFileSync(file));
    if(key.length!==32)throw Error('无法解锁本机模型密钥。请使用原 Windows 账户启动或恢复密钥。');
    return key;
  }
  const file=path.join(dataDir,'model-master-key');
  if(!fs.existsSync(file)){if(hadDatabase)throw Error('数据已存在但模型主密钥缺失，请恢复原密钥文件后再启动。');try{fs.writeFileSync(file,crypto.randomBytes(32),{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}}
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('模型主密钥文件权限必须为 600');
  const key=fs.readFileSync(file);if(key.length!==32)throw Error('模型主密钥长度无效');return key;
}
function protectDataDirectory(dataDir,owned){
  if(process.platform!=='win32'){const st=fs.lstatSync(dataDir);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid())throw Error('数据目录必须是当前账户的普通目录。');if(owned)fs.chmodSync(dataDir,0o700);if(fs.statSync(dataDir).mode&0o077)throw Error('数据目录权限过宽，请使用账户专属目录。');return;}
  const script="$ErrorActionPreference='Stop';$j=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=[string]$j.path;$attrs=[IO.File]::GetAttributes($p);if(($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'No reparse point allowed for data directory'};$who=[Security.Principal.WindowsIdentity]::GetCurrent().User;$ids=@($who.Value,'S-1-5-18','S-1-5-32-544');$a=[IO.Directory]::GetAccessControl($p);if($j.owned){$a.SetAccessRuleProtection($true,$false);foreach($x in @($a.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))){$a.RemoveAccessRuleSpecific($x)};foreach($id in $ids){$sid=[Security.Principal.SecurityIdentifier]::new($id);$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow);$a.AddAccessRule($rule)};[IO.Directory]::SetAccessControl($p,$a)};$a=[IO.Directory]::GetAccessControl($p);foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $ids -notcontains $rule.IdentityReference.Value){throw 'Unexpected directory access rule'}};foreach($name in @('classlens.sqlite3','classlens.sqlite3-wal','classlens.sqlite3-shm','ai.sqlite3','ai.sqlite3-wal','ai.sqlite3-shm','events.sqlite3','events.sqlite3-wal','events.sqlite3-shm','model-master-key.dpapi','server.lock','server-guard.sqlite3','server-guard.sqlite3-journal')){$f=[IO.Path]::Combine($p,$name);if([IO.File]::Exists($f)){$attrs=[IO.File]::GetAttributes($f);if(($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'No reparse point for sensitive file'};foreach($rule in [IO.File]::GetAccessControl($f).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $ids -notcontains $rule.IdentityReference.Value){throw 'Unexpected sensitive file access rule'}}}};[Console]::Write('OK')";
  const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({path:dataDir,owned}),encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:65536}).trim();
  if(result!=='OK')throw Error('无法确认本地数据目录的访问权限。');
}
function protectUpgradeBackup(file){
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw Error('升级备份必须是普通文件。');
  if(process.platform!=='win32'){fs.chmodSync(file,0o600);return;}
  const script="$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=[string]$p.path;$attrs=[IO.File]::GetAttributes($p);if(($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Unsafe backup file'};$who=[Security.Principal.WindowsIdentity]::GetCurrent().User;$ids=@($who.Value,'S-1-5-18','S-1-5-32-544');$a=[IO.File]::GetAccessControl($p);$a.SetAccessRuleProtection($true,$false);foreach($x in @($a.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))){$a.RemoveAccessRuleSpecific($x)};foreach($id in $ids){$sid=[Security.Principal.SecurityIdentifier]::new($id);$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow);$a.AddAccessRule($rule)};[IO.File]::SetAccessControl($p,$a);$a=[IO.File]::GetAccessControl($p);if(!$a.AreAccessRulesProtected){throw 'Backup ACL not protected'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $ids -notcontains $rule.IdentityReference.Value){throw 'Unexpected backup access rule'}};[Console]::Write('OK')";
  const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({path:file}),encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:65536}).trim();
  if(result!=='OK')throw Error('升级备份访问权限无法确认，请核实本机权限后再升级。');
}
function openDatabase(dataDir){
  const existed=fs.existsSync(dataDir);
  fs.mkdirSync(dataDir,{recursive:true,mode:0o700});
  const owned=!existed||fs.readdirSync(dataDir).length===0||fs.existsSync(path.join(dataDir,'.classlens-managed'));
  protectDataDirectory(dataDir,owned);
  if(owned&&!fs.existsSync(path.join(dataDir,'.classlens-managed')))try{fs.writeFileSync(path.join(dataDir,'.classlens-managed'),'ClassLens local data', {flag:'wx',mode:0o600})}catch(e){if(e.code!=='EEXIST')throw e}
  // An independent SQLite exclusive lock is released by the OS even on abnormal process exit.
  // Never take a write lock on the business database for the server's lifetime.
  const lock=path.join(dataDir,'server.lock'),guardPath=path.join(dataDir,'server-guard.sqlite3');
  const token=crypto.randomBytes(16).toString('hex');
  let locked=false,db=null,guard=null;
  const busyError=()=>Error('此数据目录已有运行中的班镜服务。请关闭原窗口后再启动。');
  const invalidLock=()=>Error('数据目录锁无效，无法确认原服务已经退出。请完全关闭所有班镜窗口及其后台服务，再将数据目录内 server.lock 重命名为 server.lock.bak 后重试（不得删除数据库或密钥文件）。');
  const sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
  function noOtherLegacyServer(){
    // The installed legacy launcher starts a node.exe with server.cjs. A failed/ambiguous
    // process inventory must fail closed. No process command lines are logged or returned.
    if(process.platform!=='win32')return false;
    try{
      const script=String.raw`$ErrorActionPreference='Stop';$j=[Console]::In.ReadToEnd()|ConvertFrom-Json;$dir=[IO.Path]::GetFullPath($j.path);$p=Get-CimInstance Win32_Process|Where-Object {$_.ProcessId -ne $j.pid -and $_.Name -ieq 'node.exe'};foreach($x in $p){$cmd=$x.CommandLine;if(-not $cmd){return};if($cmd -notmatch 'server\.cjs'){continue};$m=[regex]::Match($cmd,'(?:^|\s)--data-dir\s+(?:"([^"]+)"|([^\s"]+))');if(-not $m.Success){return};$d=if($m.Groups[1].Success){$m.Groups[1].Value}else{$m.Groups[2].Value};if(-not [IO.Path]::IsPathRooted($d)){return};if([IO.Path]::GetFullPath($d) -ieq $dir){return}};[Console]::Write('CLEAR')`;
      return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({path:dataDir,pid:process.pid}),encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:8192}).trim()==='CLEAR';
    }catch{return false}
  }
  function readLock(){
    try{
      const st=fs.lstatSync(lock);
      if(!st.isFile()||st.isSymbolicLink())throw invalidLock();
      let rec=null;try{rec=JSON.parse(fs.readFileSync(lock,'utf8'))}catch{}
      return {st,rec};
    }catch(e){if(e.code==='ENOENT')return null;throw e}
  }
  function unchanged(first,current){
    return current&&current.st.ino===first.st.ino&&current.st.size===first.st.size&&current.st.mtimeMs===first.st.mtimeMs&&current.st.birthtimeMs===first.st.birthtimeMs;
  }
  function acquire(){
    guard=new DatabaseSync(guardPath);
    try{guard.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;')}catch(e){if(e.code==='ERR_SQLITE_ERROR'&&/locked|busy/i.test(e.message))throw busyError();throw e}
    if(process.platform!=='win32')fs.chmodSync(guardPath,0o600);
    let old=readLock();
    if(old){
      const pidValue=()=>Number(old?.rec?.pid);
      let pid=pidValue();
      if(!Number.isSafeInteger(pid)||pid<=0){
        // Old versions wrote the lock directly; a recent truncated lock can belong to a
        // live writer. Wait briefly, reread, then only recover with a clear process inventory.
        for(let i=0;i<8&&old&&(!Number.isSafeInteger(pid)||pid<=0);i++){sleep(250);old=readLock();pid=pidValue()}
      }
      if(old){
        if(Number.isSafeInteger(pid)&&pid>0){
          try{process.kill(pid,0);throw busyError()}catch(e){if(e.code!=='ESRCH')throw e}
        }else if(!noOtherLegacyServer())throw invalidLock();
        if(!unchanged(old,readLock()))throw busyError();
        const archived=path.join(dataDir,'server.lock.recovered-'+Date.now()+'-'+token);
        fs.renameSync(lock,archived);
      }
    }
    // Publish a complete PID/token record in one no-clobber filesystem operation.
    // No subsequent process can observe a half-written record from this version.
    const candidate=path.join(dataDir,'server.lock.claim-'+token);
    try{
      fs.writeFileSync(candidate,JSON.stringify({pid:process.pid,token}),{flag:'wx',mode:0o600});
      try{fs.linkSync(candidate,lock)}catch(e){if(e.code==='EEXIST')throw busyError();throw e}
      locked=true;
    }finally{try{fs.unlinkSync(candidate)}catch{}}
  }
  function releaseLock(){
    if(locked){try{const rec=JSON.parse(fs.readFileSync(lock,'utf8'));if(rec.pid===process.pid&&rec.token===token)fs.unlinkSync(lock)}catch{}locked=false;}
    try{guard?.exec('ROLLBACK')}catch{}
    try{guard?.close()}catch{}
    guard=null;
  }
  const file=path.join(dataDir,'classlens.sqlite3');
  try{acquire();const hadBusinessDatabase=fs.existsSync(file),hadDatabase=hadBusinessDatabase||fs.existsSync(path.join(dataDir,'ai.sqlite3'));const key=masterKey(dataDir,hadDatabase);db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
    const schemaVersion=Number(db.prepare('PRAGMA user_version').get().user_version||0);
    const hadAccessTable=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_access'").get();
    if(hadBusinessDatabase&&schemaVersion>=510&&!hadAccessTable)throw Error('账号授权表缺失，请恢复一致的原数据库备份后再启动。');
    if(schemaVersion>530)throw Error('该数据由更高版本班镜创建，请勿使用旧版打开。');
    if(hadBusinessDatabase&&schemaVersion<530){
      // Consistent SQLite snapshot before changing the existing database; only while holding our private data-directory lock.
      // Never replace past copies. The containing data directory has already passed owner/ACL checks.
      const backup=path.join(dataDir,'classlens-pre5.3-'+Date.now()+'-'+crypto.randomBytes(5).toString('hex')+'.sqlite3');
      db.prepare('VACUUM INTO ?').run(backup);
      protectUpgradeBackup(backup);
    }
    db.exec('BEGIN IMMEDIATE');
    try{db.exec(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));if(schemaVersion<510&&!hadAccessTable)db.exec("INSERT INTO account_access(user_id,status,strict_scope,updated_at) SELECT user_id,CASE WHEN disabled=1 THEN 'disabled' ELSE 'enabled' END,0,created_at FROM account_credentials");db.exec('PRAGMA user_version=530; COMMIT');}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
    if(process.platform!=='win32')fs.chmodSync(file,0o600)
    return {db,key,file,releaseLock};
  }catch(e){try{db?.close()}catch{}releaseLock();throw e}

}
module.exports={openDatabase,protectUpgradeBackup};
