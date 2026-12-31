
'use strict';
// Real HTTP + isolated persisted SQLite (no personal files or simulated business APIs).
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-business-audit-')),ready=path.join(dir,'ready.json'),root=path.join(__dirname,'..');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let proc,base,logs='',pass='Audit!'+require('node:crypto').randomBytes(10).toString('hex');
const admin={},lead={},manager={},teacher={},peer={},other={};
async function start(){if(fs.existsSync(ready))fs.unlinkSync(ready);proc=spawn(process.execPath,[path.join(root,'server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['ignore','pipe','pipe']});for(const st of [proc.stdout,proc.stderr])st.on('data',d=>logs+=d);for(let i=0;i<200;i++){if(proc.exitCode!==null)throw Error('startup failed '+logs);if(fs.existsSync(ready)){try{const j=JSON.parse(fs.readFileSync(ready));base=j.url||'http://127.0.0.1:'+j.port;if((await fetch(base+'/api/health')).ok)return}catch{}}await sleep(100)}throw Error('startup timeout')}
async function stop(){if(proc&&proc.exitCode===null&&proc.signalCode===null){const exit=new Promise(r=>proc.once('exit',r));proc.kill();await exit}}
async function req(method,url,body,user=admin,status=200){const h={Origin:base};if(user.cookie)h.Cookie=user.cookie;if(body!==undefined)h['Content-Type']='application/json';let resp=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});let sc=resp.headers.getSetCookie();if(sc.length)user.cookie=sc.map(c=>c.split(';')[0]).join('; ');let obj;try{obj=await resp.json()}catch{}assert.equal(resp.status,status,method+' '+url+' '+JSON.stringify(obj));return obj}
const post=(url,body,user,status)=>req('POST',url,body,user,status),get=(url,user,status)=>req('GET',url,undefined,user,status),put=(url,body,user,status)=>req('PUT',url,body,user,status);
(async()=>{try{
 await start();
 await post('/api/auth/setup',{username:'auditadmin',password:pass,confirmPassword:pass,gradeName:'验收年级',displayName:'测试管理员',organization:'虚构测试学校',classNames:['测试甲','测试乙']});
 const className='测试甲',subject='数学';
 await post('/api/auth/users',{username:'audit_lead',password:pass,confirmPassword:pass,displayName:'测试组长',role_code:'grade_lead',allowed_grades:['验收年级'],allowed_classes:[],allowed_subjects:[]},admin);await post('/api/auth/login',{username:'audit_lead',password:pass},lead);
 await post('/api/auth/users',{username:'audit_manager',password:pass,confirmPassword:pass,displayName:'测试班管',role_code:'homeroom_teacher',allowed_grades:['验收年级'],allowed_classes:[className],allowed_subjects:[]},lead);await post('/api/auth/login',{username:'audit_manager',password:pass},manager);
 async function account(name,subjects,user){const x=await post('/api/auth/users',{username:name,password:pass,confirmPassword:pass,displayName:name,role_code:'subject_teacher',allowed_grades:['验收年级'],allowed_classes:[className],allowed_subjects:subjects},manager);await post('/api/auth/login',{username:name,password:pass},user);return x.user.user_id}
 const teacherId=await account('teacher_01',[subject],teacher),peerId=await account('teacher_02',[subject],peer),otherId=await account('teacher_03',['语文'],other);
 const stu=(await post('/api/students/roster',{name:'虚构甲',no:'T001',className})).student.student_uid;
 let recipients=await get('/api/collabs/recipients?className='+encodeURIComponent(className),teacher);assert(recipients.users.some(x=>x.user_id===peerId));assert(!recipients.users.some(x=>[teacherId,otherId].includes(x.user_id)));
 const collab=(await post('/api/collabs',{class_name:className,subject,title:'真实协作',to_user_id:peerId},teacher)).collab;assert.equal(collab.subject,subject);
 const notices=(await get('/api/notifications',peer)).notifications;assert.equal(notices.length,1);assert.equal(notices[0].read,false);
 await put('/api/notifications/'+notices[0].notif_id+'/read',{},teacher,404);await put('/api/notifications/'+notices[0].notif_id+'/read',{},peer);assert.equal((await get('/api/notifications',peer)).notifications[0].read,true);
 await put('/api/collabs/'+collab.collab_id,{status:'FEEDBACK',feedback:'教学跟进事实'},peer);
 await put('/api/auth/users/'+peerId,{status:'disabled'},manager);recipients=await get('/api/collabs/recipients?className='+encodeURIComponent(className),teacher);assert(!recipients.users.some(x=>x.user_id===peerId));await post('/api/collabs',{class_name:className,subject,title:'禁用账号',to_user_id:peerId},teacher,400);
 console.log('PASS 协作真实账号+授权+通知+停用');
 await post('/api/teaching/plans',{class_name:className,subject,unit_title:'错误课时',planned_hours:2,completed_hours:3},teacher,400);
 const plan=(await post('/api/teaching/plans',{class_name:className,subject,unit_title:'真计划',planned_hours:2,completed_hours:0},teacher)).plan;
 await put('/api/teaching/plans/'+plan.plan_id,{completed_hours:3},teacher,400);let done=(await put('/api/teaching/plans/'+plan.plan_id,{completed_hours:2,reflection:'实际教学反思',expectedRevision:plan.revision},teacher)).plan;await put('/api/teaching/plans/'+plan.plan_id,{completed_hours:1,expectedRevision:plan.revision},teacher,409);assert.equal(done.completed_hours,2);assert.equal(done.reflection,'实际教学反思');assert.equal(done.status,'COMPLETED');
 const sch=(await post('/api/schedules',{class_name:className,subject,topic:'真课表',plan_id:plan.plan_id,date:'2026-12-01'},teacher)).schedule;await req('DELETE','/api/teaching/plans/'+plan.plan_id,undefined,teacher);assert.equal((await get('/api/schedules',teacher)).schedules.find(x=>x.schedule_id===sch.schedule_id).plan_id,null);
 await post('/api/duties',{class_name:className,group_name:'越权组',student_uids:[stu]},teacher,403);
 await post('/api/duties',{class_name:className,group_name:'空组',student_uids:[]},manager,400);
 const duty=(await post('/api/duties',{class_name:className,group_name:'实际值日组',duty_day:'周一',student_uids:[stu]},manager)).duty;assert.deepEqual(duty.member_names,['虚构甲']);await put('/api/duties/'+duty.duty_id,{completed:true},manager);await req('DELETE','/api/duties/'+duty.duty_id,undefined,manager);assert.equal((await get('/api/duties',manager)).duties.length,0);
 console.log('PASS 课时上下限+反思+计划关联清理+真实值日人员');
 const leave=(await post('/api/leaves',{class_name:className,student_uid:stu,start_date:'2027-01-01',end_date:'2027-01-03',leave_type:'事假',note:'测试请假'})).leave;
 for(const date of ['2027-01-01','2027-01-02','2027-01-03']){const att=await get('/api/attendance?className='+encodeURIComponent(className)+'&date='+date);assert.equal(att.records[0].status,'LEAVE')}
 await post('/api/leaves',{student_uid:stu,start_date:'2027-01-02',end_date:'2027-01-04'},admin,400);
 assert.equal((await get('/api/leaves')).leaves.length,1);
 await post('/api/attendance',{className,date:'2027-01-04',marks:[{student_uid:stu,status:'FAKE'}]},admin,400);
 console.log('PASS 请假逐日真实考勤+冲突事务回滚+非法点名拒绝');
 await post('/api/teaching/assessments',{class_name:className,subject,title:'空测评',total_score:10},teacher,400);
 const item={no:'1',type:'填空题',points:10,stem:'求二加三的和。',answer:'5',analysis:'2+3=5',source_kind:'教师原题'};
 const asm=(await post('/api/teaching/assessments',{class_name:className,subject,title:'实际录入测评',total_score:10,items:[item]},teacher)).assessment;assert.equal(asm.review.passed_deterministic,true);assert.equal((await put('/api/teaching/assessments/'+asm.assessment_id,{teacher_approved:true},teacher)).assessment.teacher_approved,true);
 let edited=(await put('/api/teaching/assessments/'+asm.assessment_id,{items:[{...item,answer:''}]},teacher)).assessment;assert.equal(edited.teacher_approved,false);assert.equal(edited.review.passed_deterministic,false);await put('/api/teaching/assessments/'+asm.assessment_id,{teacher_approved:true},teacher,400);
 console.log('PASS 测评真实试题+审核与修订重审');
 const csv='学号,姓名,年级,班级,考试名称,考试日期,数学(100),数学_1_选择题_计算(10),数学_2_证明(10)\nT001,虚构甲,验收年级,测试甲,真实性考试,2026-12-12,70,8,6';
 const preview=await post('/api/import/preview',{text:csv,fileName:'actual.csv'},teacher);assert.equal(preview.rows[0].questionCells[0].questionType,'选择题');assert.equal(preview.rows[0].questionCells[1].questionType,'未标注题型');
 const body={fileName:'actual.csv',examTitle:'真实性考试',examDate:'2026-12-12',className,subjectsMeta:[{subject,fullScore:100}],rows:preview.rows};await post('/api/import/commit',{...body,rows:body.rows.map(r=>({...r,gradeName:'不一致的年级'}))},teacher,400); await post('/api/import/commit',body,teacher);await post('/api/import/commit',body,teacher,409);
 const before=await get('/api/bootstrap',teacher),exam=before.exams[0].exam_id;
 const profile=await get('/api/students/'+stu+'?examId='+exam,teacher);assert(JSON.stringify(profile).includes('选择题'));assert(JSON.stringify(profile).includes('未标注题型'));
 // Download the actual HTTP binary report. Independent Python readers validate OpenXML structure & actual content.
 const expected=[['excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','xlsx'],['word','application/vnd.openxmlformats-officedocument.wordprocessingml.document','docx']];
 for(const [format,mime,ext] of expected){
  const res=await fetch(base+'/api/reports/export?'+new URLSearchParams({format,examId:exam,className,showSignature:'false'}),{headers:{Cookie:teacher.cookie}});
  assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),mime);assert(res.headers.get('content-disposition').endsWith('.'+ext));
  const bytes=Buffer.from(await res.arrayBuffer());assert.equal(bytes.subarray(0,2).toString(),'PK');fs.writeFileSync(path.join(dir,'report.'+ext),bytes);
 }
 const checkPython=require('node:child_process').spawnSync('python',['-c',`import sys, zipfile, openpyxl, docx
from pathlib import Path
root=Path(sys.argv[1])
for ext in ['xlsx','docx']:
 with zipfile.ZipFile(root/('report.'+ext)) as z:
  assert z.testzip() is None
  assert '[Content_Types].xml' in z.namelist()
w=openpyxl.load_workbook(root/'report.xlsx',data_only=False)
rows=list(w.active.values)
vals=[x for row in rows for x in row if x is not None]
assert any('真实性考试' in str(x) for x in vals)
assert '数学' in vals and (70 in vals or 70.0 in vals)
assert not any('教师审核与签字栏' in str(x) for x in vals)
d=docx.Document(root/'report.docx')
assert any('真实性考试' in p.text for p in d.paragraphs)
assert not any('教师审核与签字栏' in p.text for p in d.paragraphs)
assert any('数学' in c.text for t in d.tables for r in t.rows for c in r.cells)
assert any(c.text=='70' for t in d.tables for r in t.rows for c in r.cells)
`,dir],{encoding:'utf8',windowsHide:true});
 assert.equal(checkPython.status,0,checkPython.stderr||checkPython.error?.message);
 const planReport=await get('/api/reports/preview?'+new URLSearchParams({type:'teaching_plan',examId:exam,className}),teacher);
 assert(planReport.subtitle.includes('教师确认'));assert(JSON.stringify(planReport).includes('数学'));
 console.log('PASS 真正 XLSX/DOCX 下载、正确 MIME、CRC/OOXML 与独立 Office 库读回实际成绩、教学计划报告');
 await stop();teacher.cookie='';await start();await post('/api/auth/login',{username:'teacher_01',password:pass},teacher);
 assert.equal((await get('/api/bootstrap',teacher)).exams.length,1);assert.equal((await get('/api/collabs',teacher)).collabs[0].feedback,'教学跟进事实');assert.equal((await get('/api/schedules',teacher)).schedules.length,1);
 console.log('PASS CSV 题型真实标注+拒绝重复考试+独立服务重启恢复');
 }finally{await stop();if(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(dir).startsWith('classlens-business-audit-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:2})}})().catch(e=>{console.error(e);process.exitCode=1});
