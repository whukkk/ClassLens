'use strict';
// Isolated end-to-end HTTP acceptance: actual V5 child server + SQLite data in a unique temp folder.
// The local protocol fixture verifies streaming/context/transport only; NOT a real AI model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn,spawnSync} = require('node:child_process');
const {createServer} = require('node:http');
const {performance} = require('node:perf_hooks');
const crypto = require('node:crypto');
const root = path.resolve(__dirname,'..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'classlens-qa-http-'));
const ready = path.join(dir,'ready.json');
const results=[], timings=[];
const password='Qa!'+crypto.randomBytes(14).toString('hex');
const apiKey='fixture-'+crypto.randomBytes(18).toString('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let proc, base, fixture, fixturePort, logs=[], admin={},gradeLead={},classManager={},teacher={}, ids={}, model={}, chat={};
function status(name, state, detail='') {
  results.push({name,status:state,detail});
  console.log('['+state+'] '+name+(detail?' : '+detail:''));
}
function blocked(reason){let e=new Error(reason);e.blocked=true;throw e;}
async function step(name,fn){
  try { const out=await fn();status(name,'PASS',typeof out==='string'?out:'');return true; }
  catch(e){status(name,e.blocked?'BLOCKED':'FAIL',String(e.message).replaceAll(password,'[REMOVED]').replaceAll(apiKey,'[REMOVED]'));return false;}
}
const authAdmin=()=>{if(!admin.cookie)blocked('administrator login not established');};
const authTeacher=()=>{if(!teacher.cookie)blocked('teacher login not established');};
async function start(){
  if(!fs.existsSync(path.join(root,'server/server.cjs')))blocked('V5 server/server.cjs not built');
  if(fs.existsSync(ready))fs.unlinkSync(ready);
  let args=[path.join(root,'server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready];
  proc=spawn(process.execPath,args,{cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true,env:{...process.env,CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS:String(fixturePort||11434)}});
  logs=[];for(const stream of [proc.stdout,proc.stderr])stream.on('data',d=>{logs.push(String(d).replaceAll(password,'[REMOVED]').replaceAll(apiKey,'[REMOVED]'));if(logs.length>20)logs.shift()});
  for(let i=0;i<300;i++){
    if(proc.exitCode!==null)throw new Error('server exited '+proc.exitCode+': '+logs.slice(-3).join('').slice(-500));
    if(fs.existsSync(ready)){try{let r=JSON.parse(fs.readFileSync(ready,'utf8'));base=r.url||('http://127.0.0.1:'+r.port);let h=await fetch(base+'/api/health',{signal:AbortSignal.timeout(2000)});if(h.ok)return;}catch{}}
    await sleep(100);
  }
  throw new Error('server readiness timeout');
}
async function stop(){
  if(!proc||proc.exitCode!==null||proc.signalCode!==null)return;
  const finished=new Promise(r=>proc.once('exit',r));
  proc.kill();await Promise.race([finished,sleep(5000)]);
  if(proc.exitCode===null){proc.kill('SIGKILL');await Promise.race([finished,sleep(1000)]);}
}
async function request(method, route, data, jar={}, extra={}){
  if(!base)blocked('server not started');
  const headers={'Accept':'application/json','Origin':base,...extra};if(extra.Origin===null)delete headers.Origin;
  if(jar.cookie)headers.Cookie=jar.cookie;
  if(data!==undefined)headers['Content-Type']='application/json';
  let t=performance.now();
  const resp=await fetch(base+route,{method,headers,body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(15000)});
  timings.push({method,route:route.split('?')[0],ms:performance.now()-t});
  const sc=resp.headers.getSetCookie?.()||[];
  if(sc.length){const cookies=new Map((jar.cookie||'').split(';').filter(Boolean).map(x=>{const [k,...rest]=x.trim().split('=');return [k,rest.join('=')]}));for(const c of sc){const [k,...rest]=c.split(';')[0].split('=');cookies.set(k,rest.join('='));}jar.cookie=[...cookies].map(([k,v])=>k+'='+v).join('; ');jar.setCookie=sc.join(';');}
  const text=await resp.text();let json=null;try{json=JSON.parse(text);}catch{}
  return {status:resp.status,ok:resp.ok,json,text,headers:resp.headers};
}
function ok(r, label='request'){
  assert(r.ok,label+' returned HTTP '+r.status+': '+(r.json?.error||r.json?.message||'').slice(0,200));return r.json;
}
function denied(r,label='request'){assert([400,401,403,404,409,422].includes(r.status),label+' should be rejected; HTTP '+r.status);}
function extract(r, key){return r[key]||r;}
function qp(o){return '?'+new URLSearchParams(o).toString();}
async function login(jar,username){return ok(await request('POST','/api/auth/login',{username,password},jar),'login');}
function listGet(){return [
 '/api/schedules','/api/todos','/api/notifications','/api/teaching/plans','/api/teaching/preps','/api/teaching/assignments',
 '/api/teaching/assessments','/api/resources','/api/attendance','/api/leaves','/api/activities','/api/duties','/api/collabs','/api/templates','/api/alerts','/api/interventions','/api/comms','/api/versions'
];}
async function startFixture(){
  const observed=[];let active=0;
  const srv=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+apiKey){res.writeHead(401,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:{message:'fixture unauthorized'}}));}
    if(req.url==='/v1/models'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({data:[{id:'fixture-model'}]}));}
    if(req.url!=='/v1/chat/completions'){res.writeHead(404);return res.end();}
    let text='';for await(const chunk of req)text+=chunk;
    const b=JSON.parse(text);observed.push({messages:b.messages,stream:b.stream,model:b.model});
    if(!b.stream){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({choices:[{message:{content:'fixture connection only'}}]}));}
    const slow=b.messages.at(-1)?.content==='slow-fixture-turn';
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
    active++;let closed=false;
    function emit(t){if(!closed)res.write('data: '+JSON.stringify({choices:[{delta:{content:t}}]})+'\n\n');}
    res.once('close',()=>{closed=true;active--;});
    let parts=slow?Array(90).fill('x'):['fixture','-response'];
    for(const p of parts){if(closed)return;emit(p);await sleep(slow?80:28);}
    if(!closed){res.write('data: [DONE]\n\n');res.end();}
  });
  await new Promise(r=>srv.listen(0,'127.0.0.1',r));
  return {server:srv,url:'http://127.0.0.1:'+srv.address().port+'/v1',observed,get active(){return active;}};
}
async function readSSE(route,data,jar, onFirstDelta=null){
  let resp=await fetch(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',Accept:'text/event-stream',Cookie:jar.cookie||''},body:JSON.stringify(data),signal:AbortSignal.timeout(23000)});
  if(!resp.ok)return {status:resp.status,events:[],raw:await resp.text()};
  const reader=resp.body.getReader(),dec=new TextDecoder();let buf='',events=[],triggered=false, raw='';
  while(true){
    let {done,value}=await reader.read(); if(done)break;
    const chunk=dec.decode(value,{stream:true}).replace(/\r\n/g,'\n');buf+=chunk;raw+=chunk;
    for(let idx;(idx=buf.indexOf('\n\n'))>=0;){const part=buf.slice(0,idx);buf=buf.slice(idx+2);let event='message';const lines=[];for(const l of part.split('\n')){if(l.startsWith('event:'))event=l.slice(6).trim();if(l.startsWith('data:'))lines.push(l.slice(5).trim());}
      if(!lines.length)continue;let body;try{body=JSON.parse(lines.join('\n'));}catch{body=lines.join('\n');}
      events.push({event,body});
      if(event==='delta'&&!triggered&&onFirstDelta){triggered=true;await onFirstDelta();}
    }
  }
  return {status:resp.status,events,raw};
}
(async()=>{
try{
 await step('启动明确标注的本地模型协议测试桩',async()=>{fixture=await startFixture();fixturePort=fixture.server.address().port;return 'HTTP fixture only; no external AI calls'});
 if(!await step('新环境独立服务启动及 health',async()=>{await start();return 'isolated ephemeral port, actual child process';}))return;
 await step('未登录访问及身份头伪造均拒绝',async()=>{
   for(const extra of [{},{'x-user-id':'u_admin','x-active-role':'school_admin'}]){
     const r=await request('GET','/api/bootstrap',undefined,{},extra);assert.equal(r.status,401);
   }assert.equal((await request('GET','/api/auth/status')).json.needsSetup,true);
 });
 await step('首次管理员初始化与安全会话',async()=>{
  const r=await request('POST','/api/auth/setup',{username:'qa_admin',password,confirmPassword:password,gradeName:'QA-年级',displayName:'QA 管理员',organization:'QA 虚构学校',classNames:['QA-A','QA-B']},admin);
  ok(r,'setup'); if(!admin.cookie)await login(admin,'qa_admin');
  assert(admin.cookie);assert.match(admin.setCookie,/HttpOnly/i);assert.match(admin.setCookie,/SameSite=Strict/i);
  let b=ok(await request('GET','/api/bootstrap',undefined,admin));assert.equal(b.currentUser.role_code,'school_admin');assert.equal(b.studentCount,0);assert.equal(b.exams.length,0);
  assert.deepEqual([...b.classes].sort(),['QA-A','QA-B']);
 });
 await step('禁止重复初始化和错误口令',async()=>{
  authAdmin();denied(await request('POST','/api/auth/setup',{username:'qa_other',password,confirmPassword:password,gradeName:'OtherGrade',displayName:'other',organization:'Other',classNames:['Other']},{}));
  assert.equal((await request('POST','/api/auth/login',{username:'qa_admin',password:password+'-wrong'},{})).status,401);
 });
 await step('建立受限教师账号',async()=>{
  authAdmin();
  ok(await request('POST','/api/auth/users',{username:'qa_lead',password,confirmPassword:password,displayName:'QA 年级组长',role_code:'grade_lead',allowed_grades:['QA-年级'],allowed_classes:[],allowed_subjects:[]},admin));
  await login(gradeLead,'qa_lead');
  ok(await request('POST','/api/auth/users',{username:'qa_manager',password,confirmPassword:password,displayName:'QA 班级管理员',role_code:'homeroom_teacher',allowed_grades:['QA-年级'],allowed_classes:['QA-A'],allowed_subjects:[]},gradeLead));
  await login(classManager,'qa_manager');
  const t=ok(await request('POST','/api/auth/users',{username:'qa_teacher',password,confirmPassword:password,displayName:'QA 数学教师',role_code:'subject_teacher',allowed_grades:['QA-年级'],allowed_classes:['QA-A'],allowed_subjects:['数学']},classManager));ids.teacher=extract(t,'user').user_id;
  await login(teacher,'qa_teacher');assert(teacher.cookie);
  const b=ok(await request('GET','/api/bootstrap',undefined,teacher));assert.equal(b.currentUser.role_code,'subject_teacher');assert.deepEqual(b.classes,['QA-A']);
 });
 await step('跨班、跨学科、管理员和身份伪造越权均拒绝',async()=>{
  authTeacher();denied(await request('GET','/api/students'+qp({className:'QA-B'}),undefined,teacher));
  // Valid existing cross-subject examination is checked after intake, below.
  const ownUsers=ok(await request('GET','/api/auth/users',undefined,teacher));assert.equal(ownUsers.users.length,1);assert.equal(ownUsers.users[0].user_id,ids.teacher);assert.equal(ownUsers.users[0].manageable,false);
  denied(await request('POST','/api/auth/users',{username:'qa_intruder',password,confirmPassword:password,displayName:'Intruder',role_code:'school_admin',allowed_classes:['*'],allowed_subjects:['*']},teacher));
  const spoof=ok(await request('GET','/api/bootstrap',undefined,teacher,{'x-user-id':'u_admin','x-active-role':'school_admin'}));assert.equal(spoof.currentUser.role_code,'subject_teacher');
 });
 await step('跨源写入 CSRF 防护',async()=>{
  authAdmin();const r=await request('POST','/api/classes',{name:'QA-CSRF'},admin,{Origin:'https://foreign.invalid'});assert([400,403].includes(r.status),'cross-origin write allowed HTTP '+r.status);const no=await request('POST','/api/classes',{name:'QA-NO-ORIGIN'},admin,{Origin:null});assert([400,403].includes(no.status),'missing Origin allowed HTTP '+no.status);
 });
 await step('新增班级和同名学生身份隔离',async()=>{
  authAdmin();ok(await request('POST','/api/classes',{name:'QA-C'},admin));
  const a=ok(await request('GET','/api/classes',undefined,admin));assert(a.classes.includes('QA-C'));
  const st1=extract(ok(await request('POST','/api/students/roster',{name:'QA 同名',no:'QA-A001',className:'QA-A',gradeName:'QA-年级'},admin)),'student');
  const st2=extract(ok(await request('POST','/api/students/roster',{name:'QA 同名',no:'QA-B001',className:'QA-B',gradeName:'QA-年级'},admin)),'student');
  const st3=extract(ok(await request('POST','/api/students/roster',{name:'QA 缺考',no:'QA-A002',className:'QA-A',gradeName:'QA-年级'},admin)),'student');
  ids.a=st1.student_uid;ids.b=st2.student_uid;ids.absent=st3.student_uid;
  assert(ids.a&&ids.b&&ids.absent);assert.notEqual(ids.a,ids.b);
  const all=ok(await request('GET','/api/students',undefined,admin));assert(all.students.length>=3);
  if(teacher.cookie)denied(await request('GET','/api/students/'+ids.b,undefined,teacher));
 });
 await step('待办真实增改删与权限过滤',async()=>{
  authAdmin();authTeacher();
  const a=extract(ok(await request('POST','/api/todos',{title:'QA-待办A',class_name:'QA-A',subject:'数学',due_date:'2027-01-03'},teacher)),'todo');
  const b=extract(ok(await request('POST','/api/todos',{title:'QA-待办B',class_name:'QA-B',subject:'数学',due_date:'2027-01-04'},admin)),'todo');
  assert(a.todo_id&&b.todo_id);ids.todo=a.todo_id;ids.todoB=b.todo_id;
  const t=ok(await request('GET','/api/todos',undefined,teacher));assert(t.todos.some(x=>x.todo_id===ids.todo));assert(!t.todos.some(x=>x.todo_id===ids.todoB));
  denied(await request('PUT','/api/todos/'+ids.todoB,{title:'forbidden'},teacher));
  denied(await request('POST','/api/todos',{title:'越权',class_name:'QA-B',subject:'数学'},teacher));
  denied(await request('POST','/api/todos',{title:'越权学科',class_name:'QA-A',subject:'英语'},teacher));
  const revised=extract(ok(await request('PUT','/api/todos/'+ids.todo,{title:'QA-待办A已改',status:'DONE'},teacher)),'todo');assert.equal(revised.title,'QA-待办A已改');
  const tmp=extract(ok(await request('POST','/api/todos',{title:'QA-待删除',class_name:'QA-A',subject:'数学'},teacher)),'todo');
  ok(await request('DELETE','/api/todos/'+tmp.todo_id,undefined,teacher));assert(!ok(await request('GET','/api/todos',undefined,teacher)).todos.some(x=>x.todo_id===tmp.todo_id));
 });
 await step('教学计划新增与更新',async()=>{
  authTeacher();let plan=extract(ok(await request('POST','/api/teaching/plans',{class_name:'QA-A',subject:'数学',unit_title:'QA 教学单元',planned_hours:4,completed_hours:0},teacher)),'plan');
  assert(plan.plan_id||plan.id);let pid=plan.plan_id||plan.id;
  let after=extract(ok(await request('PUT','/api/teaching/plans/'+pid,{completed_hours:2},teacher)),'plan');assert.equal(after.completed_hours,2);
 });
 await step('考试真实建档、录入与缺考不计零分',async()=>{
  authAdmin();if(!ids.a||!ids.b||!ids.absent)blocked('student ids unavailable');
  const rec=await request('POST','/api/v45/intake/save',{title:'QA 期中考',date:'2026-12-29',type:'期中',classes:['QA-A','QA-B'],subjects:[{name:'数学',full:100},{name:'英语',full:100}],newStudents:[],scores:[{uid:ids.a,subject:'数学',status:'PRESENT',score:80},{uid:ids.a,subject:'英语',status:'PRESENT',score:92},{uid:ids.b,subject:'数学',status:'PRESENT',score:50},{uid:ids.b,subject:'英语',status:'PRESENT',score:99},{uid:ids.absent,subject:'数学',status:'ABSENT'}],papers:[]},admin);
  const r=ok(rec);ids.exam=r.exam.exam_id;assert(ids.exam);assert.equal(r.scoreCount,5);
  const data=ok(await request('GET','/api/analysis/class'+qp({examId:ids.exam,className:'QA-A',subject:'数学'}),undefined,admin));assert.equal(data.overview.avgRate,80);
  const bad=await request('POST','/api/v45/intake/save',{title:'QA 非法',date:'2026-12-30',type:'月考',classes:['QA-A'],subjects:[{name:'数学',full:100}],newStudents:[],scores:[{uid:ids.a,subject:'数学',status:'PRESENT',score:101}],papers:[]},admin);denied(bad);const latest=ok(await request('GET','/api/bootstrap',undefined,admin));assert(!latest.exams.some(x=>x.title==='QA 非法'),'invalid intake left an exam');
 });
 await step('实考资源级授权对照',async()=>{authAdmin();authTeacher();if(!ids.exam||!ids.a||!ids.b)blocked('existing fixture unavailable');const path='/api/analysis/class';const a=qp({examId:ids.exam,className:'QA-A',subject:'数学'}),english=qp({examId:ids.exam,className:'QA-A',subject:'英语'}),b=qp({examId:ids.exam,className:'QA-B',subject:'数学'});assert((await request('GET',path+a,undefined,teacher)).ok);assert((await request('GET',path+english,undefined,admin)).ok);assert((await request('GET',path+b,undefined,admin)).ok);assert.equal((await request('GET',path+english,undefined,teacher)).status,403);assert.equal((await request('GET',path+b,undefined,teacher)).status,403);});
 await step('修正申请待审批、禁止直接修改、实际批准变更',async()=>{
  authAdmin();authTeacher();if(!ids.exam||!ids.a)blocked('exam not created');
  denied(await request('PUT','/api/scores',{examId:ids.exam,studentUid:ids.a,subject:'数学',score:91},teacher));
  const proof='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ZsAAAAASUVORK5CYII=';
  const c=extract(ok(await request('POST','/api/v4/corrections',{examId:ids.exam,studentUid:ids.a,subject:'数学',score:90,status:'PRESENT',reason:'QA correction fixture',proof:{name:'qa.png',data:proof}},teacher)),'item');
  assert.equal(c.decision,'PENDING');assert(c.id);ids.correction=c.id;
  const before=ok(await request('GET','/api/analysis/class'+qp({examId:ids.exam,className:'QA-A',subject:'数学'}),undefined,admin));assert.equal(before.overview.avgRate,80);
  denied(await request('POST','/api/v4/corrections/'+c.id,{decision:'APPROVED'},teacher));
  denied(await request('POST','/api/v4/corrections/'+c.id,{decision:'APPROVED',opinion:'校方不得代审'},admin));
  denied(await request('POST','/api/v4/corrections/'+c.id,{decision:'APPROVED',opinion:'组长不得代审'},gradeLead));
  ok(await request('POST','/api/v4/corrections/'+c.id,{decision:'APPROVED',opinion:'证据核实'},classManager));
  const after=ok(await request('GET','/api/analysis/class'+qp({examId:ids.exam,className:'QA-A',subject:'数学'}),undefined,admin));assert.equal(after.overview.avgRate,90);
  denied(await request('POST','/api/v4/corrections/'+c.id,{decision:'APPROVED',opinion:'重复审批'},classManager));
 });
 await step('真实附件上传、下载和越权控制',async()=>{
  authAdmin();authTeacher();const text='QA isolated test file';
  const f=extract(ok(await request('POST','/api/files',{name:'qa-file.txt',type:'text/plain',data:Buffer.from(text).toString('base64'),className:'QA-A',subject:'数学'},teacher)),'file');assert(f.id);
  const d=await request('GET','/api/files/'+f.id,undefined,teacher);assert(d.ok);assert.equal(d.text,text);
  const g=extract(ok(await request('POST','/api/files',{name:'qa-b-file.txt',type:'text/plain',data:Buffer.from(text).toString('base64'),className:'QA-B',subject:'数学'},admin)),'file');
  assert(g.id);denied(await request('GET','/api/files/'+g.id,undefined,teacher));
  denied(await request('DELETE','/api/files/'+g.id,undefined,teacher));
  denied(await request('POST','/api/files',{name:'qa-b-file-2.txt',type:'text/plain',data:Buffer.from(text).toString('base64'),className:'QA-B',subject:'数学'},teacher));
  ids.file=f.id;
 });
 await step('真实备课草稿保存、审核与越权拒绝',async()=>{
  authTeacher();authAdmin();const payload={class_name:'QA-A',subject:'数学',topic:'QA 草稿课题',content:'教师确认的备课正文',duration_min:45};
  denied(await request('POST','/api/teaching/preps/draft',{...payload,class_name:'QA-B'},teacher));
  const prep=extract(ok(await request('POST','/api/teaching/preps/draft',payload,teacher)),'prep');
  assert.equal(prep.status,'DRAFT');assert.equal(prep.sections.objectives,payload.content);
  const reviewed=extract(ok(await request('PUT','/api/teaching/preps/'+prep.prep_id,{status:'READY'},admin)),'prep');assert.equal(reviewed.status,'READY');
  const list=ok(await request('GET','/api/teaching/preps',undefined,teacher));assert(list.preps.some(p=>p.prep_id===prep.prep_id&&p.status==='READY'));
 });
 await step('附件引用守卫、完整业务备份、错误恢复回滚及附件恢复',async()=>{
  authAdmin();authTeacher();const txt='QA backup bound file';
  const f=extract(ok(await request('POST','/api/files',{name:'qa-bound.txt',type:'text/plain',data:Buffer.from(txt).toString('base64'),className:'QA-A',subject:'数学'},teacher)),'file');
  const payload={id:f.id,name:f.name,size:f.size,subject:'数学'};
  denied(await request('POST','/api/students/'+ids.b+'/papers',payload,teacher));
  denied(await request('POST','/api/students/'+ids.a+'/papers',{...payload,size:f.size+1},teacher));
  ok(await request('POST','/api/students/'+ids.a+'/papers',payload,teacher));
  denied(await request('DELETE','/api/files/'+f.id,undefined,teacher));
  denied(await request('POST','/api/students/'+ids.a+'/papers',payload,teacher));
  const bk=ok(await request('GET','/api/data/backup',undefined,admin));assert.equal(bk.backupFormat,'classlens-business-1');assert(bk.files.some(x=>x.id===f.id&&Buffer.from(x.data,'base64').toString()===txt));
  denied(await request('GET','/api/data/backup',undefined,teacher));
  denied(await request('POST','/api/data/restore',bk,teacher));
  const broken={...bk,files:bk.files.filter(x=>x.id!==f.id)};denied(await request('POST','/api/data/restore',broken,admin));
  assert.equal((await request('GET','/api/files/'+f.id,undefined,teacher)).text,txt);
  ok(await request('DELETE','/api/students/'+ids.a+'/papers/'+f.id,undefined,teacher));denied(await request('GET','/api/files/'+f.id,undefined,teacher));
  ok(await request('POST','/api/data/restore',bk,admin));
  assert.equal((await request('GET','/api/files/'+f.id,undefined,teacher)).text,txt);
  assert(ok(await request('GET','/api/students/'+ids.a+'/papers',undefined,teacher)).papers.some(p=>p.id===f.id));
  assert.deepEqual(ok(await request('GET','/api/bootstrap',undefined,teacher)).classes,['QA-A']);ids.file=f.id;ids.fileContent=txt;
 });
 await step('实际业务路由只读可用性（非全按钮验收）',async()=>{
  authAdmin();const bad=[];for(const route of listGet()){let r=await request('GET',route,undefined,admin);if(!r.ok)bad.push(route+':'+r.status);}
  assert.deepEqual(bad,[]);return String(listGet().length)+' GET routes';
 });
 await step('模型配置保密和连接验证（协议测试桩）',async()=>{
  authAdmin();if(!fixture)blocked('fixture unavailable');
  const p=extract(ok(await request('POST','/api/ai/profiles',{name:'QA protocol fixture',baseUrl:fixture.url,models:['fixture-model'],activeModel:'fixture-model',apiKey,allowLocal:true},admin)),'profile');
  assert(p.id);model.id=p.id;assert.equal(p.hasApiKey,true);assert(!JSON.stringify(p).includes(apiKey));
  const list=ok(await request('GET','/api/ai/profiles',undefined,admin));assert(!JSON.stringify(list).includes(apiKey));
  const m=ok(await request('GET','/api/ai/profiles/'+p.id+'/models',undefined,admin));assert(m.models.includes('fixture-model'));
  ok(await request('POST','/api/ai/profiles/'+p.id+'/test',{model:'fixture-model'},admin));
 });
 await step('真实 HTTP 流传输及上下文的协议层验证',async()=>{
  authAdmin();if(!model.id||!fixture)blocked('model fixture unavailable');
  let c=extract(ok(await request('POST','/api/ai/chats',{title:'QA Chat'},admin)),'chat');chat.id=c.id;assert(chat.id);
  const send=async text=>readSSE('/api/ai/chats/'+chat.id+'/stream',{text,profileId:model.id,model:'fixture-model'},admin);
  let a=await send('QA first context question');assert.equal(a.status,200);assert(a.events.filter(x=>x.event==='delta').length>=2);assert(a.events.some(x=>x.event==='done'));assert(!a.events.some(x=>x.event==='error'));
  let b=await send('QA follow-up');assert(b.events.some(x=>x.event==='done'));
  let obs=fixture.observed.at(-1);assert(obs.messages.some(x=>x.role==='user'&&x.content==='QA first context question'));assert(obs.messages.some(x=>x.role==='assistant'&&x.content==='fixture-response'));assert(obs.messages.some(x=>x.role==='user'&&x.content==='QA follow-up'));
  const h=ok(await request('GET','/api/ai/chats/'+chat.id,undefined,admin));assert(h.messages.length>=4);
 });
 await step('停止生成与会话隔离（协议测试桩）',async()=>{
  authAdmin();if(!chat.id||!model.id)blocked('chat not established');
  let stopped=false;const r=await readSSE('/api/ai/chats/'+chat.id+'/stream',{text:'slow-fixture-turn',profileId:model.id,model:'fixture-model'},admin,async()=>{
   const ack=ok(await request('POST','/api/ai/chats/'+chat.id+'/stop',{},admin));assert.equal(ack.stopped,true);stopped=true;
  });
  assert.equal(r.status,200);assert(r.events.some(x=>x.event==='delta'));assert(stopped);let h=ok(await request('GET','/api/ai/chats/'+chat.id,undefined,admin));assert.equal(h.messages.at(-1).status,'stopped');for(let i=0;i<20&&fixture.active;i++)await sleep(50);assert.equal(fixture.active,0,'upstream fixture connection must stop');
  if(teacher.cookie){denied(await request('GET','/api/ai/chats/'+chat.id,undefined,teacher));denied(await request('DELETE','/api/ai/profiles/'+model.id,undefined,teacher));}
 });
 await step('错误密钥与接口异常明确失败（协议测试桩）',async()=>{
  authAdmin();if(!fixture)blocked('fixture unavailable');
  const p=extract(ok(await request('POST','/api/ai/profiles',{name:'QA invalid credential',baseUrl:fixture.url,models:['fixture-model'],activeModel:'fixture-model',apiKey:'deliberately-invalid-qa',allowLocal:true},admin)),'profile');
  const c=extract(ok(await request('POST','/api/ai/chats',{title:'QA failure'},admin)),'chat');
  const r=await readSSE('/api/ai/chats/'+c.id+'/stream',{text:'must fail',profileId:p.id,model:'fixture-model'},admin);
  assert(r.status>=400||r.events.some(x=>x.event==='error'),'401 must be surfaced');assert(!r.events.some(x=>x.event==='delta'));
  if(model.id){await new Promise(resolve=>fixture.server.close(resolve));fixture=null;const failed=await readSSE('/api/ai/chats/'+c.id+'/stream',{text:'network unavailable',profileId:model.id,model:'fixture-model'},admin);assert(failed.status>=400||failed.events.some(x=>x.event==='error'));}
 });
 await step('服务端数据库实际重启、用户及业务记录恢复',async()=>{
  authAdmin();if(!ids.todo||!ids.exam||!ids.correction||!ids.file||!model.id||!chat.id)blocked('required persistent test data missing');await stop();assert(proc.exitCode!==null||proc.signalCode!==null,'old server did not exit');base=null;admin={};teacher={};await start();await login(admin,'qa_admin');
  const b=ok(await request('GET','/api/bootstrap',undefined,admin));assert.equal(b.currentUser.role_code,'school_admin');
  if(ids.todo)assert(ok(await request('GET','/api/todos',undefined,admin)).todos.some(x=>x.todo_id===ids.todo&&x.title==='QA-待办A已改'));
  if(ids.exam)assert(b.exams.some(x=>x.exam_id===ids.exam));
  if(ids.correction){const a=ok(await request('GET','/api/analysis/class'+qp({examId:ids.exam,className:'QA-A',subject:'数学'}),undefined,admin));assert.equal(a.overview.avgRate,90);}
  if(ids.file){const d=await request('GET','/api/files/'+ids.file,undefined,admin);assert(d.ok);assert.equal(d.text,ids.fileContent||'QA isolated test file');}
  if(model.id){const p=ok(await request('GET','/api/ai/profiles',undefined,admin));assert(p.profiles.some(x=>x.id===model.id));assert(!JSON.stringify(p).includes(apiKey));}
  if(chat.id){const h=ok(await request('GET','/api/ai/chats/'+chat.id,undefined,admin));assert(h.messages.length>=4);}
  return 'actual process restarted';
 });
 await step('密码更新撤销旧会话并使用新密码登录',async()=>{
  authAdmin();const previous={};await login(previous,'qa_admin');
  const next='Qa!'+crypto.randomBytes(14).toString('hex');const old={cookie:admin.cookie};
  ok(await request('POST','/api/auth/password',{currentPassword:password,newPassword:next,confirmPassword:next},admin));
  assert.equal((await request('GET','/api/bootstrap',undefined,previous)).status,401);
  assert.equal((await request('GET','/api/bootstrap',undefined,old)).status,401);
  assert.equal((await request('POST','/api/auth/login',{username:'qa_admin',password},{})).status,401);
  ok(await request('POST','/api/auth/login',{username:'qa_admin',password:next},admin));
 });
 await step('后端进程内存与有限请求性能观察',async()=>{
  authAdmin();let times=[];for(let i=0;i<15;i++){const t=performance.now();ok(await request('GET','/api/bootstrap',undefined,admin));times.push(performance.now()-t);}
  times.sort((a,b)=>a-b);let mem=null;
  if(process.platform==='win32'){let r=spawnSync('powershell.exe',['-NoProfile','-Command','Get-Process -Id '+proc.pid+' | Select-Object WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress'],{encoding:'utf8',windowsHide:true});try{mem=JSON.parse(r.stdout);}catch{}}
  return '15 local bootstrap requests p50='+times[7].toFixed(2)+'ms p95(observed max)='+times.at(-1).toFixed(2)+'ms; server PID '+proc.pid+' memory='+JSON.stringify(mem)+'; not whole desktop or load benchmark';
 });
 await step('SQLite 数据文件中未见 QA 明文模型密钥',async()=>{
  if(!model.id)blocked('profile not established');
  const entries=fs.readdirSync(dir,{recursive:true,withFileTypes:true});let count=0;
  for(const item of entries){if(!item.isFile())continue;const f=path.join(item.parentPath||item.path,item.name);if(fs.statSync(f).size>30*1024*1024)continue;count++;const buf=fs.readFileSync(f);assert.equal(buf.includes(Buffer.from(apiKey)),false,'QA model secret found in plaintext');}
  assert(count>0);return 'scanned '+count+' isolated files, not full security audit';
 });
}finally{
 if(fixture){fixture.server.closeAllConnections?.();await new Promise(r=>fixture.server.close(r));}
 await stop();
 status('真实外部大模型供应商调用及回答质量','NOT VERIFIED','无真实授权模型凭证；仅协议测试桩');
 status('所有按钮及所有业务功能覆盖','NOT VERIFIED','仅部分核心 HTTP 与独立浏览器视图覆盖');
 status('客户现场全新 Windows 安装及长期稳定性','NOT VERIFIED','本组使用本机独立临时数据，非独立客户机器或长时负载');
 console.log('QA_JSON '+JSON.stringify({results,summary:Object.fromEntries([...new Set(results.map(x=>x.status))].map(k=>[k,results.filter(x=>x.status===k).length]))}));
 if(!process.argv.includes('--keep-data')){
   const t=path.resolve(os.tmpdir())+path.sep, d=path.resolve(dir);
   if(d.startsWith(t)&&path.basename(d).startsWith('classlens-qa-http-')){try{fs.rmSync(d,{recursive:true,force:true,maxRetries:2,retryDelay:100});}catch{}}
 }
 process.exitCode=results.some(x=>x.status==='FAIL')?1:results.some(x=>x.status==='BLOCKED')?2:0;
}
})().catch(e=>{console.error('QA fatal:',e.message);process.exitCode=1});
