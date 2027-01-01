"use strict";
// Actual HTTP service, isolated fictional data, no external model requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),crypto=require('node:crypto');
const root=process.env.CLASSLENS_QA_ROOT||path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-audit004-business-')),ready=path.join(dir,'ready.json');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let proc,base,log='',pass='QAc!'+crypto.randomBytes(12).toString('hex');const A={},L={},M={},T={};
const grade='测试年级',c1='验收一班',c2='验收二班',sub='数学';
async function start(app=root,data=dir){if(fs.existsSync(ready))fs.unlinkSync(ready);proc=spawn(process.execPath,[path.join(app,'server/server.cjs'),'--data-dir',data,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['ignore','pipe','pipe']});for(const s of [proc.stdout,proc.stderr])s.on('data',x=>log+=x);for(let i=0;i<300;i++){if(proc.exitCode!==null)throw Error('startup failed '+log);if(fs.existsSync(ready)){try{const j=JSON.parse(fs.readFileSync(ready));base=j.url||'http://127.0.0.1:'+j.port;if((await fetch(base+'/api/health')).ok)return}catch{}}await sleep(100)}throw Error('startup timeout')}
async function stop(){if(proc&&proc.exitCode===null&&proc.signalCode===null){const x=new Promise(r=>proc.once('exit',r));proc.kill();await x}}
async function req(method,url,body,user=A){const h={Origin:base};if(user.cookie)h.Cookie=user.cookie;if(body!==undefined)h['Content-Type']='application/json';const res=await fetch(base+url,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});const cookies=res.headers.getSetCookie();if(cookies.length)user.cookie=cookies.map(c=>c.split(';')[0]).join('; ');const bytes=Buffer.from(await res.arrayBuffer());let j;try{j=JSON.parse(bytes.toString('utf8'))}catch{}return {status:res.status,j,bytes,mime:res.headers.get('content-type')}}
async function call(method,url,body,user=A,status=200){const r=await req(method,url,body,user);assert.equal(r.status,status,method+' '+url+' '+JSON.stringify(r.j));return r.j}
const get=(url,user,status)=>call('GET',url,undefined,user,status),post=(url,body,user,status)=>call('POST',url,body,user,status),put=(url,body,user,status)=>call('PUT',url,body,user,status),del=(url,user,status)=>call('DELETE',url,undefined,user,status);
async function create(name,role,classes,subs,actor,target){const x=await post('/api/auth/users',{username:name,password:pass,confirmPassword:pass,displayName:name,role_code:role,allowed_grades:[grade],allowed_classes:classes,allowed_subjects:subs},actor);await post('/api/auth/login',{username:name,password:pass},target);return x.user.user_id}



(async()=>{try{
await start(process.env.CLASSLENS_PRE_R8||root);await post('/api/auth/setup',{username:'qa_root',password:pass,confirmPassword:pass,displayName:'虚构校方',organization:'虚构校',gradeName:grade,classNames:[c1,c2]});await create('qa_lead','grade_lead',[],[],A,L);await create('qa_manager','homeroom_teacher',[c1],[],L,M);await create('qa_teacher','subject_teacher',[c1],[sub],M,T);
const uid=(await post('/api/students/roster',{className:c1,name:'虚构学生',no:'QA01'},M)).student.student_uid,ex=(await post('/api/v45/intake/save',{title:'虚构成绩',date:'2026-12-02',classes:[c1],subjects:[{name:sub,full:100}],scores:[{uid,subject:sub,status:'PRESENT',score:78}]},M)).exam.exam_id;
await post('/api/v45/intake/questions',{examId:ex,items:[{uid,subject:sub,questionNo:'1',questionType:'选择题',knowledgePoint:'虚构',score:70,fullScore:80}]},T);
await put('/api/scores',{examId:ex,studentUid:uid,subject:sub,status:'PRESENT',score:50,reason:'复核总分'},M);
const original=await get('/api/data/backup',A);
if(process.env.CLASSLENS_PRE_R8)assert.equal(original.analytics.questionScores[0].score,70);
await stop();
async function checkArchive(imported){
 const b=await get('/api/data/backup',A);
 const change=b.analytics.scoreHistory.find(h=>h.examId===ex&&h.studentUid===uid&&h.newScore===50);
 assert.equal(change.archivedQuestionScores.length,1);
 assert.equal(change.archivedQuestionScores[0].score,70);
 assert.equal(!!change.restored_unverified,imported);
 assert.equal(b.analytics.questionScores.length,0);
 const row={uid,subject:sub,questionNo:'1',questionType:'选择题',knowledgePoint:'虚构',score:45,fullScore:80};
 await post('/api/v45/intake/questions',{examId:ex,items:[row]},A);
 await post('/api/v45/intake/questions',{examId:ex,items:[row]},A,409);
 const saved=await get('/api/data/backup',A);
 assert.equal(saved.analytics.questionScores.length,1);
 assert.equal(saved.analytics.questionScores[0].score,45);
 assert.equal(saved.analytics.scoreHistory.find(h=>h.id===change.id).archivedQuestionScores[0].score,70);
}
await start();
await post('/api/auth/login',{username:'qa_root',password:pass},A);
await checkArchive(false);
console.log('PASS original data restart, historical rows, re-entry, duplicate prevention');
await post('/api/auth/login',{username:'qa_teacher',password:pass},T);
await put('/api/auth/grades',{grade_name:grade,classes:[c1]},A);
assert.equal((await get('/api/auth/status',T)).authenticated,true);
await put('/api/auth/grades',{grade_name:grade,classes:[]},A);
assert.equal((await get('/api/auth/status',T)).authenticated,false);
console.log('PASS unaffected teacher retained, changed teacher revoked');
await stop();
const fresh=path.join(dir,'fresh');fs.mkdirSync(fresh);await start(root,fresh);
delete A.cookie;
await post('/api/auth/setup',{username:'other_admin',password:pass,confirmPassword:pass,displayName:'虚构校方',organization:'虚构校',gradeName:grade,classNames:[c1,c2]});
const restored=await post('/api/data/restore',original,A);
assert.equal(restored.sourceVerified,false);
await checkArchive(true);
console.log('PASS clean installation accepts backup, history marked unverified, re-entry confirmed');
}finally{await stop();if(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(dir).startsWith('classlens-audit004-business-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:2});}})().catch(e=>{console.error(e.stack);process.exitCode=1});
