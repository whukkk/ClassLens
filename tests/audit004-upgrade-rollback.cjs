'use strict';
// A real two-version HTTP upgrade/rollback rehearsal using only generated fixture data.
// Arguments: complete old v0.0.3 package root, complete new package root (or audit checkout).
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),http=require('node:http');
const {spawn}=require('node:child_process');
const old=path.resolve(process.argv[2]||''),candidate=path.resolve(process.argv[3]||'');
assert(fs.existsSync(path.join(old,'server/server.cjs'))&&fs.existsSync(path.join(candidate,'server/server.cjs'))&&old!==candidate,'pass distinct old/new package roots');
function readVersion(p){
 const file=fs.existsSync(path.join(p,'package-info.json'))?'package-info.json':'package.json';
 const version=JSON.parse(fs.readFileSync(path.join(p,file),'utf8').replace(/^\uFEFF/,'')).version;
 assert.match(version,/^\d+\.\d+\.\d+$/);return version;
}
const oldVer=readVersion(old),newVer=readVersion(candidate);assert.notEqual(oldVer,newVer);
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ClassLens-upgrade-rehearsal-'));
const live=path.join(root,'live'),snapshot=path.join(root,'snapshot'),rollback=path.join(root,'rollback');
const password='Fixture!'+crypto.randomBytes(15).toString('hex'),secret='fixture-key-'+crypto.randomBytes(8).toString('hex');
const C='虚构一班',C2='虚构二班',G='虚构年级',S='数学',score=73,attachment='仅用于升级验收的虚构附件';
const appearance={theme:'custom',background:'#112233',accent:'#334455',customBackground:'#112233',customAccent:'#334455',glass:61,wallKind:'theme',wall:'',wallStrength:43};
let child,base,model,modelPort,fixture={},passes=0;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function pass(name){console.log('PASS',name);passes++}
async function start(pkg,datadir){
 const ready=path.join(root,'ready-'+crypto.randomUUID()+'.json');
 const exe=fs.existsSync(path.join(pkg,'runtime/node.exe'))?path.join(pkg,'runtime/node.exe'):process.execPath;
 let stderr='';child=spawn(exe,[path.join(pkg,'server/server.cjs'),'--data-dir',datadir,'--port','0','--ready-file',ready],{windowsHide:true,stdio:['pipe','ignore','pipe'],env:{...process.env,CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS:String(modelPort)}});
 child.stderr.on('data',d=>stderr+=d.toString());
 for(let i=0;i<300;i++){if(child.exitCode!==null)throw Error('fixture startup failed: '+stderr.replaceAll(secret,'[REDACTED]'));if(fs.existsSync(ready)){base=JSON.parse(fs.readFileSync(ready,'utf8')).url;return}await delay(100)}
 throw Error('readiness timeout');
}
async function stop(){if(!child||child.exitCode!==null||child.signalCode!==null)return;const done=new Promise(r=>child.once('exit',r));child.stdin.end('shutdown\n');await Promise.race([done,delay(6000)]);if(child.exitCode===null&&child.signalCode===null){child.kill();await done;throw Error('backend did not shut down normally')}}
async function request(method,route,data,jar={},status=200){
 const headers={Origin:base};if(jar.cookie)headers.Cookie=jar.cookie;if(data!==undefined)headers['Content-Type']='application/json';
 const r=await fetch(base+route,{method,headers,body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(20000)});
 const cookie=r.headers.get('set-cookie');if(cookie)jar.cookie=cookie.split(';')[0];
 const raw=await r.text(),ct=r.headers.get('content-type')||'';const parsed=ct.includes('json')?JSON.parse(raw):raw;
 assert.equal(r.status,status,method+' '+route+' '+raw.slice(0,300).replaceAll(secret,'[REDACTED]'));return parsed;
}
const get=(u,j,s)=>request('GET',u,undefined,j,s),post=(u,b,j,s)=>request('POST',u,b,j,s),put=(u,b,j,s)=>request('PUT',u,b,j,s);
async function login(username){const j={},r=await post('/api/auth/login',{username,password},j);j.id=r.user.user_id;return j}
const account=(username,role_code,allowed_classes,allowed_subjects)=>({username,displayName:username,password,confirmPassword:password,role_code,allowed_classes,allowed_subjects,allowed_grades:[G]});
async function seed(){
 let admin={};let r=await post('/api/auth/setup',{username:'upgrade_admin',password,confirmPassword:password,displayName:'虚构校方',organization:'虚构学校',gradeName:G,classNames:[C,C2]},admin);admin.id=r.user.user_id;
 await post('/api/auth/users',account('upgrade_lead','grade_lead',[],[]),admin);const lead=await login('upgrade_lead');
 await post('/api/auth/users',account('upgrade_manager','homeroom_teacher',[C],[]),lead);const manager=await login('upgrade_manager');
 await post('/api/auth/users',account('upgrade_teacher','subject_teacher',[C],[S]),manager);const teacher=await login('upgrade_teacher');
 const stu=(await post('/api/students/roster',{className:C,name:'虚构学生甲',no:'UP100'},manager)).student;
 const other=(await post('/api/students/roster',{className:C2,name:'虚构学生乙',no:'UP200'},admin)).student;
 const ex=(await post('/api/v45/intake/save',{title:'升级验收虚构考试',date:'2026-12-01',classes:[C],subjects:[{name:S,full:100}],scores:[{uid:stu.student_uid,subject:S,status:'PRESENT',score}],papers:[]},manager)).exam;
 const uploaded=await post('/api/files',{name:'fictional.txt',type:'text/plain',data:Buffer.from(attachment).toString('base64'),className:C,subject:S},teacher);
 const file=uploaded.file||uploaded;
 await post('/api/students/'+stu.student_uid+'/papers',{id:file.id,name:file.name,size:file.size,subject:S,type:file.type},teacher);
 await put('/api/auth/preferences',{key:'appearance',value:appearance,expectedUserId:teacher.id},teacher);
 const profile=(await post('/api/ai/profiles',{name:'本地虚构模型',baseUrl:'http://127.0.0.1:'+modelPort+'/v1',apiKey:secret,allowLocal:true,models:['fixture'],responseMode:'json'},admin,201)).profile;
 const chat=(await post('/api/ai/chats',{title:'升级验收会话'},admin,201)).chat;
 const response=await post('/api/ai/chats/'+chat.id+'/stream',{profileId:profile.id,model:'fixture',text:'升级前虚构提问'},admin);
 assert(String(response).includes('fixture-response'),'mock response missing');
 fixture={teacherId:teacher.id,stu:stu.student_uid,other:other.student_uid,exam:ex.exam_id,file:file.id,profile:profile.id,chat:chat.id};
 pass('旧版本生成账号层级、真实成绩、绑定附件、个人外观、已加密模型凭据及成功对话');
}
async function verify(version){
 assert.equal((await get('/api/health')).version,version);
 const admin=await login('upgrade_admin'),teacher=await login('upgrade_teacher');
 assert.equal(teacher.id,fixture.teacherId);
 const boot=await get('/api/bootstrap',teacher);
 assert.equal(boot.currentUser.role_code,'subject_teacher');assert.deepEqual(boot.classes,[C]);
 await get('/api/students/'+fixture.other,teacher,403);
 const view=await get('/api/v45/intake/context?'+new URLSearchParams({examId:fixture.exam}),teacher);
 assert.equal(view.scores.find(x=>x.uid===fixture.stu&&x.subject===S).score,score);
 assert.equal(await get('/api/files/'+fixture.file,teacher),attachment);
 const pref=await get('/api/auth/preferences',teacher);assert.deepEqual(pref.preferences.appearance,appearance);
 const chat=await get('/api/ai/chats/'+fixture.chat,admin);assert(chat.messages.some(x=>x.role==='assistant'&&String(x.content).includes('fixture-response')));
 const test=await post('/api/ai/profiles/'+fixture.profile+'/test',{model:'fixture'},admin);
 assert.equal(test.mode,'json');
 pass(version+' 登录及身份范围、成绩、真实附件字节、加密偏好、历史会话与原加密模型密钥解密验证');
}
function checksums(dir){return Object.fromEntries(fs.readdirSync(dir).filter(n=>fs.statSync(path.join(dir,n)).isFile()).sort().map(n=>[n,crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,n))).digest('hex')]))}
(async()=>{try{
 model=http.createServer(async(req,res)=>{if(req.headers.authorization!=='Bearer '+secret){res.writeHead(401);return res.end()}if(req.url==='/v1/models'){res.setHeader('content-type','application/json');return res.end('{"data":[{"id":"fixture"}]}')}for await(const chunk of req){}res.setHeader('content-type','application/json');res.end('{"choices":[{"message":{"content":"fixture-response"},"finish_reason":"stop"}]}')});
 await new Promise(r=>model.listen(0,'127.0.0.1',r));modelPort=model.address().port;
 await start(old,live);assert.equal((await get('/api/health')).version,oldVer);await seed();await verify(oldVer);await stop();assert(!fs.existsSync(path.join(live,'server.lock')));
 fs.cpSync(live,snapshot,{recursive:true,errorOnExist:true}); const original=checksums(snapshot);
 for(const n of ['classlens.sqlite3','ai.sqlite3','events.sqlite3','model-master-key.dpapi','.classlens-managed'])assert(original[n],n+' missing in full snapshot');pass('旧版正常停机后完成完整同账户数据目录快照');
 await start(candidate,live);await verify(newVer);await stop();assert(!fs.existsSync(path.join(live,'server.lock')));
 fs.cpSync(snapshot,rollback,{recursive:true,errorOnExist:true});assert.deepEqual(checksums(rollback),original);
 await start(old,rollback);await verify(oldVer);await stop();assert.deepEqual(checksums(snapshot),original);
 pass('独立还原副本能够重新使用旧版；快照本身未被改写');
 console.log('SUMMARY PASS='+passes+'; isolated fixture only; no customer data');
}catch(e){console.error(e.message.replaceAll(secret,'[REDACTED]').replaceAll(password,'[REDACTED]'));process.exitCode=1}finally{try{await stop()}catch{}if(model){model.closeAllConnections();await new Promise(r=>model.close(r))}}})();
