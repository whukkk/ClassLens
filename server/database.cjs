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
  const script="$ErrorActionPreference='Stop';$j=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=[string]$j.path;$attrs=[IO.File]::GetAttributes($p);if(($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'No reparse point allowed for data directory'};$who=[Security.Principal.WindowsIdentity]::GetCurrent().User;$ids=@($who.Value,'S-1-5-18','S-1-5-32-544');$a=[IO.Directory]::GetAccessControl($p);if($j.owned){$a.SetAccessRuleProtection($true,$false);foreach($x in @($a.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))){$a.RemoveAccessRuleSpecific($x)};foreach($id in $ids){$sid=[Security.Principal.SecurityIdentifier]::new($id);$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow);$a.AddAccessRule($rule)};[IO.Directory]::SetAccessControl($p,$a)};$a=[IO.Directory]::GetAccessControl($p);foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $ids -notcontains $rule.IdentityReference.Value){throw 'Unexpected directory access rule'}};foreach($name in @('classlens.sqlite3','classlens.sqlite3-wal','classlens.sqlite3-shm','ai.sqlite3','ai.sqlite3-wal','ai.sqlite3-shm','events.sqlite3','events.sqlite3-wal','events.sqlite3-shm','model-master-key.dpapi','server.lock')){$f=[IO.Path]::Combine($p,$name);if([IO.File]::Exists($f)){$attrs=[IO.File]::GetAttributes($f);if(($attrs -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'No reparse point for sensitive file'};foreach($rule in [IO.File]::GetAccessControl($f).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $ids -notcontains $rule.IdentityReference.Value){throw 'Unexpected sensitive file access rule'}}}};[Console]::Write('OK')";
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
  if(owned&&!fs.existsSync(path.join(dataDir,'.classlens-managed')))fs.writeFileSync(path.join(dataDir,'.classlens-managed'),'ClassLens local data', {flag:'wx',mode:0o600});
  const lock=path.join(dataDir,'server.lock');let locked=false,db=null;
  function acquire(){try{fs.writeFileSync(lock,JSON.stringify({pid:process.pid}),{flag:'wx',mode:0o600});locked=true;}catch(e){if(e.code!=='EEXIST')throw e;let pid=0;try{pid=Number(JSON.parse(fs.readFileSync(lock,'utf8')).pid)}catch{}if(pid>0){try{process.kill(pid,0);throw Error('此数据目录已有运行中的班镜服务。请关闭原窗口后再启动。')}catch(ex){if(ex.code!=='ESRCH')throw ex;}}else throw Error('数据目录锁无效，请由维护人员核实原服务是否已关闭。');fs.unlinkSync(lock);fs.writeFileSync(lock,JSON.stringify({pid:process.pid}),{flag:'wx',mode:0o600});locked=true;}}
  function releaseLock(){if(!locked)return;try{const rec=JSON.parse(fs.readFileSync(lock,'utf8'));if(rec.pid===process.pid)fs.unlinkSync(lock);}catch{}locked=false;}
  const file=path.join(dataDir,'classlens.sqlite3');
  try{acquire();const hadBusinessDatabase=fs.existsSync(file),hadDatabase=hadBusinessDatabase||fs.existsSync(path.join(dataDir,'ai.sqlite3'));const key=masterKey(dataDir,hadDatabase);db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
    const schemaVersion=Number(db.prepare('PRAGMA user_version').get().user_version||0);
    if(schemaVersion>530)throw Error('该数据由更高版本班镜创建，请勿使用旧版打开。');
    if(hadBusinessDatabase&&schemaVersion<530){
      // Consistent SQLite snapshot before changing the existing database; only while holding our private data-directory lock.
      // Never replace past copies. The containing data directory has already passed owner/ACL checks.
      const backup=path.join(dataDir,'classlens-pre5.3-'+Date.now()+'-'+crypto.randomBytes(5).toString('hex')+'.sqlite3');
      db.prepare('VACUUM INTO ?').run(backup);
      protectUpgradeBackup(backup);
    }
    db.exec('BEGIN IMMEDIATE');
    try{db.exec(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));db.exec('PRAGMA user_version=530; COMMIT');}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
    if(process.platform!=='win32')fs.chmodSync(file,0o600)
    return {db,key,file,releaseLock};
  }catch(e){try{db?.close()}catch{}releaseLock();throw e}

}
module.exports={openDatabase,protectUpgradeBackup};
