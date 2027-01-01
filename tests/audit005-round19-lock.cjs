'use strict';
// Reproduce a short-lived unrelated Node service whose relative data path
// temporarily prevents the Windows inventory from proving a stale lock is free.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict'),cp=require('node:child_process');
if(process.platform!=='win32'){console.log('SKIP Windows inventory fixture');process.exit(0)}
const root=process.env.CLASSLENS_QA_ROOT||path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-r19-lock-'));
const data=path.join(tmp,'虚构班级'),lock=path.join(data,'server.lock');
const script=path.join(tmp,'legacy-server.cjs'),done=path.join(tmp,'done'),ready=path.join(tmp,'ready');
fs.writeFileSync(script,"const fs=require('node:fs');fs.writeFileSync('ready','ok');setInterval(()=>{if(fs.existsSync('done'))process.exit(0)},25);");
const native=cp.execFileSync;
let probes=0, stopAfterFirst=false, child=null;
// Observe the real query. Do not substitute any process inventory result.
cp.execFileSync=function(file,args,...rest){
 const answer=native.call(this,file,args,...rest);
 if(args.some(a=>a.includes('Get-CimInstance Win32_Process'))){
   probes++;
   if(stopAfterFirst&&probes===1)fs.writeFileSync(done,'stop');
 }
 return answer;
};
const {openDatabase}=require(path.join(root,'server/database.cjs'));
function cycle(){
 const session=openDatabase(data);
 try{session.db.prepare('SELECT 1').get()}finally{session.db.close();session.releaseLock()}
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function launch(dir){
 for(const file of [done,ready])if(fs.existsSync(file))fs.unlinkSync(file);
 child=cp.spawn(process.execPath,[script,'--data-dir',dir],{cwd:tmp,stdio:'ignore',windowsHide:true});
 for(let i=0;i<120&&!fs.existsSync(ready);i++)await wait(25);
 assert(fs.existsSync(ready),'temporary service not ready');
}
async function stop(){
 if(child&&child.exitCode===null){
  fs.writeFileSync(done,'stop');
  for(let i=0;i<160&&child.exitCode===null;i++)await wait(25);
  assert.equal(child.exitCode,0);
 }
 child=null;
}
(async()=>{
 try{
  cycle();
  await launch(data);
  const active=JSON.stringify({pid:child.pid,token:'fixture'});
  fs.writeFileSync(lock,active);
  assert.throws(cycle,/已有运行中的班镜服务/);
  assert.equal(fs.readFileSync(lock,'utf8'),active);
  await stop();
  console.log('PASS active same-directory service refused without changing lock');
  for(const sep of [path.sep,'/']){
   await launch(data+sep);
   const variant=JSON.stringify({pid:child.pid,token:'fixture-trailing-separator'});
   fs.writeFileSync(lock,variant);
   assert.throws(cycle,/已有运行中的班镜服务/,'same directory with trailing '+sep+' must still be busy');
   assert.equal(fs.readFileSync(lock,'utf8'),variant);
   await stop();
  }
  console.log('PASS same directory with trailing slash or backslash refused without changing lock');
  await launch('./different-data');
  fs.writeFileSync(lock,'');
  probes=0;stopAfterFirst=true;
  cycle();
  await stop();
  assert(probes>=2&&probes<=3,'expected bounded recheck after ambiguous inventory');
  assert(fs.readdirSync(data).some(n=>n.startsWith('server.lock.recovered-')));
  console.log('PASS zero-byte lock recovered after transient ambiguity, probes',probes);
  await launch('./different-data');
  probes=0;stopAfterFirst=false;
  fs.writeFileSync(lock,'');
  assert.throws(cycle,/数据目录锁无效/);
  assert.equal(fs.statSync(lock).size,0);
  assert(probes>0&&probes<=3);
  console.log('PASS persistent ambiguity refused, lock retained, probes',probes);
 }finally{
  cp.execFileSync=native;
  await stop();
  const resolved=fs.realpathSync(tmp);
  if(path.dirname(resolved).toLowerCase()===fs.realpathSync(os.tmpdir()).toLowerCase()&&path.basename(resolved).startsWith('classlens-r19-lock-'))fs.rmSync(resolved,{recursive:true,force:true,maxRetries:4});
 }
})().catch(e=>{console.error(e.message);process.exitCode=1});
