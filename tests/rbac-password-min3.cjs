'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-password-min3-')),ready=path.join(dir,'ready.json'),wait=ms=>new Promise(r=>setTimeout(r,ms));
let proc,base,count=0;
const pw=(password,confirmPassword=password)=>({password,confirmPassword});
const setup={username:'school_min3',displayName:'验收校方',organization:'独立虚构学校',classNames:['虚构一班'],gradeName:'虚构初一'};
const scope=(username,role_code,allowed_classes=[],allowed_subjects=[],allowed_grades=[])=>({username,displayName:username,role_code,allowed_classes,allowed_subjects,allowed_grades});
function pass(label){console.log('PASS '+label);count++}
async function start(){if(fs.existsSync(ready))fs.unlinkSync(ready);let stderr='';proc=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['pipe','ignore','pipe']});proc.stderr.on('data',d=>stderr+=d);for(let i=0;i<250;i++){if(proc.exitCode!==null)throw Error(stderr||'process exit');if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready)).url;return}await wait(100)}throw Error('server ready timeout')}
async function stop(){if(!proc||proc.exitCode!==null)return;const done=new Promise(r=>proc.once('exit',r));try{proc.stdin.write('shutdown\n')}catch{};await Promise.race([done,wait(4000)]);if(proc.exitCode===null){proc.kill();await done}}
async function check(method,url,body,cookie,status=200,code){const h={Origin:base};if(cookie)h.Cookie=cookie;if(body!==undefined)h['Content-Type']='application/json';const r=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const data=await r.json();assert.equal(r.status,status,JSON.stringify({method,url,data}));if(code)assert.equal(data.code,code);return {data,cookie:r.headers.get('set-cookie')?.split(';')[0]}}
const post=(url,body,cookie,status,code)=>check('POST',url,body,cookie,status,code),put=(url,body,cookie,status,code)=>check('PUT',url,body,cookie,status,code),get=(url,cookie,status,code)=>check('GET',url,undefined,cookie,status,code);
const login=async(username,password,status=200,code)=>{const a=await post('/api/auth/login',{username,password},undefined,status,code);return {id:a.data.user?.user_id,cookie:a.cookie}};
(async()=>{try{
 await start();assert.equal((await get('/api/health')).data.version,require('../package.json').version);
 for(const short of ['A7','𠮷7'])await post('/api/auth/setup',{...setup,...pw(short)},undefined,400,'INVALID_PASSWORD');
 for(const weak of ['123','321','000','aaa','abc','qwe','password1234','aaaaaaaaaaaa'])await post('/api/auth/setup',{...setup,...pw(weak)},undefined,400,'WEAK_PASSWORD');
 await post('/api/auth/setup',{...setup,...pw('A7!','Q!7')},undefined,400,'PASSWORD_MISMATCH');
 await post('/api/auth/setup',{...setup,...pw(crypto.randomBytes(150).toString('hex'))},undefined,400,'INVALID_PASSWORD');
 assert((await post('/api/auth/setup',{...setup,...pw('A7!')})).cookie);
 await post('/api/auth/setup',{...setup,...pw('A7!')},undefined,409,'ALREADY_SETUP');let school=await login(setup.username,'A7!');
 pass('首次初始化：2字符及超长拒绝、3字符常见弱密拒绝、确认校验与3字符实际登录');
 const lead=scope('lead_min3','grade_lead',[],[],['虚构初一']);
 await post('/api/auth/register',{...lead,...pw('Q7')},undefined,400,'INVALID_PASSWORD');
 await post('/api/auth/register',{...lead,...pw('123')},undefined,400,'WEAK_PASSWORD');
 await post('/api/auth/register',{...lead,...pw('lead_min3')},undefined,400,'WEAK_PASSWORD');
 await post('/api/auth/register',{...lead,...pw('Q!7','A7!')},undefined,400,'PASSWORD_MISMATCH');
 const pending=await post('/api/auth/register',{...lead,...pw('Q!7')});assert.equal(pending.data.status,'pending');assert(!pending.cookie);
 await login(lead.username,'Q!7',403,'ACCOUNT_PENDING');await put('/api/auth/users/'+pending.data.user_id,{status:'enabled'},school.cookie);let grade=await login(lead.username,'Q!7');assert(grade.cookie);
 pass('注册：合法3字符仍需审批且可用，2字符/弱密/确认不一致均拦截');
 const home=scope('home_min3','homeroom_teacher',['虚构一班']);
 await post('/api/auth/users',{...home,...pw('Q7')},grade.cookie,400,'INVALID_PASSWORD');
 await post('/api/auth/users',{...home,...pw('aaa')},grade.cookie,400,'WEAK_PASSWORD');
 await post('/api/auth/users',{...home,...pw('𠮷Q7','Q!7')},grade.cookie,400,'PASSWORD_MISMATCH');
 await post('/api/auth/users',{...home,...pw('𠮷Q7')},grade.cookie);let homeroom=await login(home.username,'𠮷Q7');assert(homeroom.cookie);
 const teacher=scope('573','subject_teacher',['虚构一班'],['数学']);
 await post('/api/auth/users',{...teacher,...pw('573')},homeroom.cookie,400,'WEAK_PASSWORD');await post('/api/auth/users',{...teacher,...pw('582')},homeroom.cookie);let t=await login(teacher.username,'582');assert(t.cookie);
 await post('/api/auth/users',{...scope('attempt_root','grade_lead',[],[],['虚构初一']),...pw('Q!7')},t.cookie,403,'FORBIDDEN');
 pass('上级开户：3个Unicode字符/非连续数字3字符接受，确认/弱密/越级权限仍强制');
 await put('/api/auth/users/'+t.id,pw('X8'),homeroom.cookie,400,'INVALID_PASSWORD');await put('/api/auth/users/'+t.id,pw('321'),homeroom.cookie,400,'WEAK_PASSWORD');await put('/api/auth/users/'+t.id,pw('X!8','A7!'),homeroom.cookie,400,'PASSWORD_MISMATCH');await put('/api/auth/users/'+t.id,pw('X!8'),homeroom.cookie);
 assert.equal((await get('/api/auth/status',t.cookie)).data.authenticated,false);await login(teacher.username,'582',401,'BAD_CREDENTIALS');t=await login(teacher.username,'X!8');
 pass('上级重置密码：2拒绝、弱密拒绝、确认一致、合法3成功且旧会话撤销');
 const change=(newPassword,confirmPassword=newPassword)=>({currentPassword:'X!8',newPassword,confirmPassword});
 await post('/api/auth/password',change('Y6'),t.cookie,400,'INVALID_PASSWORD');await post('/api/auth/password',change('000'),t.cookie,400,'WEAK_PASSWORD');await post('/api/auth/password',change('Y@6','A7!'),t.cookie,400,'PASSWORD_MISMATCH');assert((await post('/api/auth/password',change('Y@6'),t.cookie)).cookie);
 assert.equal((await get('/api/auth/status',t.cookie)).data.authenticated,false);await login(teacher.username,'X!8',401,'BAD_CREDENTIALS');t=await login(teacher.username,'Y@6');
 pass('本人改密：2拒绝、弱密拒绝、确认、合法3与旧会话撤销');
 const longPw='仍建议为学校设置长口令 '+crypto.randomBytes(12).toString('hex');await post('/api/auth/users',{...scope('long_legacy_53','subject_teacher',['虚构一班'],['数学']),...pw(longPw)},homeroom.cookie);
 await stop();await start();assert((await login(setup.username,'A7!')).cookie);assert((await login(teacher.username,'Y@6')).cookie);assert((await login('long_legacy_53',longPw)).cookie);
 pass('重启持久化：合法3字符、历史长度12+长口令均可实际登录');
 console.log('PASS '+count+' password policy boundary scenarios');
}catch(e){console.error(e);process.exitCode=1}finally{await stop()}})();
