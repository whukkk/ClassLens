'use strict';
// 5.1 independent end-to-end HTTP test: isolated data and fictional users; no live model or customer data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-rbac-qa-')),ready=path.join(dir,'ready.json');
const password='Qa-Strong!'+crypto.randomBytes(18).toString('hex'),g1='初一',g2='初二',c1='初一一班',c2='初一二班',c3='初二一班',s1='数学',s2='英语';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let proc,base,logs='',passed=0,failed=0;const results=[];
const school={},lead={},lead2={},manager={},manager2={},teacher={},teacher2={},pending={},rejected={},anon={};
const redact=x=>String(x).replaceAll(password,'[REDACTED]');
function result(name,status,detail=''){const x={name,status,detail:redact(detail)};results.push(x);if(status==='PASS')passed++;if(status==='FAIL')failed++;console.log('['+status+'] '+name+(detail?' : '+redact(detail):''));}
async function step(name,fn){try{const d=await fn();result(name,'PASS',d||'');}catch(e){result(name,'FAIL',e.stack||e.message);throw e}}
async function start(){logs='';if(fs.existsSync(ready))fs.unlinkSync(ready);proc=spawn(process.execPath,[path.join(root,'server/server.cjs'),'--data-dir',dir,'--ready-file',ready,'--port','0'],{windowsHide:true,stdio:['pipe','pipe','pipe']});for(const s of [proc.stdout,proc.stderr])s.on('data',b=>{logs+=redact(b.toString());logs=logs.slice(-2000)});for(let i=0;i<250;i++){if(proc.exitCode!==null)throw Error('server exited: '+logs);if(fs.existsSync(ready)){try{base=JSON.parse(fs.readFileSync(ready)).url;if((await fetch(base+'/api/health',{signal:AbortSignal.timeout(1500)})).ok)return;}catch{}}await delay(100)}throw Error('startup timed out '+logs)}
async function stop(){if(!proc||proc.exitCode!==null||proc.signalCode!==null)return;const exited=new Promise(r=>proc.once('exit',r));try{proc.stdin.end('shutdown\n')}catch{}await Promise.race([exited,delay(2500)]);if(proc.exitCode===null&&proc.signalCode===null){proc.kill();await Promise.race([exited,delay(3000)])}}
async function req(method,url,body,jar=anon,extra={}){let h={Origin:base,...extra};if(jar.cookie)h.Cookie=jar.cookie;if(body!==undefined)h['Content-Type']='application/json';const resp=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const cs=resp.headers.getSetCookie();if(cs.length)jar.cookie=cs.map(c=>c.split(';')[0]).join('; ');const type=resp.headers.get('content-type')||'';const data=type.includes('json')?await resp.json():Buffer.from(await resp.arrayBuffer());return{status:resp.status,ok:resp.ok,data,headers:resp.headers}}
function ok(r,label='request'){assert(r.ok,label+' HTTP '+r.status+': '+redact(JSON.stringify(r.data)).slice(0,700));return r.data}
function reject(r,label='request',codes=[400,401,403,404,409,422,429]){assert(codes.includes(r.status),label+' should deny; got '+r.status+' '+redact(JSON.stringify(r.data)).slice(0,300));return r.data}
const get=(u,j,headers)=>req('GET',u,undefined,j,headers),post=(u,b,j)=>req('POST',u,b,j),put=(u,b,j)=>req('PUT',u,b,j),q=o=>'?'+new URLSearchParams(o);
const auth=(username,role,classes=[],subjects=[],grades=[])=>({username,password,confirmPassword:password,displayName:username,role_code:role,allowed_classes:classes,allowed_subjects:subjects,allowed_grades:grades});
const login=async(j,u,pass=password)=>{const r=await post('/api/auth/login',{username:u,password:pass},j);ok(r,'login '+u);assert(j.cookie,'login did not establish session');return r.data};
const create=async(j,body)=>{const r=ok(await post('/api/auth/users',body,j),'create '+body.username);assert(r.user?.user_id,'create returned no id');return r.user};
const users=async j=>{const r=ok(await get('/api/auth/users',j));assert(Array.isArray(r.users));return r.users};
const bootstrap=async j=>ok(await get('/api/bootstrap',j));
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ZsAAAAASUVORK5CYII=';
let L,L2,M,M2,T,T2,student1,student2,student3,emptyStudent,exam,apply1,apply2,stale;
async function avg(j,cl=c1,sub=s1){const x=ok(await get('/api/analysis/class'+q({examId:exam,className:cl,subject:sub}),j));return x.overview.avgRate}
async function applyScore(n){const x=ok(await post('/api/v4/corrections',{examId:exam,studentUid:student1,subject:s1,score:n,status:'PRESENT',reason:'独立验收修改申请',proof:{name:'fictional-evidence.png',data:png}},teacher));assert(x.item?.id);assert.equal(x.item.decision,'PENDING');return x.item.id}
async function approvals(j,filters={}){const x=ok(await get('/api/v4/corrections'+q(filters),j));const list=x.items||x.corrections||x;assert(Array.isArray(list),'invalid corrections list');return list}
async function ensureRole(j,role,classes){const b=await bootstrap(j);assert.equal(b.currentUser.role_code,role);assert.deepEqual([...b.classes].sort(),[...classes].sort())}
(async()=>{try{
 await start();
 await step('新用户注册不等同校方初始化；密码强度/确认严格校验',async()=>{
  reject(await post('/api/auth/register',auth('rogue_school','school_admin',['*'],['*'],['*']),anon),'unauthorized root registration');
  for(const pw of ['123456','123456789012','password1234','aaaaaaaaaaaa'])reject(await post('/api/auth/setup',{username:'school_test',password:pw,confirmPassword:pw,displayName:'测试校方',organization:'虚构学校',classNames:[c1,c2],gradeName:g1},anon),'weak '+pw);
  reject(await post('/api/auth/setup',{username:'school_test',password,confirmPassword:password+'x',displayName:'测试校方',organization:'虚构学校',classNames:[c1,c2],gradeName:g1},anon),'password mismatch');
  const setup=ok(await post('/api/auth/setup',{username:'school_test',password,confirmPassword:password,displayName:'测试校方',organization:'虚构学校',classNames:[c1,c2],gradeName:g1},school),'real initial setup');assert(school.cookie||setup.user);if(!school.cookie)await login(school,'school_test');
  await ensureRole(school,'school_admin',[c1,c2]);reject(await post('/api/auth/setup',{username:'rogue_second',password,confirmPassword:password,displayName:'不能再次初始化',organization:'虚构学校',classNames:[c3],gradeName:g2},anon),'repeat setup');
  assert.equal((await get('/api/bootstrap',anon)).status,401);
 });
 await step('年级分组受校方控制；三个申请身份由上级审核',async()=>{
  ok(await post('/api/classes',{name:c3},school));ok(await put('/api/auth/grades',{grade_name:g2,classes:[c3]},school));
  const opts=ok(await get('/api/auth/registration-options',anon));assert(opts.grades.some(g=>g.grade_name===g1&&g.classes.includes(c1)&&g.classes.includes(c2)));assert(opts.grades.some(g=>g.grade_name===g2&&g.classes.includes(c3)));
  reject(await post('/api/auth/register',auth('rogue_role','school_admin',['*'],['*'],['*']),{}),'role selection cannot create root');
  reject(await post('/api/auth/register',auth('rogue_group','grade_lead',[c3],[],['伪造年级']),{}),'invented grade');
  const r=ok(await post('/api/auth/register',auth('lead_test','grade_lead',[],[],[g1]),pending));assert.equal(r.status,'pending');assert(r.user_id);assert(!pending.cookie,'registration created session');
  reject(await post('/api/auth/login',{username:'lead_test',password},pending),'pending login');assert.equal((await get('/api/bootstrap',pending)).status,401);
  const p=(await users(school)).find(x=>x.user_id===r.user_id);assert(p);assert.equal(p.status,'pending');
  ok(await put('/api/auth/users/'+r.user_id,{status:'enabled'},school),'approve lead');await login(lead,'lead_test');L=r.user_id;await ensureRole(lead,'grade_lead',[c1,c2]);
  L2=(await create(school,auth('lead_other','grade_lead',[],[],[g2]))).user_id;await login(lead2,'lead_other');await ensureRole(lead2,'grade_lead',[c3]);
  const reg=ok(await post('/api/auth/register',auth('manager_request','homeroom_teacher',[c1],[],[g1]),{}));assert.equal(reg.status,'pending');
  reject(await put('/api/auth/users/'+reg.user_id,{status:'enabled'},lead2),'cross-grade approval');
  ok(await put('/api/auth/users/'+reg.user_id,{status:'enabled'},lead),'grade lead approves class manager');await login(manager,'manager_request');M=reg.user_id;await ensureRole(manager,'homeroom_teacher',[c1]);
  M2=(await create(lead,auth('manager_other','homeroom_teacher',[c2],[],[g1]))).user_id;await login(manager2,'manager_other');await ensureRole(manager2,'homeroom_teacher',[c2]);
  const t=ok(await post('/api/auth/register',auth('math_request','subject_teacher',[c1],[s1],[g1]),{}));assert.equal(t.status,'pending');
  reject(await post('/api/auth/login',{username:'math_request',password},{}),'pending teacher login');
  reject(await put('/api/auth/users/'+t.user_id,{status:'enabled'},manager2),'wrong class manager approval');
  ok(await put('/api/auth/users/'+t.user_id,{status:'enabled'},manager),'correct manager approval');T=t.user_id;await login(teacher,'math_request');await ensureRole(teacher,'subject_teacher',[c1]);
  T2=(await create(manager2,auth('math_other','subject_teacher',[c2],[s1],[g1]))).user_id;await login(teacher2,'math_other');
  const rr=ok(await post('/api/auth/register',auth('teacher_rejected','subject_teacher',[c1],[s2],[g1]),rejected));assert.equal(rr.status,'pending');reject(await put('/api/auth/users/'+rr.user_id,{status:'rejected'},manager),'reject must provide reason');ok(await put('/api/auth/users/'+rr.user_id,{status:'rejected',approval_reason:'验收：无任课授权'},manager));reject(await post('/api/auth/login',{username:'teacher_rejected',password},rejected),'rejected login');
 });
 await step('严格账号权限与角色、班级、学科防伪造',async()=>{
  reject(await post('/api/auth/users',auth('promote_me','grade_lead',[],[],[g1]),manager),'manager cannot create leader');
  reject(await post('/api/auth/users',auth('wrong_class','subject_teacher',[c2],[s1],[g1]),manager),'manager cannot create another class teacher');
  reject(await post('/api/auth/users',auth('wrong_grade','homeroom_teacher',[c3],[],[g2]),lead),'leader cannot create another grade manager');
  reject(await post('/api/auth/users',auth('make_root','school_admin',['*'],['*'],['*']),lead),'leader cannot create root');
  reject(await post('/api/auth/users',auth('mine','subject_teacher',[c1],[s1],[g1]),teacher),'teacher cannot create');
  reject(await put('/api/auth/users/'+T,{role_code:'school_admin',allowed_classes:['*'],allowed_subjects:['*']},teacher),'self privilege escalation');
  reject(await put('/api/auth/users/'+T,{allowed_classes:[c2],allowed_subjects:[s1]},manager),'manager cannot assign other class');
  reject(await put('/api/auth/grades',{grade_name:g2,classes:[c1,c2,c3]},lead),'leader cannot alter grade map');
  const spoof=ok(await get('/api/bootstrap',teacher,{'x-user-id':L,'x-active-role':'school_admin'}));assert.equal(spoof.currentUser.role_code,'subject_teacher');assert.deepEqual(spoof.classes,[c1]);
  const lm=await users(lead),mm=await users(manager);assert(lm.some(u=>u.user_id===T)&&lm.some(u=>u.user_id===M2));assert(!lm.some(u=>u.user_id===L2));assert(mm.some(u=>u.user_id===T));assert(!mm.some(u=>u.user_id===T2));
 });
 await step('实际数据库考试78分；班级与学科范围隔离',async()=>{
  async function roster(n,no,cl,gr){const x=ok(await post('/api/students/roster',{name:n,no,className:cl,gradeName:gr},school));return x.student.student_uid}
  student1=await roster('验收甲','QA-101',c1,g1);student2=await roster('验收乙','QA-102',c2,g1);student3=await roster('验收丙','QA-103',c3,g2);emptyStudent=await roster('待录分丁','QA-104',c1,g1);
  const x=ok(await post('/api/v45/intake/save',{title:'权限验收期中',date:'2026-12-20',type:'期中',classes:[c1,c2,c3],subjects:[{name:s1,full:100},{name:s2,full:100}],newStudents:[],scores:[{uid:student1,subject:s1,status:'PRESENT',score:78},{uid:student1,subject:s2,status:'PRESENT',score:90},{uid:student2,subject:s1,status:'PRESENT',score:68},{uid:student3,subject:s1,status:'PRESENT',score:58}],papers:[]},school));exam=x.exam.exam_id;assert(exam);
  assert.equal(await avg(teacher),78);assert.equal(await avg(manager),78);assert.equal(await avg(lead,c2),68);assert.equal(await avg(lead2,c3),58);
  reject(await get('/api/students/'+student2,teacher),'teacher cross-class');
  reject(await get('/api/students/'+student3,lead),'leader cross-grade');
  reject(await get('/api/analysis/class'+q({examId:exam,className:c1,subject:s2}),teacher),'teacher cross subject',[403]);
  reject(await get('/api/analysis/class'+q({examId:exam,className:c2,subject:s1}),teacher),'teacher cross class',[403]);
  reject(await get('/api/analysis/class'+q({examId:exam,className:c2,subject:s1}),manager),'manager cross class',[403]);
  reject(await get('/api/analysis/class'+q({examId:exam,className:c3,subject:s1}),lead),'leader cross grade',[403]);
  for(const [j,cl,sub] of [[teacher,c2,s1],[teacher,c1,s2],[manager,c2,s1],[lead,c3,s1]])reject(await get('/api/reports/export'+q({format:'csv',examId:exam,className:cl,subject:sub}),j),'export out of scope',[403,404]);
 });
 await step('默认 ALL / 未指定过滤器也不能泄露他班他科；真实查询、导入预览及导出',async()=>{
  const b=await bootstrap(teacher),e=b.exams.find(x=>x.exam_id===exam);assert(e);assert.deepEqual(e.classes,[c1]);assert.equal(e.class_name,c1);assert.deepEqual(Object.keys(e.subjects),[s1]);
  const ctx=ok(await get('/api/v45/intake/context'+q({examId:exam}),teacher));assert.deepEqual(ctx.classes,[c1]);assert.deepEqual(ctx.subjects.map(x=>x.name),[s1]);assert(ctx.roster.every(x=>x.className===c1));assert(ctx.scores.every(x=>x.subject===s1&&[student1,emptyStudent].includes(x.uid)));
  assert.deepEqual(ctx.exam.classes,[c1]);assert.equal(ctx.exam.class_name,c1);assert.deepEqual(Object.keys(ctx.exam.subjects),[s1]);
  const student=ok(await get('/api/students/'+student1+q({examId:exam}),teacher));assert(student.exam);assert.deepEqual(student.exam.classes,[c1]);assert.deepEqual(Object.keys(student.exam.subjects),[s1]);assert(student.subjectDetails.every(x=>x.subject===s1));
  const roster=ok(await get('/api/students/roster',teacher)).students;assert(roster.every(x=>x.class_name===c1));assert(!roster.some(x=>x.student_uid===student2||x.student_uid===student3));
  const a=ok(await get('/api/analysis/class'+q({examId:exam,className:'ALL',subject:'ALL'}),teacher));assert.equal(a.overview.avgRate,78);const aj=JSON.stringify(a);assert(!aj.includes(student2)&&!aj.includes(student3)&&!aj.includes('验收乙')&&!aj.includes('验收丙'),'unfiltered class analysis leaks other class identifiers');
  const second=ok(await post('/api/v45/intake/save',{title:'权限验收第二次考试',date:'2026-12-19',type:'期中',classes:[c1,c2,c3],subjects:[{name:s1,full:100},{name:s2,full:100}],newStudents:[],scores:[{uid:student1,subject:s1,status:'PRESENT',score:77},{uid:student1,subject:s2,status:'PRESENT',score:91},{uid:student2,subject:s1,status:'PRESENT',score:67},{uid:student3,subject:s1,status:'PRESENT',score:57}],papers:[]},school)).exam.exam_id;
  const m=ok(await get('/api/analysis/multi'+q({examIds:JSON.stringify([exam,second]),className:'ALL',subject:'ALL'}),teacher));const mj=JSON.stringify(m);assert(!mj.includes(student2)&&!mj.includes(student3)&&!mj.includes('验收乙')&&!mj.includes('验收丙'),'multi exam leaks other class identifiers');
  const down=await get('/api/reports/export'+q({format:'csv',examId:exam,className:'ALL',subject:'ALL'}),teacher);const csv=ok(down).toString('utf8');assert(!csv.includes('验收乙')&&!csv.includes('验收丙')&&!csv.includes(c2)&&!csv.includes(c3)&&!csv.includes(s2),'default CSV export includes unauthorized class or subject');
  const csvText='学号,姓名,年级,班级,考试名称,考试日期,数学(100)\nQA-102,验收乙,'+g1+','+c2+',越权考试,2026-12-22,99';
  reject(await post('/api/import/preview',{text:csvText,fileName:'scope-test.csv'},teacher),'cross class CSV import preview',[403]);
 });
 await step('学科教师仅首录未存在成绩，不得直接覆盖正式成绩/批量绕过',async()=>{
  reject(await put('/api/scores',{examId:exam,studentUid:student1,subject:s1,score:83,status:'PRESENT',reason:'企图直改'},teacher),'teacher direct formal grade overwrite');
  reject(await put('/api/scores',{examId:exam,studentUid:student1,subject:s2,score:83,status:'PRESENT',reason:'越科'},teacher),'cross subject overwrite');
  reject(await put('/api/scores',{examId:exam,studentUid:student2,subject:s1,score:83,status:'PRESENT',reason:'越班'},teacher),'cross class overwrite');
  reject(await post('/api/v45/intake/save',{examId:exam,classes:[c1],subjects:[{name:s1,full:100}],newStudents:[],scores:[{uid:student1,subject:s1,status:'PRESENT',score:83}],papers:[]},teacher),'intake bypass');
  assert.equal(await avg(teacher),78,'unapproved mutation altered official record');
  // A separate exam tests authorized first entry without changing the avg for the required 78→83 story.
  const x=ok(await post('/api/v45/intake/save',{title:'未录成绩验收',date:'2026-12-21',type:'月考',classes:[c1],subjects:[{name:s1,full:100}],newStudents:[],scores:[{uid:emptyStudent,subject:s1,score:77,status:'PRESENT'}],papers:[]},teacher));const e=x.exam.exam_id;
  // Initial authorized grade was written by the actual intake route above.
  const v=ok(await get('/api/analysis/class'+q({examId:e,className:c1,subject:s1}),teacher));assert.equal(v.overview.avgRate,77);
  reject(await post('/api/v45/intake/save',{examId:e,classes:[c1],subjects:[{name:s1,full:100}],newStudents:[],scores:[{uid:emptyStudent,subject:s1,score:79,status:'PRESENT'}],papers:[]},teacher),'second submission must use correction');
  reject(await put('/api/scores',{examId:e,studentUid:emptyStudent,subject:s1,score:79,status:'PRESENT'},manager),'authorized direct correction still requires reason');
  ok(await put('/api/scores',{examId:e,studentUid:emptyStudent,subject:s1,score:79,status:'PRESENT',reason:'班管独立核实首录分'},manager));
  const corrected=ok(await get('/api/analysis/class'+q({examId:e,className:c1,subject:s1}),teacher));assert.equal(corrected.overview.avgRate,79);
 });
 await step('78→83：驳回保留78；二班、年级、校方、本人不能代批',async()=>{
  apply1=await applyScore(83);assert.equal(await avg(teacher),78);
  for(const [j,label] of [[teacher,'self'],[manager2,'second class'],[lead,'grade lead'],[lead2,'other grade'],[school,'school owner']])reject(await post('/api/v4/corrections/'+apply1,{decision:'APPROVED',opinion:'不得越权'},j),label+' unauthorized approval');
  const pendingRows=await approvals(manager,{decision:'PENDING'});assert(pendingRows.some(x=>x.id===apply1));
  assert((await approvals(lead)).some(x=>x.id===apply1));assert(!(await approvals(manager2)).some(x=>x.id===apply1));assert(!(await approvals(teacher2)).some(x=>x.id===apply1));
  reject(await post('/api/v4/corrections/'+apply1,{decision:'REJECTED'},manager),'rejection requires reason');
  ok(await post('/api/v4/corrections/'+apply1,{decision:'REJECTED',opinion:'验收驳回理由'},manager));assert.equal(await avg(teacher),78);
  const row=(await approvals(teacher,{decision:'REJECTED'})).find(x=>x.id===apply1);assert(row&&row.decision==='REJECTED');assert.equal(row.reviewOpinion,'验收驳回理由');assert(!row.canReview);
 });
 await step('重新申请批83，重复审批不再生效，操作记录与通知',async()=>{
  apply2=await applyScore(83);assert.notEqual(apply1,apply2);assert.equal(await avg(teacher),78);
  ok(await post('/api/v4/corrections/'+apply2,{decision:'APPROVED',opinion:'证据核实通过'},manager));assert.equal(await avg(teacher),83);
  reject(await post('/api/v4/corrections/'+apply2,{decision:'APPROVED',opinion:'重复'},manager),'duplicate approval');
  assert.equal(await avg(teacher),83);
  const a=(await approvals(lead,{decision:'APPROVED'})).find(x=>x.id===apply2);assert(a&&a.decision==='APPROVED');assert(a.reviewerName||a.reviewer);assert.equal(a.className,c1);assert(a.studentName&&a.studentNo&&a.examTitle);assert.equal(a.reviewOpinion,'证据核实通过');
  const notices=ok(await get('/api/notifications',teacher));assert(notices.notifications.some(n=>JSON.stringify(n).includes('成绩')||JSON.stringify(n).includes('修正')),'teacher decision notification not found');
 });
 await step('成绩版本冲突：年级直接改分另留痕，旧申请不得覆盖新值',async()=>{
  stale=await applyScore(85);assert.equal(await avg(teacher),83);ok(await put('/api/scores',{examId:exam,studentUid:student1,subject:s1,score:84,status:'PRESENT',reason:'组长独立核实改分'},lead));assert.equal(await avg(teacher),84);
  reject(await post('/api/v4/corrections/'+stale,{decision:'APPROVED',opinion:'过期申请'},manager),'stale original score',[400,409,422]);assert.equal(await avg(teacher),84);
  reject(await put('/api/scores',{examId:exam,studentUid:student2,subject:s1,score:11,status:'PRESENT',reason:'班管越班'},manager),'class manager direct cross class');
  reject(await put('/api/scores',{examId:exam,studentUid:student3,subject:s1,score:11,status:'PRESENT',reason:'组长越年级'},lead),'grade leader direct cross grade');
  const h=ok(await get('/api/v4/score-history'+q({className:c1,examId:exam}),lead));const list=h.items||h.records||h.history||h;assert(Array.isArray(list),'score history missing');assert(list.length>=3,'score history missing direct or approval records');assert(JSON.stringify(list).includes('组长独立核实改分'));assert(!JSON.stringify(list).includes('QA-103'));
 });
 await step('AI 历史账号隔离、停用立即撤销原会话及登录',async()=>{
  const a=ok(await post('/api/ai/chats',{title:'只属于甲班教师的虚构聊天'},teacher)).chat;assert(a.id);
  reject(await get('/api/ai/chats/'+a.id,teacher2),'cross-account AI history',[403,404]);reject(await get('/api/ai/chats/'+a.id,manager2),'manager cross-account AI history',[403,404]);const mine=ok(await get('/api/ai/chats',teacher2)).chats;assert(!mine.some(x=>x.id===a.id));
  const old=teacher.cookie;ok(await put('/api/auth/users/'+T,{status:'disabled'},manager));assert.equal((await get('/api/bootstrap',{cookie:old})).status,401);assert.equal((await get('/api/ai/chats',{cookie:old})).status,401);reject(await post('/api/auth/login',{username:'math_request',password},{}),'disabled login');
  ok(await put('/api/auth/users/'+T,{status:'enabled'},manager));await login(teacher,'math_request');assert.equal(await avg(teacher),84);
  const auditTeacher=ok(await get('/api/v4/audit',teacher)),auditManager=ok(await get('/api/v4/audit',manager)),auditLead=ok(await get('/api/v4/audit',lead));for(const a of [auditTeacher,auditManager]){const raw=JSON.stringify(a);assert(!raw.includes('QA-103')&&!raw.includes('验收丙'),'business audit leaked another grade student');} assert(!JSON.stringify(auditLead).includes('验收丙'),'grade audit leaked different grade student');const stats=await get('/api/auth/audit',manager);assert(auditTeacher.auditLogs.every(x=>x.user_id===T),'teacher sees other operators log details');assert(auditManager.auditLogs.every(x=>!x.class_name||x.class_name===c1),'class manager gets cross class audit logs');const a1=ok(stats).records;assert(Array.isArray(a1)&&a1.length);assert(!JSON.stringify(a1).includes(password));const aa=ok(await get('/api/auth/audit',lead)).records;assert(Array.isArray(aa)&&aa.length);
 });
 await step('服务实际重启：角色范围、审批及正式成绩持久化',async()=>{
  await stop();await start();for(const [j,u] of [[school,'school_test'],[lead,'lead_test'],[manager,'manager_request'],[teacher,'math_request'],[manager2,'manager_other']]){j.cookie='';await login(j,u)}await ensureRole(lead,'grade_lead',[c1,c2]);await ensureRole(manager,'homeroom_teacher',[c1]);await ensureRole(teacher,'subject_teacher',[c1]);assert.equal(await avg(teacher),84);
  const r=await approvals(teacher);assert(r.some(x=>x.id===apply1&&x.decision==='REJECTED'));assert(r.some(x=>x.id===apply2&&x.decision==='APPROVED'));
  reject(await get('/api/analysis/class'+q({examId:exam,className:c2,subject:s1}),teacher),'post restart cross class',[403]);
 });
 result('实际外部模型及费用、随机代号语义与空会话真实服务联调','NOT VERIFIED','无合法外部模型凭证；本测试不读取任何客户配置；模型传输协议专项独立进行');
 result('独立客户 Windows','NOT VERIFIED','本机隔离服务测试，不等于另一台电脑或长期负载');
}catch(e){process.exitCode=1}finally{await stop();console.log('RBAC_QA_JSON '+JSON.stringify({passed,failed,results}));if(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(dir).startsWith('classlens-rbac-qa-'))try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:2})}catch{}}})();