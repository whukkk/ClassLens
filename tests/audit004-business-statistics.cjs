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
await start();await post('/api/auth/setup',{username:'qa_root',password:pass,confirmPassword:pass,displayName:'虚构校方',organization:'虚构校',gradeName:grade,classNames:[c1,c2]});await create('qa_lead','grade_lead',[],[],A,L);await create('qa_manager','homeroom_teacher',[c1],[],L,M);await create('qa_other','homeroom_teacher',[c2],[],L,N);await create('qa_teacher','subject_teacher',[c1],[sub],M,T);
let a=(await post('/api/students/roster',{className:c1,name:'虚构甲',no:'A001'},M)).student.student_uid,b=(await post('/api/students/roster',{className:c1,name:'虚构乙',no:'A002'},M)).student.student_uid,c=(await post('/api/students/roster',{className:c2,name:'虚构丙',no:'B001'},N)).student.student_uid;
const mk=async(title,date,classes,subjects,scores)=>(await post('/api/v45/intake/save',{title,date,classes,subjects,scores},A)).exam;
const score=(uid,subject,value,status='PRESENT')=>({uid,subject,score:value,status});
const math={name:'数学',full:100},chinese={name:'语文',full:100};
const e1=await mk('一班首次','2026-12-01',[c1],[math,chinese],[score(a,sub,70),score(a,'语文',90),score(b,sub,60)]);
const other=await mk('二班单独考试','2026-12-02',[c2],[math],[score(c,sub,30)]);
const noData=await mk('一班无实考','2026-12-03',[c1],[math],[score(a,sub,null,'ABSENT')]);
const last=await mk('一班最后','2026-12-04',[c1],[math,chinese],[score(a,sub,80),score(a,'语文',100),score(b,sub,70)]);
await step('班级趋势排除未参考班级，不把全员缺考当零分，不计算虚假波动',async()=>{let x=await get(q('/api/analysis/class',{examId:last.exam_id,className:c1}),L);assert(!x.examTrends.some(r=>r.exam_id===other.exam_id));let empty=x.examTrends.find(r=>r.exam_id===noData.exam_id);assert.equal(empty.avgRate,null);assert.equal(empty.stdDevRate,null);assert.equal(x.overview.avgRateDelta,10);assert.equal(x.overview.avg,180,'完整总分只计实考全部学科的学生，不能将乙的数学70当作完整两科总分');});
await step('学期汇总只列入本班且允许计入学期的考试',async()=>{await put('/api/exams/'+e1.exam_id,{include_in_term_summary:false},A);let x=await get(q('/api/reports/preview',{type:'term_summary',examId:last.exam_id,className:c1}),L);let s=JSON.stringify(x);assert(!s.includes('一班首次'));assert(!s.includes('二班单独考试'));assert(s.includes('一班最后'));});
await step('成长记录拒绝无效日期和复查早于观察日',async()=>{await post('/api/students/'+a+'/growth-notes',{subject:sub,content:'虚构观察',date:'2026-02-30'},T,400);await post('/api/students/'+a+'/growth-notes',{subject:sub,content:'虚构观察',date:'2026-12-10',next_check_date:'2026-12-09'},T,400)});
await step('排课星期以真实日期为准，不采信错误显示',async()=>{let z=(await post('/api/schedules',{class_name:c1,subject:sub,topic:'虚构排课',date:'2026-12-01',weekday:'周日',time_slot:'09:00-10:00'},T)).schedule;assert.equal(z.weekday,'周二')});
}finally{await stop();console.log('RESULT',JSON.stringify({pass:results.filter(x=>x.status==='PASS').length,fail:results.filter(x=>x.status==='FAIL').length,results}));if(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(dir).startsWith('classlens-audit004-business-'))fs.rmSync(dir,{recursive:true,force:true,maxRetries:2});process.exitCode=results.some(x=>x.status==='FAIL')?1:0}})().catch(e=>{console.error(e.stack);process.exitCode=1});
