'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const newRoot=path.resolve(__dirname,'..'),oldRoot=path.resolve(newRoot,'..','ClassLens'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-rbac-migrate-')),ready=path.join(dir,'ready.json');
const wait=ms=>new Promise(r=>setTimeout(r,ms)),pw='OldPass!10',A='验收旧甲班',B='验收旧乙班',G='验收旧年级';let proc,base;
const school={},leader={},manager={},teacher={};let ids={};
async function start(root){if(fs.existsSync(ready))fs.unlinkSync(ready);let logs='';proc=spawn(process.execPath,[path.join(root,'server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['pipe','pipe','pipe']});for(const s of [proc.stdout,proc.stderr])s.on('data',d=>logs+=String(d));for(let i=0;i<250;i++){if(proc.exitCode!==null)throw Error('server exit: '+logs.slice(-1200));if(fs.existsSync(ready)){try{base=JSON.parse(fs.readFileSync(ready)).url;if((await fetch(base+'/api/health')).ok)return}catch{}}await wait(100)}throw Error('startup timeout')}
async function stop(){if(!proc||proc.exitCode!==null||proc.signalCode!==null)return;const end=new Promise(r=>proc.once('exit',r));try{proc.stdin.end('shutdown\n')}catch{}await Promise.race([end,wait(2000)]);if(proc.exitCode===null&&proc.signalCode===null){proc.kill();await end}}
async function call(method,route,body,jar=school,status=200){const headers={Origin:base};if(jar.cookie)headers.Cookie=jar.cookie;if(body!==undefined)headers['Content-Type']='application/json';const resp=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});if(resp.headers.getSetCookie().length)jar.cookie=resp.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');let data=await resp.json();assert.equal(resp.status,status,method+' '+route+' '+JSON.stringify(data).slice(0,400));return data}
async function login(j,u){j.cookie='';await call('POST','/api/auth/login',{username:u,password:pw},j);assert(j.cookie)}
async function boot(j){return call('GET','/api/bootstrap',undefined,j)}
const q=x=>'?'+new URLSearchParams(x);
(async()=>{try{
 assert(fs.existsSync(path.join(oldRoot,'server','server.cjs')),'original 5.0.1 source missing; cannot reproduce migration');
 await start(oldRoot);await call('POST','/api/auth/setup',{username:'oldschool',password:pw,displayName:'旧版校方',organization:'独立虚构学校',classNames:[A,B]});
 async function make(username,role,cl,sub,j){const r=await call('POST','/api/auth/users',{username,password:pw,displayName:username,role_code:role,allowed_classes:cl,allowed_subjects:sub,allowed_grades:[G]},school);await login(j,username);return r.user.user_id}
 ids.l=await make('oldleader','grade_lead',[A],['*'],leader);ids.m=await make('oldmanager','homeroom_teacher',[A],['*'],manager);ids.t=await make('oldteacher','teacher',[A],['数学'],teacher);
 const before={};for(const [k,j] of [['l',leader],['m',manager],['t',teacher]]){const b=await boot(j);before[k]={classes:b.classes,currentUser:b.currentUser.user_id,subjects:b.currentUser.allowed_subjects};assert.deepEqual(b.classes,[A]);}
 const sa=(await call('POST','/api/students/roster',{name:'旧版虚构学生',no:'old101',className:A,gradeName:G})).student.student_uid;
 await call('POST','/api/students/roster',{name:'其他班旧学生',no:'old102',className:B,gradeName:G});
 ids.chat=(await call('POST','/api/ai/chats',{title:'旧版虚构模型会话'},teacher,201)).chat.id;
 ids.exam=(await call('POST','/api/v45/intake/save',{title:'旧版真实考试',date:'2026-12-20',classes:[A],subjects:[{name:'数学',full:100}],scores:[{uid:sa,subject:'数学',status:'PRESENT',score:78}],papers:[]})).exam.exam_id;
 await stop();console.log('PASS original 5.0.1 isolated data and legacy accounts actually created');
 await start(newRoot);for(const [j,u] of [[school,'oldschool'],[leader,'oldleader'],[manager,'oldmanager'],[teacher,'oldteacher']])await login(j,u);
 for(const [k,j] of [['l',leader],['m',manager],['t',teacher]]){const b=await boot(j);assert.deepEqual(b.classes,before[k].classes);assert.equal(b.currentUser.user_id,before[k].currentUser);assert.deepEqual(b.currentUser.allowed_subjects,before[k].subjects);}
 const r=await call('GET','/api/analysis/class'+q({examId:ids.exam,className:A,subject:'数学'}),undefined,teacher);assert.equal(r.overview.avgRate,78);
 const backups=fs.readdirSync(dir).filter(x=>/^ai-pre5\.3-.*\.sqlite3$/.test(x));assert.equal(backups.length,1,'one original AI database backup');
 const {DatabaseSync}=require('node:sqlite'),backupDb=new DatabaseSync(path.join(dir,backups[0]),{readOnly:true});try{assert.equal(backupDb.prepare('SELECT title FROM ai_chats WHERE id=?').get(ids.chat).title,'旧版虚构模型会话')}finally{backupDb.close()}
 console.log('PASS original ten-character password hashes, IDs, existing grades and data retained; old AI chat preserved in actual SQLite backup');
 await call('PUT','/api/auth/grades',{grade_name:G,classes:[A,B]},school);
 // Scope mapping revokes old sessions; log in again before checking the persisted permissions.
 for(const [j,u] of [[leader,'oldleader'],[manager,'oldmanager'],[teacher,'oldteacher']])await login(j,u);
 for(const [j,name] of [[leader,'leader'],[manager,'manager'],[teacher,'teacher']]){assert.deepEqual((await boot(j)).classes,[A],name+' expanded on grade mapping');await call('GET','/api/students/roster'+q({className:B}),undefined,j,403)}
 await stop();await start(newRoot);await login(leader,'oldleader');await login(teacher,'oldteacher');assert.deepEqual((await boot(leader)).classes,[A]);assert.deepEqual((await boot(teacher)).classes,[A]);
 await stop();assert.equal(fs.readdirSync(dir).filter(x=>/^ai-pre5\.3-.*\.sqlite3$/.test(x)).length,1,'repeated boot must not duplicate AI backup');const aiDb=new DatabaseSync(path.join(dir,'ai.sqlite3'),{readOnly:true});try{assert.equal(aiDb.prepare('PRAGMA user_version').get().user_version,530)}finally{aiDb.close()}
 console.log('PASS explicit grade grouping does not expand any legacy scope; repeated same-dir migration idempotent');
}catch(e){console.error(e);process.exitCode=1}finally{await stop();if(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(dir).startsWith('classlens-rbac-migrate-'))try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:2})}catch{}}})();
