'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const baseline=process.env.AUDIT_BASELINE==='1',wait=ms=>new Promise(r=>setTimeout(r,ms));
let proc,base,passed=0,baselineFailures=[];
async function start(dir){const ready=path.join(dir,'ready.json');if(fs.existsSync(ready))fs.unlinkSync(ready);let stderr='';proc=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['pipe','ignore','pipe']});proc.stderr.on('data',d=>stderr+=d);for(let i=0;i<250;i++){if(proc.exitCode!==null)throw Error(stderr||'process exit');if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready)).url;return}await wait(100)}throw Error('server ready timeout')}
async function stop(){if(!proc||proc.exitCode!==null)return;const done=new Promise(r=>proc.once('exit',r));try{proc.stdin.write('shutdown\n')}catch{};await Promise.race([done,wait(4000)]);if(proc.exitCode===null){proc.kill();await done}}
async function http(method,url,body,cookie){const h={Origin:base};if(cookie)h.Cookie=cookie;if(body!==undefined)h['Content-Type']='application/json';const r=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}}
const post=(url,body,cookie)=>http('POST',url,body,cookie),put=(url,body,cookie)=>http('PUT',url,body,cookie),get=(url,cookie)=>http('GET',url,undefined,cookie);
const pw=(password,confirmPassword=password)=>({password,confirmPassword});
const school={username:'test_keeper',displayName:'验收校方',organization:'隔离虚构学校',classNames:['甲班'],gradeName:'甲年级'};
const role=(username,role_code,allowed_classes=[],allowed_subjects=[],allowed_grades=[])=>({username,displayName:username,role_code,allowed_classes,allowed_subjects,allowed_grades});
const login=(username,password)=>post('/api/auth/login',{username,password});
function check(name,actual,expected){if(actual===expected){passed++;console.log('PASS '+name)}else if(baseline){baselineFailures.push(name);console.log('BASELINE FAIL '+name+' actual='+actual+' expected='+expected)}else assert.equal(actual,expected,name)}
function ok(r,name){assert.equal(r.status,200,JSON.stringify({name,status:r.status,data:r.data}));return r}
(async()=>{try{
 await start(fs.mkdtempSync(path.join(os.tmpdir(),'audit004-authcred-')));
 const long='A!'+crypto.randomBytes(127).toString('hex');assert.equal(long.length,256);
 let keeper=ok(await post('/api/auth/setup',{...school,...pw(long)}),'setup');const rootId=keeper.data.user.user_id;
 check('登录不允许有超过256字符的密码尾缀', (await login(school.username,long+'EXTRA')).status,401);
 keeper=ok(await login(school.username,long),'login');
 const reset=await post('/api/auth/password',{currentPassword:long+'EXTRA',newPassword:'Z!9',confirmPassword:'Z!9'},keeper.cookie);
 check('本人改密不能以额外尾缀冒充原密码',reset.status,400);
 // Restore synthetic baseline-only state if the vulnerable implementation changed it.
 if(reset.status===200){keeper=ok(await post('/api/auth/password',{currentPassword:'Z!9',newPassword:long,confirmPassword:long},reset.cookie),'restore fixture')}
 const malformed='\ud800Q7',colliding='\ud801Q7';
 const bad1=await post('/api/auth/users',{...role('invalid_surrogate','grade_lead',[],[],['甲年级']),...pw(malformed)},keeper.cookie);
 check('开户拒绝不完整Unicode代理字符',bad1.status,400);
 if(bad1.status===200){check('无效UTF-16不同字符不得等价认证',(await login('invalid_surrogate',colliding)).status,401)}
 check('开户拒绝NUL控制字符密码',(await post('/api/auth/users',{...role('invalid_control','grade_lead',[],[],['甲年级']),...pw('Q!\0')},keeper.cookie)).status,400);
 const g=ok(await post('/api/auth/users',{...role('lead_user','grade_lead',[],[],['甲年级']),...pw('Q!7')},keeper.cookie),'create lead');
 const lead=ok(await login('lead_user','Q!7'),'grade login');
 const h=ok(await post('/api/auth/users',{...role('home_user','homeroom_teacher',['甲班']),...pw('X!8')},lead.cookie),'create class');
 const home=ok(await login('home_user','X!8'),'class login');
 const t=ok(await post('/api/auth/users',{...role('teach_user','subject_teacher',['甲班'],['数学']),...pw('Y@6')},home.cookie),'create teacher');
 const teacher=ok(await login('teach_user','Y@6'),'teacher login');
 const inaccessible=await put('/api/auth/users/'+rootId,{status:'disabled'},teacher.cookie);
 const absent=await put('/api/auth/users/'+crypto.randomUUID(),{status:'disabled'},teacher.cookie);
 check('无权限的教师不能以403/404差异枚举存在账号',absent.status,inaccessible.status);
 check('合法3字符教师仍真实登录并持久授权',teacher.data.user.role_code,'subject_teacher');
 await stop();
 await start(fs.mkdtempSync(path.join(os.tmpdir(),'audit004-authrate-')));
 ok(await post('/api/auth/setup',{...school,...pw('Q!7')}),'rate setup');
 let bad=0,blocked=false;
 for(let i=0;i<30;i++){
   const r=await login('unknown_'+i,'wrong');
   if(r.status===429){blocked=true;break}
   assert.equal(r.status,401);bad++;
   // A successful login to one own account must not reset the source-wide failed-login budget.
   if((i+1)%5===0){const legit=await login(school.username,'Q!7');if(legit.status===429){blocked=true;break}assert.equal(legit.status,200)}
 }
 check('已有账号成功登录不能重置整个来源的24次失败预算',blocked,true);
 if(!baseline)check('源预算在不超过24次失败后阻止继续喷洒',bad<=24,true);
 console.log('SUMMARY pass='+passed+' baselineFailures='+baselineFailures.length);
 if(!baseline&&baselineFailures.length)process.exitCode=1;
}catch(e){console.error(e);process.exitCode=1}finally{await stop()}})();
