'use strict';
const {randomUUID,createHash}=require('node:crypto');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const clone=v=>JSON.parse(JSON.stringify(v));
function createStore(db,DEFAULT_SETTINGS){
 db.exec("CREATE TABLE IF NOT EXISTS business_records(collection TEXT NOT NULL,record_key TEXT NOT NULL,ordinal INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(collection,record_key)); CREATE TABLE IF NOT EXISTS business_meta(name TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS business_files(id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL,size INTEGER NOT NULL,owner TEXT NOT NULL,class_name TEXT NOT NULL,subject TEXT NOT NULL,created_at TEXT NOT NULL,content BLOB NOT NULL)");
 const arrays=['classes','studentPapers','studentPractices','users','exams','scores','questionScores','v45ExamPapers','v4Corrections','scoreHistory','communications','interventions','stageGoals','templates','reports','dataImports','dataVersions','chatHistory','savedQueries','schedules','todos','notifications','teachingPlans','lessonPreps','assignments','assessments','resources','leaveRequests','classActivities','dutySchedules','teacherCollabs','studentGrowthNotes','auditLogs','reviewRecords','aiActionReceipts'];
 const objects=['alertActions','attendance'];
 function defaults(){return Object.assign({organization:{org_id:'org_local',name:'',academic_year:'',semester:'',retention_days:365},settings:clone(DEFAULT_SETTINGS)},Object.fromEntries(arrays.map(k=>[k,[]])),Object.fromEntries(objects.map(k=>[k,{}])))}
 const empty=()=>({pii:{students:{}},analytics:defaults(),snapshots:{}});
 let state=empty(), inRoute=false;
 function load(){
  state=empty();
  for(const row of db.prepare('SELECT name,value FROM business_meta').all()){const v=JSON.parse(row.value);if(row.name==='organization'||row.name==='settings')state.analytics[row.name]=v;}
  for(const row of db.prepare('SELECT collection,record_key,payload FROM business_records ORDER BY collection,ordinal').all()){
   const v=JSON.parse(row.payload);if(row.collection==='students')state.pii.students[row.record_key]=v;
   else if(row.collection==='snapshots')state.snapshots[row.record_key]=v;
   else if(arrays.includes(row.collection))state.analytics[row.collection].push(v);
   else if(objects.includes(row.collection))state.analytics[row.collection][row.record_key]=v;
  }
  // merge schema defaults without creating users, classes or sample scores.
  const d=defaults();state.analytics.settings={...d.settings,...state.analytics.settings,subjectRules:{...d.settings.subjectRules,...state.analytics.settings.subjectRules},analysisRules:{...d.settings.analysisRules,...state.analytics.settings.analysisRules},alertThresholds:{...d.settings.alertThresholds,...state.analytics.settings.alertThresholds},llmConfig:{enabled:false,provider:'openai_compatible',baseUrl:'',model:'',apiKey:'',desensitizeBeforeCall:true}};
 }
 const stmtInsert=db.prepare('INSERT INTO business_records(collection,record_key,ordinal,payload) VALUES(?,?,?,?) ON CONFLICT(collection,record_key) DO UPDATE SET ordinal=excluded.ordinal,payload=excluded.payload WHERE ordinal<>excluded.ordinal OR payload<>excluded.payload');
 const stmtMeta=db.prepare('INSERT INTO business_meta(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
 function write(){
  db.exec('SAVEPOINT business_write');
  try{
   const remaining=new Map();for(const row of db.prepare('SELECT collection,record_key FROM business_records').all()){if(!remaining.has(row.collection))remaining.set(row.collection,new Set());remaining.get(row.collection).add(row.record_key)}
   const put=(name,map)=>Object.entries(map).forEach(([key,v],n)=>{stmtInsert.run(name,key,n,JSON.stringify(v));remaining.get(name)?.delete(key)});
   const remove=db.prepare('DELETE FROM business_records WHERE collection=? AND record_key=?');
   put('students',state.pii.students);put('snapshots',state.snapshots);
   for(const k of arrays)put(k,state.analytics[k]||[]);
   for(const k of objects)put(k,state.analytics[k]||{});
   for(const [c,keys] of remaining)for(const k of keys)remove.run(c,k);
   stmtMeta.run('organization',JSON.stringify(state.analytics.organization));stmtMeta.run('settings',JSON.stringify({...state.analytics.settings,llmConfig:{enabled:false,provider:'openai_compatible',baseUrl:'',model:'',apiKey:'',desensitizeBeforeCall:true}}));
   db.exec('RELEASE business_write');
  }catch(e){db.exec('ROLLBACK TO business_write; RELEASE business_write');throw e}
 }
 function begin(){inRoute=true;}
 function end(ok,previous){inRoute=false;if(ok){if(JSON.stringify(state)!==JSON.stringify(previous))write()}else state=previous}
 function persist(){if(!inRoute)write()}
 function getPiiVault(){return state.pii}
 function getAnalyticsStore(){return state.analytics}
 function getSubjectRule(subject,fallbackFullScore=100){return state.analytics.settings.subjectRules[subject]||{fullScore:Number(fallbackFullScore)||100,passScore:Math.round((Number(fallbackFullScore)||100)*.6),excellentScore:Math.round((Number(fallbackFullScore)||100)*.85),lowScore:Math.round((Number(fallbackFullScore)||100)*.45),weight:1}}
 function appendAuditLog({user,action,resource,detail,result='ALLOW',className='',subject=''}){state.analytics.auditLogs.unshift({class_name:className,subject,log_id:'log_'+randomUUID(),user_id:user?.user_id||'system',user_name:user?.display_name||'系统',role_code:user?.role_code||'system',action,resource,detail:String(detail||'').slice(0,4000),result,created_at:new Date().toISOString()});}
 function createVersionSnapshot(label,user){let a=state.analytics,id='ver_'+randomUUID(),meta={version_id:id,label:String(label),created_by:user?.display_name||'系统',created_at:new Date().toISOString(),exam_count:a.exams.length,score_count:a.scores.length};state.snapshots[id]={...meta,pii:clone(state.pii),analytics:clone({exams:a.exams,scores:a.scores,questionScores:a.questionScores,interventions:a.interventions,stageGoals:a.stageGoals,v45ExamPapers:a.v45ExamPapers})};a.dataVersions.unshift(meta);let keys=Object.keys(state.snapshots);if(keys.length>25)delete state.snapshots[keys[0]];a.dataVersions=a.dataVersions.filter(v=>state.snapshots[v.version_id]);persist();return meta}
 function restoreVersionSnapshot(id,user){const snap=state.snapshots[id];if(!snap)throw new Error('历史版本不存在');for(const p of snap.analytics.v45ExamPapers||[])if(!db.prepare('SELECT 1 FROM business_files WHERE id=?').get(p.id))throw new Error('该历史版本包含已删除附件，无法完整恢复');createVersionSnapshot('恢复前备份',user);state.pii=clone(snap.pii);Object.assign(state.analytics,clone(snap.analytics));appendAuditLog({user,action:'VERSION_RESTORE',resource:id});persist();return {version_id:id,label:snap.label,exams:state.analytics.exams.length,scores:state.analytics.scores.length}}
 function upsertStudentPii({realName,studentNo,className,gradeName=''}){let name=String(realName||'').trim(),no=String(studentNo||'').trim(),cls=String(className||'').trim();if(!name||name.length>100||!no||no.length>100||!state.analytics.classes.includes(cls))throw new Error('请填写学生姓名、唯一学号及已登记班级');try{const g=db.prepare('SELECT grade_name FROM auth_grade_classes WHERE class_name=?').get(cls);if(g)gradeName=g.grade_name}catch{}const v=state.pii.students;let old=Object.values(v).find(s=>s.student_no===no);if(old){if(old.real_name!==name||old.class_name!==cls)throw new Error('该学号已存在且姓名或班级不一致，请由管理员核实');if(gradeName&&old.grade_name!==gradeName)old.grade_name=String(gradeName);return {record:old,changeType:'MATCHED'}}const uid='st_'+randomUUID();const rec={student_uid:uid,alias_code:'学生_'+uuidShort(uid),student_no:no,real_name:name,class_name:cls,grade_name:String(gradeName||''),status:'ACTIVE',previous_class:null,guardian_contact_masked:'',created_at:new Date().toISOString()};v[uid]=rec;return {record:rec,changeType:'CREATED'}}
 function uuidShort(uid){return uid.slice(-8)}
 function getStudentPii(uid){return state.pii.students[uid]||null}
 function listAllStudentsPii(){return Object.values(state.pii.students).sort((a,b)=>String(a.student_no).localeCompare(String(b.student_no),'zh-CN'))}
 function clearAllData(user){const old=state.analytics;state.pii={students:{}};state.snapshots={};state.analytics={...defaults(),organization:old.organization,users:old.users,classes:old.classes,settings:old.settings,dataVersions:[],auditLogs:old.auditLogs,scoreHistory:old.scoreHistory,aiActionReceipts:old.aiActionReceipts};appendAuditLog({user,action:'DATA_CLEAR',resource:'all'});persist()}
 function exportFullBackup(){
  const refs=[...state.analytics.v45ExamPapers,...state.analytics.studentPapers],bound=new Set(refs.map(p=>p.id));if(bound.size!==refs.length)throw Error('附件存在重复关联，请先由维护人员修复');const files=db.prepare('SELECT * FROM business_files').all().filter(f=>bound.has(f.id)).map(({content,...f})=>{const bytes=Buffer.from(content);if(bytes.length!==f.size)throw Error('附件大小不一致，无法导出完整备份');return {...f,sha256:digest(bytes),data:bytes.toString('base64')}});if(files.length!==bound.size)throw Error('存在缺失的关联附件，无法导出完整备份');
  return {exportedAt:new Date().toISOString(),version:'5.0.0',backupFormat:'classlens-business-1',pii:clone(state.pii),analytics:clone({...state.analytics,users:[],settings:{...state.analytics.settings,llmConfig:{enabled:false}}}),snapshots:clone(state.snapshots),files};
 }
 function restoreFromBackupPayload(backup,user){
  const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v), valid=(condition,msg)=>{if(!condition)throw Error(msg)};
  const str=(v,max=255)=>typeof v==='string'&&v.length>0&&v.length<=max;
  valid(backup?.version==='5.0.0'&&backup.backupFormat==='classlens-business-1'&&isObj(backup.pii?.students)&&isObj(backup.analytics)&&Array.isArray(backup.files)&&isObj(backup.snapshots),'请选择本版本导出的完整业务数据备份');
  const a=backup.analytics,students=backup.pii.students,users=clone(state.analytics.users),userIds=new Set(users.map(u=>u.user_id));
  for(const k of arrays)if(k!=='users'&&k!=='scoreHistory'&&k!=='aiActionReceipts')valid(Array.isArray(a[k]),'备份缺少业务集合：'+k);
  for(const k of objects)valid(isObj(a[k]),'备份缺少业务集合：'+k);
  valid(isObj(a.settings)&&isObj(a.settings.subjectRules)&&isObj(a.organization),'备份设置无效');
  const classes=new Set(a.classes), noSet=new Set();
  valid(classes.size===a.classes.length&&a.classes.every(x=>str(x,100)&&x!=='ALL'&&x!=='*'),'班级数据无效');
  for(const u of users)for(const c of u.allowed_classes||[])valid(c==='*'||classes.has(c),'备份缺少当前账号已授权班级，请先核对授权');
  for(const u of users)for(const k of u.allowed_subjects||[])valid(k==='*'||Object.hasOwn(a.settings.subjectRules,k),'备份缺少当前账号已授权学科，请先核对授权');
  const validStudent=(id,st)=>str(id,150)&&/^st_[a-z0-9_-]+$/i.test(id)&&st?.student_uid===id&&str(st.student_no,100)&&str(st.real_name,100)&&classes.has(st.class_name);
  for(const [id,st] of Object.entries(students)){valid(validStudent(id,st)&&!noSet.has(st.student_no),'学生身份或学号重复、错误');noSet.add(st.student_no)}
  const exams=new Map();for(const ex of a.exams){valid(str(ex?.exam_id,150)&&!exams.has(ex.exam_id)&&str(ex.title,200)&&/^\d{4}-\d{2}-\d{2}$/.test(ex.exam_date)&&Array.isArray(ex.classes)&&ex.classes.length>0&&ex.classes.every(c=>classes.has(c))&&isObj(ex.subjects)&&Object.keys(ex.subjects).length>0&&Object.values(ex.subjects).every(v=>Number.isFinite(Number(v))&&Number(v)>0&&Number(v)<=1000),'考试数据或班级学科关联无效');exams.set(ex.exam_id,ex)}
  const refs=new Set();
  for(const [table,rows] of [['scores',a.scores],['questionScores',a.questionScores]])for(const x of rows){const ex=exams.get(x.exam_id),st=Object.hasOwn(students,x.student_uid)?students[x.student_uid]:null,full=Number(x.full_score),key=[table,x.exam_id,x.student_uid,x.subject,x.question_no||''].join('|');valid(ex&&st&&ex.classes.includes(st.class_name)&&Object.hasOwn(ex.subjects,x.subject)&&Number.isFinite(full)&&full>0&&full<=1000&&!refs.has(key),'成绩关联或重复记录无效');refs.add(key);if(table==='scores'){valid(Number(ex.subjects[x.subject])===full&&['PRESENT','ABSENT','EXEMPT','NO_SUBMIT'].includes(x.status),'成绩状态或满分无效');valid(x.status==='PRESENT'?typeof x.score==='number'&&Number.isFinite(x.score)&&x.score>=0&&x.score<=full:x.score===null,'成绩分值无效')}else valid(typeof x.score==='number'&&Number.isFinite(x.score)&&x.score>=0&&x.score<=full,'试题分值无效')}
  const files=new Map();
  for(const f of backup.files){valid(/^p_[a-z0-9_-]{8,100}$/i.test(f.id)&&!files.has(f.id)&&str(f.name)&&typeof f.type==='string'&&/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(f.type)&&typeof f.data==='string'&&f.data.length<=17*1024*1024&&/^[a-z0-9+/]+={0,2}$/i.test(f.data)&&(!f.class_name||classes.has(f.class_name)),'附件元数据无效');const content=Buffer.from(f.data,'base64');valid(content.length===f.size&&content.length>0&&content.length<=12*1024*1024,'附件数据大小不一致');valid(typeof f.sha256==='string'&&/^[0-9a-f]{64}$/.test(f.sha256)&&digest(content)===f.sha256,'附件完整性校验失败，备份可能已损坏');files.set(f.id,{...f,content,owner:userIds.has(f.owner)?f.owner:user.user_id})}
  const fileRefs=new Set();
  for(const p of a.v45ExamPapers){const f=files.get(p.id),ex=exams.get(p.examId);valid(f&&ex&&!fileRefs.has(p.id)&&f.size===p.size&&f.name===p.name&&Object.hasOwn(ex.subjects,p.subject)&&Array.isArray(p.classes)&&p.classes.length&&p.classes.every(c=>ex.classes.includes(c))&&(!f.subject||f.subject===p.subject)&&(!f.class_name||p.classes.every(c=>c===f.class_name)),'考试试卷附件与考试关联不一致');fileRefs.add(p.id)}
  for(const p of a.studentPapers){const st=Object.hasOwn(students,p.studentUid)?students[p.studentUid]:null,f=files.get(p.id);valid(st&&f&&!fileRefs.has(p.id)&&f.size===p.size&&f.name===p.name&&f.class_name===st.class_name&&f.subject===p.subject,'学生试卷和附件关联不一致');fileRefs.add(p.id)}
  valid(fileRefs.size===files.size,'备份包含未关联的附件');
  const idFields={studentPractices:'id',v4Corrections:'id',interventions:'intervention_id',stageGoals:'goal_id',communications:'comm_id',schedules:'schedule_id',todos:'todo_id',notifications:'notif_id',teachingPlans:'plan_id',lessonPreps:'prep_id',assignments:'assignment_id',assessments:'assessment_id',resources:'resource_id',leaveRequests:'leave_id',classActivities:'activity_id',dutySchedules:'duty_id',teacherCollabs:'collab_id',studentGrowthNotes:'note_id'};
  for(const [table,key] of Object.entries(idFields)){const seen=new Set();for(const rec of a[table]){valid(isObj(rec)&&str(rec[key],150)&&!seen.has(rec[key]),'业务记录主键错误：'+table);seen.add(rec[key]);const cls=rec.class_name||rec.className;valid(!cls||cls==='ALL'||classes.has(cls),'业务记录关联班级无效：'+table);for(const uid of [rec.student_uid,rec.studentUid,...(rec.student_uids||[])].filter(Boolean))valid(Object.hasOwn(students,uid)&&(!cls||cls==='ALL'||students[uid].class_name===cls),'业务记录关联学生无效：'+table)}}
  for(const rec of [...a.interventions,...a.stageGoals])valid(!rec.baseline_exam_id||exams.has(rec.baseline_exam_id),'教学记录关联考试无效');
  for(const rec of a.v4Corrections)valid(exams.has(rec.examId)&&Object.hasOwn(students,rec.studentUid)&&refs.has(['scores',rec.examId,rec.studentUid,rec.subject,''].join('|')),'成绩修正关联无效');
  for(const rec of a.communications)valid(exams.has(rec.exam_id),'沟通记录关联考试无效');
  for(const [key,att] of Object.entries(a.attendance)){const cls=key.split('|')[0];valid(classes.has(cls)&&isObj(att.marks),'考勤数据无效');for(const id of Object.keys(att.marks))valid(Object.hasOwn(students,id)&&students[id].class_name===cls,'考勤学生关联错误')}
  // Authenticate and model configuration are intentionally outside the business backup.
  // Discard user-supplied snapshots: restoring unvalidated historical data could bypass the checks above.
  const next=defaults();for(const k of [...arrays,...objects])if(k!=='users')next[k]=clone(['scoreHistory','aiActionReceipts'].includes(k)?(Array.isArray(a[k])?a[k]:[]):a[k]);
  next.users=users;next.organization=clone(a.organization);next.settings={...clone(DEFAULT_SETTINGS),subjectRules:clone(a.settings.subjectRules),analysisRules:{...DEFAULT_SETTINGS.analysisRules,...a.settings.analysisRules},alertThresholds:{...DEFAULT_SETTINGS.alertThresholds,...a.settings.alertThresholds},llmConfig:{enabled:false,provider:'openai_compatible',baseUrl:'',apiKey:'',model:'',desensitizeBeforeCall:true}};
  const oldAudits=state.analytics.auditLogs;next.auditLogs=[...oldAudits,...next.auditLogs.filter(x=>!oldAudits.some(y=>y.log_id===x.log_id))];
  next.scoreHistory=[...(state.analytics.scoreHistory||[]),...next.scoreHistory.filter(x=>!(state.analytics.scoreHistory||[]).some(y=>y.id===x.id))];next.aiActionReceipts=[...(state.analytics.aiActionReceipts||[])];next.dataVersions=[];state={pii:{students:clone(students)},analytics:next,snapshots:{}};
  db.exec('DELETE FROM business_files');const stmt=db.prepare('INSERT INTO business_files VALUES(?,?,?,?,?,?,?,?,?)');for(const f of files.values())stmt.run(f.id,f.name,f.type,f.size,f.owner,f.class_name||'',f.subject||'',f.created_at||new Date().toISOString(),f.content);
  appendAuditLog({user,action:'BACKUP_RESTORE',resource:'business',detail:'已恢复业务数据与附件；账号及模型配置未变更；历史回退快照未导入'});persist();
  return {ok:true,students:Object.keys(students).length,exams:exams.size,files:files.size,historySnapshotsRestored:false};
 }
 function upsertUser(u){if(!u?.user_id)throw new Error('用户ID缺失');const safe={user_id:String(u.user_id),org_id:'org_local',display_name:String(u.display_name||u.username||u.user_id),role_code:String(u.role_code||'teacher'),role_name:String(u.role_name||''),allowed_classes:Array.isArray(u.allowed_classes)?u.allowed_classes.map(String):[],allowed_subjects:Array.isArray(u.allowed_subjects)?u.allowed_subjects.map(String):[],allowed_grades:Array.isArray(u.allowed_grades)?u.allowed_grades.map(String):[]};let users=state.analytics.users,i=users.findIndex(x=>x.user_id===safe.user_id);if(i<0)users.push(safe);else users[i]=safe;persist();return clone(safe)}
 function getUsers(){return clone(state.analytics.users)}
 function getUser(id){return clone(state.analytics.users.find(u=>u.user_id===id)||null)}
 function initOrganization({name,classNames}){if(name)state.analytics.organization.name=String(name).trim().slice(0,150);if(classNames)for(const x of classNames){const c=String(x).trim();if(c&&c.length<100&&!state.analytics.classes.includes(c))state.analytics.classes.push(c)};persist();return clone(state.analytics.organization)}
 load();
 return {DEFAULT_SETTINGS,initStore:()=>{},persist,getPiiVault,getAnalyticsStore,getSubjectRule,appendAuditLog,createVersionSnapshot,restoreVersionSnapshot,upsertStudentPii,getStudentPii,listAllStudentsPii,resetToSeedData:()=>{throw new Error('未提供示例数据')},clearAllData,exportFullBackup,restoreFromBackupPayload,upsertUser,getUsers,getUser,initOrganization,getState:()=>clone(state),reload:load,begin,end};
}
module.exports={createStore};
