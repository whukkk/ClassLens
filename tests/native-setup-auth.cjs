'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-native-setup-')),ready=path.join(root,'ready.json'),token=crypto.randomBytes(32).toString('hex');
const password='Audit!'+crypto.randomBytes(18).toString('hex');
let proc,base;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function req(method,route,body){let r=await fetch(base+route,{method,headers:{Origin:base,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});return {status:r.status,body:await r.json()}}
(async()=>{try{
  proc=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',root,'--port','0','--ready-file',ready,'--parent-owned'],{env:{...process.env,CLASSLENS_SETUP_TOKEN:token},stdio:['pipe','ignore','pipe'],windowsHide:true});let errors='';proc.stderr.on('data',d=>errors+=d);
  for(let i=0;i<200;i++){if(proc.exitCode!==null)throw Error('native backend exited '+errors);if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready,'utf8')).url;break}await wait(100)}
  assert(base);
  const form={username:'native_root',password,confirmPassword:password,displayName:'隔离测试校方',organization:'虚构学校',gradeName:'初一',classNames:['一班']};
  const s=await req('GET','/api/auth/status');assert.equal(s.body.needsSetup,true);
  assert.equal((await req('POST','/api/auth/setup',form)).status,403);
  assert.equal((await req('POST','/api/auth/setup',{...form,setupToken:'0'.repeat(64)})).status,403);
  assert.equal((await req('GET','/api/auth/status')).body.needsSetup,true);
  const valid=await req('POST','/api/auth/setup',{...form,setupToken:token});assert.equal(valid.status,200,JSON.stringify(valid.body));
  assert.equal((await req('GET','/api/auth/status')).body.needsSetup,false);
  assert.equal((await req('POST','/api/auth/setup',{...form,setupToken:token})).status,409);
  console.log('PASS native parent-owned first setup token: absent/wrong rejected; trusted token creates exactly one root; repeat rejects; no real data');
 }catch(e){console.error(e);process.exitCode=1}finally{if(proc&&proc.exitCode===null){proc.stdin.end('shutdown\n');await Promise.race([new Promise(r=>proc.once('exit',r)),wait(7000)]);if(proc.exitCode===null)proc.kill();}}})();
