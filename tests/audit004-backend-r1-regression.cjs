'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const wait=ms=>new Promise(r=>setTimeout(r,ms)),dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-r1-backend-')),ready=path.join(dir,'ready.json');
const child=(file=ready)=>{const p=spawn(process.execPath,[path.join(__dirname,'../server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',file],{windowsHide:true,stdio:['pipe','ignore','pipe']});p.err='';p.stderr.on('data',d=>p.err+=d);return p};
async function start(){if(fs.existsSync(ready))fs.unlinkSync(ready);const p=child();for(let i=0;i<150;i++){if(p.exitCode!==null)throw Error(p.err);if(fs.existsSync(ready))return {p,base:JSON.parse(fs.readFileSync(ready)).url};await wait(100)}p.kill();throw Error('启动超时')}
async function stop(p){if(!p||p.exitCode!==null)return;const done=new Promise(r=>p.once('exit',r));p.stdin.write('shutdown\n');await Promise.race([done,wait(2000)]);if(p.exitCode===null){p.kill();await done}}
let base,server;const passed=[];
const check=(name)=>{passed.push(name);console.log('PASS',name)};
async function request(method,route,body,auth,status=200){const h={Origin:base};if(auth)h.Cookie=auth;if(body!==undefined)h['Content-Type']='application/json';const r=await fetch(base+route,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const data=await r.json();assert.equal(r.status,status,JSON.stringify({route,status:r.status,expected:status,data}));return {data,cookie:r.headers.get('set-cookie')?.split(';')[0]}}
const post=(p,b,a,s)=>request('POST',p,b,a,s),put=(p,b,a,s)=>request('PUT',p,b,a,s),get=(p,a,s)=>request('GET',p,undefined,a,s),del=(p,a,s)=>request('DELETE',p,undefined,a,s);
const pw='Qa!1234',pc={password:pw,confirmPassword:pw};
const role=(username,role_code,allowed_classes=[],allowed_subjects=[],allowed_grades=[])=>({username,displayName:username,role_code,allowed_classes,allowed_subjects,allowed_grades,...pc});
const login=(u,s=200)=>post('/api/auth/login',{username:u,password:pw},undefined,s);
(async()=>{try{
 ({p:server,base}=await start());const a=await post('/api/auth/setup',{username:'r1_root',displayName:'管理员',organization:'合成测试学校',classNames:['甲班','乙班'],gradeName:'一年级',...pc});const A=a.cookie;
 await post('/api/auth/users',role('r1_grade','grade_lead',[],[],['一年级']),A);const G=(await login('r1_grade')).cookie;
 await post('/api/auth/users',role('r1_home','homeroom_teacher',['甲班']),G);const H=(await login('r1_home')).cookie;
 const first=await post('/api/auth/users',role('r1_teacher','subject_teacher',['甲班'],['数学']),H);const T=(await login('r1_teacher')).cookie;
 await post('/api/auth/users',role('r1_peer','subject_teacher',['甲班'],['数学']),H);const P=(await login('r1_peer')).cookie;
 const rule={fullScore:100,lowScore:40,passScore:60,excellentScore:90,weight:1};
 for(const b of [{subjectRules:{数学:null}},{subjectRules:{数学:{...rule,lowScore:70}}},{analysisRules:{enableScaleConversion:'true'}},{analysisRules:{retentionDays:-1}},{alertThresholds:{continuousDropExams:1.5}},{organization:{org_id:'other'}},{organization:{name:''}},{subjectRules:{'<svg>':rule}}])await put('/api/settings',b,A,400);
 await put('/api/settings',{subjectRules:{数学:rule},analysisRules:{retentionDays:365,enableScaleConversion:true},organization:{name:'合成测试学校'}},A);check('R1-03 设置字段、边界、排序、组织标识及学科名');
 const file={name:'sample.pdf',type:'application/pdf',data:Buffer.from('%PDF-1.4\nsynthetic').toString('base64')};
 await post('/api/files',{...file,className:'',subject:''},T,403);
 const id=(await post('/api/files',{...file,className:'甲班',subject:'数学'},T)).data.file.id;
 const db=new DatabaseSync(path.join(dir,'classlens.sqlite3'));db.prepare('UPDATE business_files SET created_at=? WHERE id=?').run(new Date(Date.now()-26*3600*1000).toISOString(),id);db.close();
 await get('/api/files/'+id,T,403);await del('/api/files/'+id,P,403);await del('/api/files/'+id,T);
 const id2=(await post('/api/files',{...file,className:'甲班',subject:'数学'},T)).data.file.id;await del('/api/files/'+id2,A);check('R1-04 暂存文件范围、过期、所有者和管理员清理');
 const todo=(await post('/api/todos',{class_name:'甲班',subject:'数学',title:'私有任务',priority_reason:'a'.repeat(2000)},T)).data.todo;assert.equal(todo.priority_reason.length,2000);
 await post('/api/todos',{class_name:'甲班',subject:'数学',title:'说明过长',priority_reason:'a'.repeat(2001)},T,400);
 const prep=(await post('/api/teaching/preps/draft',{class_name:'甲班',subject:'数学',topic:'私有教案',content:'教师甲正文'},T)).data.prep;
 const plan=(await post('/api/teaching/plans',{class_name:'甲班',subject:'数学',unit_title:'私有计划',planned_hours:4},T)).data.plan;
 assert(!(await get('/api/todos',P)).data.todos.some(x=>x.todo_id===todo.todo_id));assert(!(await get('/api/teaching/preps',P)).data.preps.some(x=>x.prep_id===prep.prep_id));assert((await get('/api/teaching/plans',P)).data.plans.some(x=>x.plan_id===plan.plan_id));assert((await get('/api/todos',H)).data.todos.some(x=>x.todo_id===todo.todo_id));
 await del('/api/todos/'+todo.todo_id,P,403);await put('/api/teaching/preps/'+prep.prep_id,{status:'READY'},P,403);await del('/api/teaching/plans/'+plan.plan_id,P,403);
 await put('/api/todos/'+todo.todo_id,{status:'DONE'},T);await put('/api/teaching/preps/'+prep.prep_id,{status:'READY'},H);check('R1-05 同级拒绝修改，创建者及所属上级允许；R2-03 待办2000字边界');
 await put('/api/auth/grades',{grade_name:'一年级',classes:['乙班']},A);
 assert.equal((await get('/api/auth/status',H)).data.authenticated,false);assert.equal((await get('/api/auth/status',T)).data.authenticated,false);
 const h=await login('r1_home'),t=await login('r1_teacher');assert.deepEqual(h.data.user.allowed_classes,[]);assert.deepEqual(t.data.user.allowed_classes,[]);await get('/api/students/roster?className='+encodeURIComponent('甲班'),h.cookie,403);
 // Root can safely disable orphaned scoped accounts but cannot gain general creation powers.
 await put('/api/auth/users/'+first.data.user.user_id,{displayName:'越级修改'},A,403);
 await put('/api/auth/users/'+first.data.user.user_id,{status:'disabled'},A);check('R1-06 移出年级撤销会话及有效班级、失管账号可停用');
 for(let i=0;i<24;i++)await post('/api/auth/login',{username:'fake'+i,password:'wrong'},undefined,401);
 await post('/api/auth/login',{username:'fake25',password:'wrong'},undefined,429);await login('r1_root');check('R1-15 24次未知账号失败后拒绝错误登录，正确校方登录仍成功');
 const other=child(path.join(dir,'other.json'));await new Promise(r=>other.once('exit',r));assert.notEqual(other.exitCode,0);assert(!fs.existsSync(path.join(dir,'other.json')));check('R1-17 活服务持锁时第二实例拒绝启动');
 await stop(server);server=null;fs.writeFileSync(path.join(dir,'server.lock'),'');
 ({p:server,base}=await start());assert(fs.readdirSync(dir).some(f=>f.startsWith('server.lock.recovered-')));assert.equal((await get('/api/auth/status',A)).data.authenticated,true);check('R1-17 空损坏锁自动保留原件并恢复，原会话仍有效');
 console.log('SUMMARY',passed.length);
}catch(e){console.error(e);process.exitCode=1}finally{await stop(server)}})();

