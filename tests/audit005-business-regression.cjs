"use strict";
// Actual HTTP service, isolated fictional data, no external model requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),crypto=require('node:crypto');
const root=process.env.CLASSLENS_QA_ROOT||path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-audit004-business-')),ready=path.join(dir,'ready.json');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let proc,base,log='',pass='QAc!'+crypto.randomBytes(12).toString('hex'),results=[];const A={},L={},M={},T={},N={},U={};
const grade='测试年级',c1='验收一班',c2='验收二班',sub='数学';
async function start(){if(fs.existsSync(ready))fs.unlinkSync(ready);proc=spawn(process.execPath,[path.join(root,'server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['ignore','pipe','pipe']});for(const s of [proc.stdout,proc.stderr])s.on('data',x=>log+=x);for(let i=0;i<300;i++){if(proc.exitCode!==null)throw Error('startup failed '+log);if(fs.existsSync(ready)){try{const j=JSON.parse(fs.readFileSync(ready));base=j.url||'http://127.0.0.1:'+j.port;if((await fetch(base+'/api/health')).ok)return}catch{}}await sleep(100)}throw Error('startup timeout')}
async function stop(){if(proc&&proc.exitCode===null&&proc.signalCode===null){const x=new Promise(r=>proc.once('exit',r));proc.kill();await x}}
async function req(method,url,body,user=A){const h={Origin:base};if(user.cookie)h.Cookie=user.cookie;if(body!==undefined)h['Content-Type']='application/json';const res=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});const cookies=res.headers.getSetCookie();if(cookies.length)user.cookie=cookies.map(c=>c.split(';')[0]).join('; ');const bytes=Buffer.from(await res.arrayBuffer());let j;try{j=JSON.parse(bytes.toString('utf8'))}catch{}return {status:res.status,j,bytes,mime:res.headers.get('content-type')}}
async function call(method,url,body,user=A,status=200){const r=await req(method,url,body,user);assert.equal(r.status,status,method+' '+url+' '+JSON.stringify(r.j));return r.j}
const get=(url,user,status)=>call('GET',url,undefined,user,status),post=(url,body,user,status)=>call('POST',url,body,user,status),put=(url,body,user,status)=>call('PUT',url,body,user,status),del=(url,user,status)=>call('DELETE',url,undefined,user,status);
async function step(name,f){try{const detail=await f();results.push({name,status:'PASS',detail});console.log('PASS',name,detail??'')}catch(e){results.push({name,status:'FAIL',detail:String(e.message)});console.log('FAIL',name,e.message)}};
const q=(p,query)=>p+'?'+new URLSearchParams(query);
async function create(name,role,classes,subs,actor,target){const x=await post('/api/auth/users',{username:name,password:pass,confirmPassword:pass,displayName:name,role_code:role,allowed_grades:[grade],allowed_classes:classes,allowed_subjects:subs},actor);await post('/api/auth/login',{username:name,password:pass},target);return x.user.user_id}



(async()=>{try{
await start();await post('/api/auth/setup',{username:'qa_root',password:pass,confirmPassword:pass,displayName:'虚构校方',organization:'虚构校',gradeName:grade,classNames:[c1,c2]});
const leadId=await create('qa_lead','grade_lead',[],[],A,L);await create('qa_manager','homeroom_teacher',[c1],[],L,M);await create('qa_teacher','subject_teacher',[c1],[sub],M,T);await create('qa_peer','subject_teacher',[c1],[sub],M,N);
const a=(await post('/api/students/roster',{className:c1,name:'虚构学生甲',no:'QA01'},M)).student.student_uid,b=(await post('/api/students/roster',{className:c2,name:'虚构他班乙',no:'QA02'},A)).student.student_uid;
const data=Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64'),file={name:'fixture.pdf',type:'application/pdf',subject:sub,data};
await step('joint paper scope, strict class equality, byte roundtrip and unauthorized download',async()=>{
 await post('/api/files',{...file,classes:[c1,c2]},T,403);await post('/api/files',{...file,classes:[c1,c1]},L,400);await post('/api/files',{...file,classes:[c1,c2],className:c1},L,400);
 const {file:f}=await post('/api/files',{...file,classes:[c1,c2]},L);
 const body={title:'合成联考',date:'2026-12-05',classes:[c1,c2],subjects:[{name:sub,full:100}],scores:[{uid:a,subject:sub,status:'PRESENT',score:71},{uid:b,subject:sub,status:'PRESENT',score:88}],papers:[{id:f.id,name:f.name,size:f.size,type:f.type,subject:sub}]};
 await post('/api/v45/intake/save',{...body,classes:[c1],scores:body.scores.slice(0,1)},L,400);
 const saved=await post('/api/v45/intake/save',body,L);global.ex=saved.exam.exam_id;
 let res=await req('GET','/api/files/'+f.id,undefined,T);assert.equal(res.status,403);
 let backup=await get('/api/data/backup',A);await post('/api/data/restore',backup,A);res=await req('GET','/api/files/'+f.id,undefined,L);assert.equal(res.status,200);assert.deepEqual(res.bytes,Buffer.from(data,'base64'));
});
await step('cross-class name probes equal, authorized-name audit preserved',async()=>{
 const make=content=>post('/api/comms/draft',{examId:ex,className:c1,studentUid:a,scenario:'post_exam',style:'warm',content},T);
 const x=await make('说明虚构他班乙的例题思路'),y=await make('说明不存在的同学的例题思路');assert.equal(x.audit.passed,y.audit.passed);assert.equal(x.audit.passed,true);
 const scoped=await post('/api/comms/draft',{examId:ex,className:c1,studentUid:a,scenario:'post_exam',style:'warm',content:'说明虚构他班乙的例题思路'},L);assert.equal(scoped.audit.passed,false);
 const another=(await post('/api/students/roster',{className:c1,name:'虚构同班丙',no:'QA03'},M)).student.student_uid;assert.ok(another);assert.equal((await make('说明虚构同班丙的例题思路')).audit.passed,false);
});
await step('peer cannot tamper intervention; owner can',async()=>{
 const iv=(await post('/api/interventions',{class_name:c1,subject:sub,baseline_exam_id:ex,student_uids:[a],measures:'虚构练习'},T)).intervention;
 for(const url of [q('/api/interventions',{className:c1}),q('/api/students/'+a,{examId:ex})]){
  for(const actor of [T,M,N]){
   const list=(await get(url,actor)).interventions;
   assert.equal(list.some(x=>x.intervention_id===iv.intervention_id),actor!==N,'干预可见范围 '+url);
  }
 }
 await put('/api/interventions/'+iv.intervention_id,{measures:'未授权改动'},N,403);const r=await put('/api/interventions/'+iv.intervention_id,{measures:'合成核对后的练习'},T);assert.equal(r.intervention.measures,'合成核对后的练习');
});
await step('UNRECORDED omitted, recorded non-present retained; NUL rejected without persisting',async()=>{
 const im=await post('/api/import/commit',{fileName:'fixture.csv',examTitle:'合成导入',examDate:'2026-12-06',subjectsMeta:[{subject:sub,fullScore:100},{subject:'英语',fullScore:100},{subject:'语文',fullScore:100}],rows:[{className:c1,studentNo:'QA01',realName:'虚构学生甲',subjectCells:{[sub]:{status:'PRESENT',score:82,fullScore:100},'英语':{status:'UNRECORDED',score:null,fullScore:100},'语文':{status:'ABSENT',score:null,fullScore:100}}}]},A);
 assert.deepEqual(Object.keys(im.importedExams[0].subjects).sort(),[sub,'语文'].sort());await post('/api/students/roster',{className:c1,name:'虚构\u0000姓名',no:'QA-NUL'},M,400);
});
await step('rejected application is final; resubmission requires fresh review',async()=>{
 const applicant={username:'qa_request',password:pass,confirmPassword:pass,displayName:'虚构申请',role_code:'subject_teacher',allowed_classes:[c1],allowed_subjects:[sub]};
 const id=(await post('/api/auth/register',applicant,{})).user_id;
 await put('/api/auth/users/'+id,{status:'rejected',approval_reason:'请更正信息'},M);
 await put('/api/auth/users/'+id,{status:'enabled'},M,400);
 const retry=await post('/api/auth/register',applicant,{});
 assert.equal(retry.status,'pending');assert.notEqual(retry.user_id,id);
 await post('/api/auth/login',{username:applicant.username,password:pass},{},403);
 await put('/api/auth/users/'+retry.user_id,{status:'enabled'},M);
 await post('/api/auth/login',{username:applicant.username,password:pass},{});
});
await step('proof format and independent restore validation',async()=>{
 const formats=[
  ['doc','application/msword','d0cf11e0a1b11ae1'],
  ['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document','504b0304'],
  ['xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','504b0304']
 ];
 for(const [i,[ext,mime,header]] of formats.entries()){
  const day='2026-11-0'+(i+1);
  const leave={student_uid:a,class_name:c1,leave_type:'事假',start_date:day,end_date:day};
  const encoded='data:'+mime+';base64,';
  const name='材料.'+ext;
  await post('/api/leaves',{...leave,proof:{name,data:encoded+'QUJD'}},M,400);
  await post('/api/leaves',{...leave,proof:{name,data:encoded+Buffer.from(header,'hex').toString('base64')}},M);
 }
 const proof={name:'材料.csv',data:'data:text/csv;base64,'+Buffer.from('类别,说明\n证明,演示').toString('base64')};
 await post('/api/leaves',{student_uid:a,class_name:c1,leave_type:'事假',start_date:'2026-11-04',end_date:'2026-11-04',proof},M);
 const backup=await get('/api/data/backup');delete backup.authentication;
 await post('/api/data/restore',backup);
 for(const change of [
  obj=>obj.pii.students[a].real_name='姓名\n换行',
  obj=>obj.pii.students[a].student_no='编号\t带制表',
  obj=>obj.analytics.studentPractices.push({id:'p1',sourceUrl:'无效地址'}),
  obj=>obj.analytics.leaveRequests[0].proof.data='data:audio/wav;base64,QUJD'
 ]){
  const copy=structuredClone(backup);change(copy);await post('/api/data/restore',copy,A,400);
 }
 assert.equal((await get('/api/data/backup')).pii.students[a].real_name,'虚构学生甲');
});
await step('restore keeps grade expansion pending explicit confirmation',async()=>{
 const fresh='新登记班';
 await post('/api/classes',{name:fresh},A);
 await put('/api/auth/grades',{grade_name:grade,classes:[c1,c2,fresh]},A);
 const backup=await get('/api/data/backup',A);
 await post('/api/data/restore',backup,A);
 const login=await post('/api/auth/login',{username:'qa_lead',password:pass},L);
 assert.deepEqual(login.user.allowed_classes.sort(),[c1,c2].sort());
});
await step('restore rejected while explicit active new class exists, allowed after disable; derived grade lead shrinks',async()=>{
 const old=await get('/api/data/backup',A),extra='验收三班';await post('/api/classes',{name:extra},A);await put('/api/auth/grades',{grade_name:grade,classes:[c1,c2,extra]},A);await put('/api/auth/users/'+leadId,{allowed_grades:[grade]},A);
 await post('/api/auth/login',{username:'qa_lead',password:pass},L);
 const before=(await get('/api/auth/status',L)).user.scope_revision;
 const userId=await create('qa_new','homeroom_teacher',[extra],[],L,U);
 await post('/api/data/restore',old,A,400);
 await put('/api/auth/users/'+userId,{status:'disabled'},L);await post('/api/data/restore',old,A);
 assert.equal((await get('/api/auth/status',L)).authenticated,false);
 const login=await post('/api/auth/login',{username:'qa_lead',password:pass},L);assert.deepEqual(login.user.allowed_classes.sort(),[c1,c2].sort());
 assert(login.user.scope_revision>before);
 await post('/api/classes',{name:extra},A);
 await put('/api/auth/grades',{grade_name:'新年级',classes:[extra]},A);
 assert.equal((await req('PUT','/api/auth/users/'+userId,{status:'enabled'},A)).status===200,false);
});
 console.log('RESULT',JSON.stringify(results));if(results.some(r=>r.status==='FAIL'))process.exitCode=1;
}catch(e){console.error(e);process.exitCode=1}finally{await stop();fs.rmSync(dir,{recursive:true,force:true})}})();
