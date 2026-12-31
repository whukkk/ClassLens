'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const newRoot=path.resolve(__dirname,'..'),oldRoot=path.resolve(newRoot,'..','ClassLens-5.2.1'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'classlens-rbac-migrate-')),ready=path.join(dir,'ready.json');
const wait=ms=>new Promise(r=>setTimeout(r,ms)),pw='QAMigrate-52!9876',A='验收旧甲班',B='验收旧乙班',G='验收旧年级';let proc,base;
const school={},leader={},manager={},teacher={};let ids={};
async function start(root){if(fs.existsSync(ready))fs.unlinkSync(ready);let logs='';proc=spawn(process.execPath,[path.join(root,'server/server.cjs'),'--data-dir',dir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['pipe','pipe','pipe']});for(const s of [proc.stdout,proc.stderr])s.on('data',d=>logs+=String(d));for(let i=0;i<250;i++){if(proc.exitCode!==null)throw Error('server exit: '+logs.slice(-1200));if(fs.existsSync(ready)){try{base=JSON.parse(fs.readFileSync(ready)).url;if((await fetch(base+'/api/health')).ok)return}catch{}}await wait(100)}throw Error('startup timeout')}
async function stop(){if(!proc||proc.exitCode!==null||proc.signalCode!==null)return;const end=new Promise(r=>proc.once('exit',r));try{proc.stdin.end('shutdown\n')}catch{}await Promise.race([end,wait(2000)]);if(proc.exitCode===null&&proc.signalCode===null){proc.kill();await end}}
async function call(method,route,body,jar=school,status=200){const headers={Origin:base};if(jar.cookie)headers.Cookie=jar.cookie;if(body!==undefined)headers['Content-Type']='application/json';const resp=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});if(resp.headers.getSetCookie().length)jar.cookie=resp.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');let data=await resp.json();assert.equal(resp.status,status,method+' '+route+' '+JSON.stringify(data).slice(0,400));return data}
async function login(j,u){j.cookie='';await call('POST','/api/auth/login',{username:u,password:pw},j);assert(j.cookie)}
async function boot(j){return call('GET','/api/bootstrap',undefined,j)}
const q=x=>'?'+new URLSearchParams(x);
(async()=>{try{
 assert(fs.existsSync(path.join(oldRoot,'server','server.cjs')),'5.2.1 source missing; cannot reproduce migration');
 await start(oldRoot);await call('POST','/api/auth/setup',{username:'oldschool',password:pw,confirmPassword:pw,displayName:'旧版校方',organization:'独立虚构学校',gradeName:G,classNames:[A,B]});
 async function make(username,role,cl,sub,actor,j){const r=await call('POST','/api/auth/users',{username,password:pw,confirmPassword:pw,displayName:username,role_code:role,allowed_classes:cl,allowed_subjects:sub,allowed_grades:[G]},actor);await login(j,username);return r.user.user_id}
 ids.l=await make('oldleader','grade_lead',[],[],school,leader);ids.m=await make('oldmanager','homeroom_teacher',[A],[],leader,manager);ids.t=await make('oldteacher','subject_teacher',[A],['数学'],manager,teacher);
 const before={};for(const [k,j] of [['l',leader],['m',manager],['t',teacher]]){const b=await boot(j);before[k]={classes:b.classes,currentUser:b.currentUser.user_id,subjects:b.currentUser.allowed_subjects};}
 assert.deepEqual(before.t.classes,[A]);assert.deepEqual(before.m.classes,[A]);assert.deepEqual(new Set(before.l.classes),new Set([A,B]));
 const sa=(await call('POST','/api/students/roster',{name:'5.2.1旧虚构学生',no:'old101',className:A,gradeName:G})).student.student_uid;
 await call('POST','/api/students/roster',{name:'其他班旧学生',no:'old102',className:B,gradeName:G});
 ids.chat=(await call('POST','/api/ai/chats',{title:'5.2.1旧模型会话'},teacher,201)).chat.id;
 ids.exam=(await call('POST','/api/v45/intake/save',{title:'5.2.1真实考试',date:'2026-12-20',classes:[A],subjects:[{name:'数学',full:100}],scores:[{uid:sa,subject:'数学',status:'PRESENT',score:78}],papers:[]})).exam.exam_id;
 ids.todo=(await call('POST','/api/todos',{title:'5.2.1已存在待办',class_name:A,subject:'数学',due_date:'2027-02-12'},teacher)).todo.todo_id;
 await stop();console.log('PASS 5.2.1 isolated business scores, accounts, task and a real persisted local AI chat created');
 const {DatabaseSync}=require('node:sqlite');let oldVersions={};for(const n of ['classlens','ai']){const d=new DatabaseSync(path.join(dir,n+'.sqlite3'),{readOnly:true});try{oldVersions[n]=d.prepare('PRAGMA user_version').get().user_version}finally{d.close()};assert(oldVersions[n]<530)}
 await start(newRoot);for(const [j,u] of [[school,'oldschool'],[leader,'oldleader'],[manager,'oldmanager'],[teacher,'oldteacher']])await login(j,u);
 for(const [k,j] of [['l',leader],['m',manager],['t',teacher]]){const b=await boot(j);assert.deepEqual(b.classes,before[k].classes);assert.equal(b.currentUser.user_id,before[k].currentUser);assert.deepEqual(b.currentUser.allowed_subjects,before[k].subjects);}
 const r=await call('GET','/api/analysis/class'+q({examId:ids.exam,className:A,subject:'数学'}),undefined,teacher);assert.equal(r.overview.avgRate,78);
 await call('GET','/api/students/roster'+q({className:B}),undefined,teacher,403);await call('GET','/api/students/roster'+q({className:B}),undefined,manager,403);
 assert((await call('GET','/api/todos',undefined,teacher)).todos.some(x=>x.todo_id===ids.todo&&x.title==='5.2.1已存在待办'));
 // Existing chat must remain physically present and never expand its scope. Chat may be safely locked only if actual scope fingerprint changes.
 const chats=await call('GET','/api/ai/chats',undefined,teacher);assert(chats.chats.some(x=>x.id===ids.chat));await call('GET','/api/ai/chats/'+ids.chat,undefined,manager,404);
 let backups={};for(const n of ['classlens','ai']){const list=fs.readdirSync(dir).filter(x=>new RegExp('^'+n+'-pre5\\.3-.*\\.sqlite3$').test(x));assert.equal(list.length,1,'one '+n+' pre5.3 backup');backups[n]=list[0];const d=new DatabaseSync(path.join(dir,list[0]),{readOnly:true});try{assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(d.prepare('PRAGMA user_version').get().user_version,oldVersions[n]);if(n==='ai')assert.equal(d.prepare('SELECT title FROM ai_chats WHERE id=?').get(ids.chat).title,'5.2.1旧模型会话')}finally{d.close()}}
 console.log('PASS real previous-version persisted data remains exact, scope and accounts unchanged, both SQLite migration backups integrity_check=ok');
 await stop();await start(newRoot);await login(teacher,'oldteacher');assert.deepEqual((await boot(teacher)).classes,[A]);assert.equal((await call('GET','/api/analysis/class'+q({examId:ids.exam,className:A,subject:'数学'}),undefined,teacher)).overview.avgRate,78);await stop();
 for(const n of ['classlens','ai']){const list=fs.readdirSync(dir).filter(x=>new RegExp('^'+n+'-pre5\\.3-.*\\.sqlite3$').test(x));assert.deepEqual(list,[backups[n]],'repeat startup must not overwrite/duplicate '+n+' backup');const active=new DatabaseSync(path.join(dir,n+'.sqlite3'),{readOnly:true});try{assert.equal(active.prepare('PRAGMA user_version').get().user_version,530);assert.equal(active.prepare('PRAGMA integrity_check').get().integrity_check,'ok')}finally{active.close()}}
 console.log('PASS repeated migration restart preserves data/permissions and does not create duplicate backups, both databases user_version=530');
}catch(e){console.error(e);process.exitCode=1}finally{await stop();if(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(dir).startsWith('classlens-rbac-migrate-'))try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:2})}catch{}}})();
