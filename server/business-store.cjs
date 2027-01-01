'use strict';
const {randomUUID,createHash,randomBytes,createHmac,timingSafeEqual}=require('node:crypto');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const clone=v=>JSON.parse(JSON.stringify(v));
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const finite=v=>typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.trim()!==''&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v.trim())&&Number.isFinite(Number(v));
const numberIn=(v,min,max)=>finite(v)&&Number(v)>=min&&Number(v)<=max;
const integerIn=(v,min,max)=>numberIn(v,min,max)&&Number.isInteger(Number(v));
function validateSettingsPatch(body,organization={}){
 const requireValid=(yes,message)=>{if(!yes)throw Error(message)};
 if(body.subjectRules!==undefined){
  requireValid(plain(body.subjectRules),'学科分值配置无效');
  for(const [sub,v] of Object.entries(body.subjectRules)){
   requireValid(sub.trim()===sub&&!!sub&&!['ALL','*','__proto__','constructor','prototype'].includes(sub)&&sub.length<=80&&!/[<>\u0000-\u001f\u007f]/.test(sub)&&plain(v),'学科名称或分值配置无效');
   requireValid(numberIn(v.fullScore,0.0001,1000)&&['passScore','excellentScore','lowScore'].every(k=>numberIn(v[k],0,Number(v.fullScore)))&&Number(v.lowScore)<=Number(v.passScore)&&Number(v.passScore)<=Number(v.excellentScore)&&(v.weight===undefined||numberIn(v.weight,0.0001,1000)),'学科分值、权重或阈值无效（低分线≤及格线≤优秀线≤满分）');
   requireValid(Object.keys(v).every(k=>['fullScore','passScore','excellentScore','lowScore','weight'].includes(k)),'学科配置包含不支持的字段');
   for(const k of Object.keys(v))v[k]=Number(v[k]);
  }
 }
 if(body.analysisRules!==undefined){
  const v=body.analysisRules, flags=['enableScaleConversion','excludeAbsentFromAvg','excludeExemptFromAvg','excludeNoSubmitFromAvg'];
  requireValid(plain(v)&&Object.keys(v).every(k=>flags.includes(k)||['targetScoreRate','retentionDays'].includes(k)),'分析规则配置无效');
  if(v.targetScoreRate!==undefined){requireValid(numberIn(v.targetScoreRate,0,100),'分析目标得分率必须为0–100');v.targetScoreRate=Number(v.targetScoreRate)}
  if(v.retentionDays!==undefined){requireValid(integerIn(v.retentionDays,1,36500),'分析数据保留期限必须为1–36500天的整数');v.retentionDays=Number(v.retentionDays)}
  for(const k of flags)if(v[k]!==undefined)requireValid(typeof v[k]==='boolean','分析规则开关必须为布尔值');
 }
 if(body.alertThresholds!==undefined){
  const v=body.alertThresholds,rates=['continuousDropRate','singleSubjectDropRate','imbalanceSpreadRate','nearPassMarginRate','nearExcellentMarginRate','quietImproverMinGainRate','instabilityStdRate','kpConcentrationLossRate'];
  requireValid(plain(v)&&Object.keys(v).every(k=>rates.includes(k)||['muteTypes','continuousDropExams'].includes(k)),'提醒规则无效');
  for(const [k,x] of Object.entries(v)){if(k==='muteTypes'){requireValid(Array.isArray(x)&&x.length<=100&&x.every(y=>typeof y==='string'&&!!y&&y.length<=100),'提醒类型无效');continue}requireValid(k==='continuousDropExams'?integerIn(x,1,100):numberIn(x,0,100),'提醒阈值无效');v[k]=Number(x)}
 }
 if(body.organization!==undefined){
  const v=body.organization;
  requireValid(plain(v)&&Object.keys(v).every(k=>['org_id','name','academic_year','semester','retention_days'].includes(k)),'学校配置无效');
  if(v.org_id!==undefined)requireValid(v.org_id===(organization.org_id||'org_local'),'禁止修改学校标识');
  if(v.name!==undefined){requireValid(typeof v.name==='string'&&v.name.trim().length>=1&&v.name.trim().length<=150,'学校名称必须为1–150字');v.name=v.name.trim()}
  for(const k of ['academic_year','semester'])if(v[k]!==undefined)requireValid(typeof v[k]==='string'&&v[k].length<=80,'学年或学期名称无效');
  if(v.retention_days!==undefined){requireValid(integerIn(v.retention_days,1,36500),'保留期限必须为1–36500天的整数');v.retention_days=Number(v.retention_days)}
 }
}
const cleanLabel=value=>typeof value==='string'&&!!value.trim()&&!/[\u0000-\u001f\u007f]/.test(value);
function validPracticeUrl(value){
 if(value===undefined||value===null||value==='')return true;
 if(!cleanLabel(value)||value.length>500||!/^https?:\/\//i.test(value))return false;
 try{return !!new URL(value).hostname}catch{return false}
}
function validateProof(p,required=false){
 if(p==null&&!required)return;
 const invalid=()=>{throw Object.assign(Error('请上传不超过350KB且格式正确的图片、PDF、文本、Word、Excel 或 CSV 证明文件'),{statusCode:400})};
 const limit=350*1024;
 if(!plain(p)||!cleanLabel(p.name)||p.name.length>255||typeof p.data!=='string'||p.data.length>Math.ceil(limit/3)*4+128)invalid();
 const m=/^data:(image\/(?:png|jpeg|webp|gif)|application\/(?:pdf|octet-stream|msword|vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet))|text\/(?:plain|csv));base64,([a-z0-9+/]+={0,2})$/i.exec(p.data);
 if(!m||m[2].length%4===1)invalid();
 const data=Buffer.from(m[2],'base64'),mime=m[1].toLowerCase();
 if(!data.length||data.length>limit||data.toString('base64').replace(/=+$/,'')!==m[2].replace(/=+$/,''))invalid();
 const ext=p.name.split('.').pop().toLowerCase();
 const office={doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
 if(Object.hasOwn(office,ext)){
  if(mime!==office[ext]&&mime!=='application/octet-stream')invalid();
  const header=data.subarray(0,8).toString('hex');
  if(ext==='doc'?!header.startsWith('d0cf11e0a1b11ae1')&&!header.startsWith('7b5c727466'):!header.startsWith('504b0304'))invalid();
 }else if(Object.values(office).includes(mime))invalid();
}
function createStore(db,DEFAULT_SETTINGS){
 db.exec("CREATE TABLE IF NOT EXISTS business_records(collection TEXT NOT NULL,record_key TEXT NOT NULL,ordinal INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(collection,record_key)); CREATE TABLE IF NOT EXISTS business_meta(name TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS business_files(id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL,size INTEGER NOT NULL,owner TEXT NOT NULL,class_name TEXT NOT NULL,subject TEXT NOT NULL,created_at TEXT NOT NULL,content BLOB NOT NULL,class_names TEXT NOT NULL DEFAULT '[]')");
 if(!db.prepare("PRAGMA table_info(business_files)").all().some(c=>c.name==='class_names'))db.exec("ALTER TABLE business_files ADD COLUMN class_names TEXT NOT NULL DEFAULT '[]'");
 // Authenticate backups produced by this installation; the key is never exported.
 const keyRow=db.prepare("SELECT value FROM business_meta WHERE name='backup-auth-key'").get();
 const backupKey=keyRow?Buffer.from(JSON.parse(keyRow.value),'hex'):randomBytes(32);
 if(!keyRow)db.prepare("INSERT INTO business_meta(name,value) VALUES('backup-auth-key',?)").run(JSON.stringify(backupKey.toString('hex')));
 const backupKeyId=digest(backupKey).slice(0,32);
 const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
 const backupMac=payload=>{const {authentication,...body}=payload;return createHmac('sha256',backupKey).update(JSON.stringify(canonical(body))).digest('hex')};
 const arrays=['classes','studentPapers','studentPractices','users','exams','scores','questionScores','v45ExamPapers','v4Corrections','scoreHistory','communications','interventions','stageGoals','templates','reports','dataImports','dataVersions','chatHistory','savedQueries','schedules','todos','notifications','teachingPlans','lessonPreps','assignments','assessments','resources','leaveRequests','classActivities','dutySchedules','teacherCollabs','studentGrowthNotes','auditLogs','reviewRecords','aiActionReceipts'];
 const objects=['alertActions','attendance'];
 function defaults(){return Object.assign({organization:{org_id:'org_local',name:'',academic_year:'',semester:'',retention_days:365},settings:clone(DEFAULT_SETTINGS)},Object.fromEntries(arrays.map(k=>[k,[]])),Object.fromEntries(objects.map(k=>[k,{}])))}
 const empty=()=>({pii:{students:{}},analytics:defaults(),snapshots:{}});
 let state=empty(), inRoute=false;

 // Only historical copies survive a conflict. Never use them as active question scores.
 function archiveConflict(h,full,rows){
  if(!rows.length||h.archivedQuestionScores)return false;
  const score=rows.reduce((n,x)=>n+Number(x.score),0),possible=rows.reduce((n,x)=>n+Number(x.full_score),0);
  const fits=(status,total)=>status==='PRESENT'&&possible-full<=1e-8&&score-total<=1e-8&&possible-score-(full-total)<=1e-8;
  if(fits(h.newStatus,h.newScore)||!fits(h.oldStatus,h.oldScore))return false;
  h.archivedQuestionScores=rows;
  return true;
 }
 function archiveChangedQuestions(a,h,full){
  const rows=a.questionScores.filter(q=>q.exam_id===h.examId&&q.student_uid===h.studentUid&&q.subject===h.subject);
  if(archiveConflict(h,full,rows)){
   const archived=new Set(rows);a.questionScores=a.questionScores.filter(q=>!archived.has(q));
  }
 }

 // A legacy installation may have retained the same questions across several edits.
 // Follow only an uninterrupted chain for this score, newest to oldest.
 function reconcileQuestions(history,score,rows){
  let value=score.score,status=score.status;
  const sum=rows.reduce((n,q)=>n+Number(q.score),0),full=rows.reduce((n,q)=>n+Number(q.full_score),0);
  if(status==='PRESENT'&&sum-value<=1e-8&&full-score.full_score<=1e-8&&full-sum-(score.full_score-value)<=1e-8)return false;
  for(const h of history){
   if(h.archivedQuestionScores||h.newScore!==value||h.newStatus!==status)return false;
   if(archiveConflict(h,score.full_score,rows))return true;
   value=h.oldScore;status=h.oldStatus;
  }
  return false;
 }
 function migrateQuestionHistory(a){
  if(!a.questionScores.length||!a.scoreHistory.length)return;
  const key=x=>JSON.stringify([x.exam_id,x.student_uid,x.subject]);
  const groups=new Map(),archived=new Set();
  for(const q of a.questionScores){const k=key(q);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(q)}
  const history=new Map();
  for(const h of a.scoreHistory){
   const k=JSON.stringify([h.examId,h.studentUid,h.subject]);
   if(['SCORE_DIRECT_UPDATE','SCORE_CORRECTION_APPROVED'].includes(h.kind)){
    if(!history.has(k))history.set(k,[]);
    history.get(k).push(h);
   }
  }
  for(const r of a.scores){
   const k=key(r),h=history.get(k);
   if(h&&groups.has(k)&&reconcileQuestions(h,r,groups.get(k)))archived.add(k);
  }
  if(archived.size)a.questionScores=a.questionScores.filter(q=>!archived.has(key(q)));
 }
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
  migrateQuestionHistory(state.analytics);
 }
 const stmtInsert=db.prepare('INSERT INTO business_records(collection,record_key,ordinal,payload) VALUES(?,?,?,?) ON CONFLICT(collection,record_key) DO UPDATE SET ordinal=excluded.ordinal,payload=excluded.payload WHERE ordinal<>excluded.ordinal OR payload<>excluded.payload');
 const stmtMeta=db.prepare('INSERT INTO business_meta(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value');
 // Compare collections against the transaction's rollback snapshot. Unchanged grade/student
 // collections never issue SQLite row writes for small requests such as adding a todo.
 function write(previous){
  const records=[['students',state.pii.students,previous?.pii.students],['snapshots',state.snapshots,previous?.snapshots],...arrays.map(k=>[k,state.analytics[k]||[],previous?.analytics[k]]),...objects.map(k=>[k,state.analytics[k]||{},previous?.analytics[k]])];
  const changes=records.filter(([,now,old])=>!previous||JSON.stringify(now)!==JSON.stringify(old));
  const oldOrg=previous?.analytics.organization,oldSettings=previous?.analytics.settings;
  const changeOrg=!previous||JSON.stringify(state.analytics.organization)!==JSON.stringify(oldOrg),changeSettings=!previous||JSON.stringify(state.analytics.settings)!==JSON.stringify(oldSettings);
  if(!changes.length&&!changeOrg&&!changeSettings)return;
  db.exec('SAVEPOINT business_write');
  try{
   const keys=db.prepare('SELECT record_key FROM business_records WHERE collection=?');
   const remove=db.prepare('DELETE FROM business_records WHERE collection=? AND record_key=?');
   for(const [name,map,old] of changes){
    const remaining=new Set(keys.all(name).map(r=>r.record_key)),oldOrd=old?new Map(Object.keys(old).map((k,i)=>[k,i])):null;
    Object.entries(map).forEach(([key,v],ordinal)=>{
     const exists=remaining.delete(key),payload=JSON.stringify(v);
     if(!exists||!oldOrd||oldOrd.get(key)!==ordinal||JSON.stringify(old[key])!==payload)stmtInsert.run(name,key,ordinal,payload);
    });
    for(const key of remaining)remove.run(name,key);
   }
   if(changeOrg)stmtMeta.run('organization',JSON.stringify(state.analytics.organization));
   if(changeSettings)stmtMeta.run('settings',JSON.stringify({...state.analytics.settings,llmConfig:{enabled:false,provider:'openai_compatible',baseUrl:'',model:'',apiKey:'',desensitizeBeforeCall:true}}));
   db.exec('RELEASE business_write');
  }catch(e){db.exec('ROLLBACK TO business_write; RELEASE business_write');throw e}
 }
 function begin(){inRoute=true;}
 function endRead(){inRoute=false;}
 function end(ok,previous){inRoute=false;if(ok)write(previous);else state=previous}
 function persist(){if(!inRoute)write()}
 function getPiiVault(){return state.pii}
 function getAnalyticsStore(){return state.analytics}
 function getSubjectRule(subject,fallbackFullScore=100){return state.analytics.settings.subjectRules[subject]||{fullScore:Number(fallbackFullScore)||100,passScore:Math.round((Number(fallbackFullScore)||100)*.6),excellentScore:Math.round((Number(fallbackFullScore)||100)*.85),lowScore:Math.round((Number(fallbackFullScore)||100)*.45),weight:1}}
 function appendAuditLog({user,action,resource,detail,result='ALLOW',className='',subject=''}){state.analytics.auditLogs.unshift({class_name:className,subject,log_id:'log_'+randomUUID(),user_id:user?.user_id||'system',user_name:user?.display_name||'系统',role_code:user?.role_code||'system',action,resource,detail:String(detail||'').slice(0,4000),result,created_at:new Date().toISOString()});}
 function createVersionSnapshot(label,user){let a=state.analytics,id='ver_'+randomUUID(),meta={version_id:id,label:String(label),created_by:user?.display_name||'系统',created_at:new Date().toISOString(),exam_count:a.exams.length,score_count:a.scores.length};a.dataVersions.unshift(meta);a.dataVersions=a.dataVersions.slice(0,25);persist();return meta}
 function restoreVersionSnapshot(id,user){const snap=state.snapshots[id];if(!snap)throw new Error('历史版本不存在');for(const p of snap.analytics.v45ExamPapers||[])if(!db.prepare('SELECT 1 FROM business_files WHERE id=?').get(p.id))throw new Error('该历史版本包含已删除附件，无法完整恢复');createVersionSnapshot('恢复前备份',user);state.pii=clone(snap.pii);Object.assign(state.analytics,clone(snap.analytics));migrateQuestionHistory(state.analytics);appendAuditLog({user,action:'VERSION_RESTORE',resource:id});persist();return {version_id:id,label:snap.label,exams:state.analytics.exams.length,scores:state.analytics.scores.length}}
 function upsertStudentPii({realName,studentNo,className,gradeName=''}){let name=String(realName||'').trim(),no=String(studentNo||'').trim(),cls=String(className||'').trim();if(!name||name.length>100||!no||no.length>100||/[\u0000-\u001f\u007f]/.test(String(realName??''))||/[\u0000-\u001f\u007f]/.test(String(studentNo??''))||!state.analytics.classes.includes(cls))throw new Error('请填写学生姓名、唯一学号及已登记班级');try{const g=db.prepare('SELECT grade_name FROM auth_grade_classes WHERE class_name=?').get(cls);if(g)gradeName=g.grade_name}catch{}const v=state.pii.students;let old=Object.values(v).find(s=>s.student_no===no);if(old){if(old.real_name!==name||old.class_name!==cls)throw new Error('该学号已存在且姓名或班级不一致，请由管理员核实');if(gradeName&&old.grade_name!==gradeName)old.grade_name=String(gradeName);return {record:old,changeType:'MATCHED'}}const uid='st_'+randomUUID();const rec={student_uid:uid,alias_code:'学生_'+uuidShort(uid),student_no:no,real_name:name,class_name:cls,grade_name:String(gradeName||''),status:'ACTIVE',previous_class:null,guardian_contact_masked:'',created_at:new Date().toISOString()};v[uid]=rec;return {record:rec,changeType:'CREATED'}}
 function uuidShort(uid){return uid.slice(-8)}
 function getStudentPii(uid){return state.pii.students[uid]||null}
 function listAllStudentsPii(){return Object.values(state.pii.students).sort((a,b)=>String(a.student_no).localeCompare(String(b.student_no),'zh-CN'))}
 function clearAllData(user){const old=state.analytics;state.pii={students:{}};state.snapshots={};state.analytics={...defaults(),organization:old.organization,users:old.users,classes:old.classes,settings:old.settings,dataVersions:[],auditLogs:old.auditLogs,scoreHistory:old.scoreHistory,aiActionReceipts:old.aiActionReceipts};appendAuditLog({user,action:'DATA_CLEAR',resource:'all'});persist()}
 function exportFullBackup(){
  const refs=[...state.analytics.v45ExamPapers,...state.analytics.studentPapers],bound=new Set(refs.map(p=>p.id));if(bound.size!==refs.length)throw Error('附件存在重复关联，请先由维护人员修复');const files=db.prepare('SELECT * FROM business_files').all().filter(f=>bound.has(f.id)).map(({content,...f})=>{const bytes=Buffer.from(content);if(bytes.length!==f.size)throw Error('附件大小不一致，无法导出完整备份');return {...f,sha256:digest(bytes),data:bytes.toString('base64')}});if(files.length!==bound.size)throw Error('存在缺失的关联附件，无法导出完整备份');
  const payload={exportedAt:new Date().toISOString(),version:'5.0.0',backupFormat:'classlens-business-1',pii:clone(state.pii),analytics:clone({...state.analytics,users:[],settings:{...state.analytics.settings,llmConfig:{enabled:false}}}),snapshots:{},files};
  payload.authentication={version:1,sourceId:backupKeyId,mac:backupMac(payload)};return payload;
 }
 function restoreFromBackupPayload(backup,user){
  const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v), valid=(condition,msg)=>{if(!condition)throw Error(msg)};
  const str=(v,max=255)=>typeof v==='string'&&v.length>0&&v.length<=max;
  const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
  const optionalDate=v=>v===undefined||v===null||v===''||date(v);
  const timestamp=v=>typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v));
  const num=v=>typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.trim()!==''&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v.trim())&&Number.isFinite(Number(v));
  let signedLocal=false;
  if(backup?.authentication!==undefined){const ac=backup.authentication;valid(isObj(ac)&&ac.version===1&&/^[0-9a-f]{32}$/.test(ac.sourceId)&&/^[0-9a-f]{64}$/.test(ac.mac),'备份来源校验信息无效');
   if(ac.sourceId===backupKeyId){signedLocal=timingSafeEqual(Buffer.from(ac.mac,'hex'),Buffer.from(backupMac(backup),'hex'));valid(signedLocal,'本机备份的完整性校验失败：文件内容已改变，请使用原始备份')}}

  valid(backup?.version==='5.0.0'&&backup.backupFormat==='classlens-business-1'&&isObj(backup.pii?.students)&&isObj(backup.analytics)&&Array.isArray(backup.files)&&isObj(backup.snapshots),'请选择本版本导出的完整业务数据备份');
  const a=backup.analytics,students=backup.pii.students,users=clone(state.analytics.users),userIds=new Set(users.map(u=>u.user_id));
  for(const k of arrays)if(k!=='users'&&k!=='scoreHistory'&&k!=='aiActionReceipts')valid(Array.isArray(a[k]),'备份缺少业务集合：'+k);
  for(const k of objects)valid(isObj(a[k]),'备份缺少业务集合：'+k);
  valid(isObj(a.settings)&&isObj(a.settings.subjectRules)&&isObj(a.organization),'备份设置无效');
  const settingsPatch=clone({subjectRules:a.settings.subjectRules,analysisRules:a.settings.analysisRules,alertThresholds:a.settings.alertThresholds,organization:a.organization});
  validateSettingsPatch(settingsPatch,state.analytics.organization);
  a.settings.subjectRules=settingsPatch.subjectRules;
  if(settingsPatch.analysisRules!==undefined)a.settings.analysisRules=settingsPatch.analysisRules;
  if(settingsPatch.alertThresholds!==undefined)a.settings.alertThresholds=settingsPatch.alertThresholds;
  a.organization=settingsPatch.organization;


  const classes=new Set(a.classes), noSet=new Set();
  valid(classes.size===a.classes.length&&a.classes.every(x=>str(x,100)&&cleanLabel(x)&&x!=='ALL'&&x!=='*'),'班级数据无效');
  const hasAccountAccess=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_access'").get();
  const accountState=new Map((hasAccountAccess?db.prepare('SELECT user_id,status,strict_scope FROM account_access').all():[]).map(x=>[x.user_id,x]));
  const hasGradeMap=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_grade_classes'").get();
  const gradeMap=hasGradeMap?db.prepare('SELECT class_name,grade_name FROM auth_grade_classes').all():[];
  // Historical inactive registrations cannot log in. Preserve their records but require
  // reconciliation of active/pending or unknown-state authorizations before rollback.
  const changedScopes=new Set();
  const currentUsers=users.filter(u=>!['rejected','disabled'].includes(accountState.get(u.user_id)?.status));
  for(const u of currentUsers){
   const access=accountState.get(u.user_id);
   if(u.role_code==='grade_lead'&&access?.strict_scope){
    // Strict grade leads receive a derived concrete class list, not an explicit
    // independent grant. Historical rollback may remove newly added classes but
    // must keep the existing grade populated; never import mappings from backup.
    const grades=u.allowed_grades||[];
    // Restore may narrow previously confirmed access but cannot approve additional classes.
    const oldClasses=new Set(u.allowed_classes||[]);
    const restored=gradeMap.filter(x=>oldClasses.has(x.class_name)&&grades.includes(x.grade_name)&&classes.has(x.class_name)).map(x=>x.class_name);
    valid(grades.length===1&&restored.length>0,'备份缺少当前有效年级组长已授权年级，请先核对授权：'+u.display_name);
    if(oldClasses.size!==restored.length||restored.some(c=>!oldClasses.has(c)))changedScopes.add(u.user_id);
    u.allowed_classes=restored;
   }else for(const c of u.allowed_classes||[])valid(c==='*'||classes.has(c),'备份缺少当前有效账号已授权班级，请先核对授权：'+u.display_name+' / '+c);
  }
  for(const u of currentUsers)for(const k of u.allowed_subjects||[])valid(k==='*'||Object.hasOwn(a.settings.subjectRules,k),'备份缺少当前有效账号已授权学科，请先核对授权：'+u.display_name+' / '+k);
  const validStudent=(id,st)=>str(id,150)&&/^st_[a-z0-9_-]+$/i.test(id)&&st?.student_uid===id&&str(st.student_no,100)&&cleanLabel(st.student_no)&&str(st.real_name,100)&&cleanLabel(st.real_name)&&classes.has(st.class_name);
  for(const [id,st] of Object.entries(students)){valid(validStudent(id,st)&&!noSet.has(st.student_no),'学生身份或学号重复、错误');noSet.add(st.student_no)}
  const exams=new Map();for(const ex of a.exams){valid(str(ex?.exam_id,150)&&!exams.has(ex.exam_id)&&str(ex.title,200)&&date(ex.exam_date)&&Array.isArray(ex.classes)&&ex.classes.length>0&&ex.classes.every(c=>classes.has(c))&&isObj(ex.subjects)&&Object.keys(ex.subjects).length>0&&Object.values(ex.subjects).every(v=>Number.isFinite(Number(v))&&Number(v)>0&&Number(v)<=1000),'考试数据或班级学科关联无效');exams.set(ex.exam_id,ex)}
  for (const ex of exams.values()) if (ex.class_subjects !== undefined) {
    const plan=ex.class_subjects;
    valid(isObj(plan)&&Object.keys(plan).length===new Set(ex.classes).size&&ex.classes.every(cls=>
      Object.hasOwn(plan,cls)&&Array.isArray(plan[cls])&&plan[cls].length>0&&
      plan[cls].every(sub=>typeof sub==='string'&&Object.hasOwn(ex.subjects,sub))), '考试班级与开考学科不一致');
  }
  const refs=new Set(),official=new Map(),questions=new Map();
  const pair=x=>JSON.stringify([x.exam_id,x.student_uid,x.subject]);
  for(const [table,rows] of [['scores',a.scores],['questionScores',a.questionScores]])for(const x of rows){
   valid(isObj(x),'成绩结构无效');const ex=exams.get(x.exam_id),st=Object.hasOwn(students,x.student_uid)?students[x.student_uid]:null,full=Number(x.full_score),pk=pair(x),qno=String(x.question_no??'').trim(),key=JSON.stringify([table,pk,table==='scores'?'':qno]);
   valid(ex&&st&&ex.classes.includes(st.class_name)&&(!ex.class_subjects||ex.class_subjects[st.class_name].includes(x.subject))&&Object.hasOwn(ex.subjects,x.subject)&&num(x.full_score)&&full>0&&full<=1000&&!refs.has(key),'成绩关联或重复记录无效');refs.add(key);
   if(table==='scores'){valid(!qno&&Number(ex.subjects[x.subject])===full&&['PRESENT','ABSENT','EXEMPT','NO_SUBMIT'].includes(x.status),'成绩状态、题号或满分无效');valid(x.status==='PRESENT'?typeof x.score==='number'&&Number.isFinite(x.score)&&x.score>=0&&x.score<=full:x.score===null,'成绩分值无效');official.set(pk,x)}
   else {valid(qno&&qno.length<=80&&typeof x.score==='number'&&Number.isFinite(x.score)&&x.score>=0&&x.score<=full,'试题分值无效');const g=questions.get(pk)||{score:0,full:0,rows:[]};g.score+=x.score;g.full+=full;g.rows.push(x);questions.set(pk,g)}
  }
  // Records retained after a confirmed grade change may no longer agree with the formal score.
  // Such historical rows remain quarantined from analytics; preserve trusted local originals only.
  const localQ=new Map();for(const q of state.analytics.questionScores){const k=pair(q),g=localQ.get(k)||[];g.push(q);localQ.set(k,g)}
  for(const [pk,g] of questions){const r=official.get(pk);valid(r,'小题关联的正式成绩不存在');const full=Number(r.full_score);
   const coherent=r.status==='PRESENT'&&g.full-full<=1e-8&&g.score-r.score<=1e-8&&(g.full-g.score)-(full-r.score)<=1e-8;
   if(!coherent){const existing=localQ.get(pk)||[],sameRows=existing.length===g.rows.length&&g.rows.every(x=>existing.some(y=>same(x,y)));
    const localHistory=(state.analytics.scoreHistory||[]).some(h=>!h.restored_unverified&&h.examId===r.exam_id&&h.studentUid===r.student_uid&&h.subject===r.subject&&h.newScore===r.score&&h.newStatus===r.status&&['SCORE_DIRECT_UPDATE','SCORE_CORRECTION_APPROVED'].includes(h.kind));
    // Reconcile original signed exports before comparing imported history to migrated local records.
    // Foreign history remains unverified and cannot put these rows into analytics.
    if(backup.authentication&&Array.isArray(a.scoreHistory)){
     const h=a.scoreHistory.filter(x=>x&&x.examId===r.exam_id&&x.studentUid===r.student_uid&&x.className===students[r.student_uid].class_name&&x.subject===r.subject&&['SCORE_DIRECT_UPDATE','SCORE_CORRECTION_APPROVED'].includes(x.kind));
     if(reconcileQuestions(h,r,g.rows)){g.archived=true;continue}
    }
    valid(signedLocal||sameRows&&localHistory,'累计小题得分与正式成绩不一致，且没有可核实的本机原始记录，需人工核实后恢复');
   }
  }
  const files=new Map();
  const fileClasses=f=>{let list=[];try{list=JSON.parse(f.class_names??'[]')}catch{valid(false,'附件班级范围无效')}
   valid(Array.isArray(list)&&list.length<=a.classes.length&&new Set(list).size===list.length&&list.every(c=>classes.has(c)), '附件班级范围无效');
   valid(!f.class_name||!list.length||list.length===1&&list[0]===f.class_name,'附件班级范围冲突');
   return list.length?list:f.class_name?[f.class_name]:[];
  };
  const sameSet=(xs,ys)=>Array.isArray(ys)&&xs.length===ys.length&&new Set(ys).size===ys.length&&xs.every(x=>ys.includes(x));
  for(const f of backup.files){valid(/^p_[a-z0-9_-]{8,100}$/i.test(f.id)&&!files.has(f.id)&&str(f.name)&&typeof f.type==='string'&&/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(f.type)&&typeof f.data==='string'&&f.data.length<=17*1024*1024&&/^[a-z0-9+/]+={0,2}$/i.test(f.data)&&(!f.class_name||classes.has(f.class_name)),'附件元数据无效');const content=Buffer.from(f.data,'base64');valid(content.length===f.size&&content.length>0&&content.length<=12*1024*1024,'附件数据大小不一致');valid(typeof f.sha256==='string'&&/^[0-9a-f]{64}$/.test(f.sha256)&&digest(content)===f.sha256,'附件完整性校验失败，备份可能已损坏');const boundClasses=fileClasses(f);files.set(f.id,{...f,class_names:JSON.stringify(boundClasses),content,owner:userIds.has(f.owner)?f.owner:user.user_id})}
  const fileRefs=new Set();
  for(const p of a.v45ExamPapers){const f=files.get(p.id),ex=exams.get(p.examId);valid(f&&ex&&!fileRefs.has(p.id)&&f.size===p.size&&f.name===p.name&&Object.hasOwn(ex.subjects,p.subject)&&Array.isArray(p.classes)&&p.classes.length&&p.classes.every(c=>ex.classes.includes(c))&&(!f.subject||f.subject===p.subject)&&(!fileClasses(f).length||sameSet(fileClasses(f),p.classes)),'考试试卷附件与考试关联不一致');fileRefs.add(p.id)}
  for(const p of a.studentPapers){const st=Object.hasOwn(students,p.studentUid)?students[p.studentUid]:null,f=files.get(p.id);valid(st&&f&&!fileRefs.has(p.id)&&f.size===p.size&&f.name===p.name&&sameSet(fileClasses(f),[st.class_name])&&f.subject===p.subject,'学生试卷和附件关联不一致');fileRefs.add(p.id)}
  valid(fileRefs.size===files.size,'备份包含未关联的附件');
  const idFields={studentPractices:'id',v4Corrections:'id',interventions:'intervention_id',stageGoals:'goal_id',communications:'comm_id',schedules:'schedule_id',todos:'todo_id',notifications:'notif_id',teachingPlans:'plan_id',lessonPreps:'prep_id',assignments:'assignment_id',assessments:'assessment_id',resources:'resource_id',leaveRequests:'leave_id',classActivities:'activity_id',dutySchedules:'duty_id',teacherCollabs:'collab_id',studentGrowthNotes:'note_id'};
  for(const [table,key] of Object.entries(idFields)){const seen=new Set();for(const rec of a[table]){valid(isObj(rec)&&str(rec[key],150)&&!seen.has(rec[key]),'业务记录主键错误：'+table);seen.add(rec[key]);const cls=rec.class_name||rec.className;valid(!cls||cls==='ALL'||classes.has(cls),'业务记录关联班级无效：'+table);for(const uid of [rec.student_uid,rec.studentUid,...(rec.student_uids||[])].filter(Boolean))valid(Object.hasOwn(students,uid)&&(!cls||cls==='ALL'||students[uid].class_name===cls),'业务记录关联学生无效：'+table)}}
  for(const r of a.studentPractices)valid(validPracticeUrl(r.sourceUrl),'练习来源网址无效');
  for(const r of [...a.leaveRequests,...a.v4Corrections])validateProof(r.proof);
  const datesFor={schedules:['date'],todos:['due_date'],classActivities:['date'],leaveRequests:['start_date','end_date'],teacherCollabs:['due_date'],studentGrowthNotes:['date','next_check_date'],interventions:['intervention_date'],stageGoals:['baseline_date','deadline_date'],communications:['follow_up_date']};
  for(const [table,keys] of Object.entries(datesFor))for(const rec of a[table])for(const k of keys)valid(optionalDate(rec[k]),'业务日期无效：'+table+' / '+k);
  for(const r of a.leaveRequests)valid(date(r.start_date)&&date(r.end_date)&&r.start_date<=r.end_date&&Date.parse(r.end_date)-Date.parse(r.start_date)<=365*86400000,'请假日期范围无效');
  for(const r of a.studentGrowthNotes)valid(!r.next_check_date||!r.date||r.next_check_date>=r.date,'成长观察复查时间无效');
  for(const r of Object.values(a.alertActions))valid(isObj(r)&&optionalDate(r.due_date)&&optionalDate(r.snooze_until),'学情提醒日期无效');
  for(const rec of [...a.interventions,...a.stageGoals])valid(!rec.baseline_exam_id||exams.has(rec.baseline_exam_id),'教学记录关联考试无效');
  for(const rec of a.v4Corrections)valid(exams.has(rec.examId)&&Object.hasOwn(students,rec.studentUid)&&official.has(JSON.stringify([rec.examId,rec.studentUid,rec.subject])),'成绩修正关联无效');
  for(const rec of a.communications)valid(exams.has(rec.exam_id),'沟通记录关联考试无效');
  for(const [key,att] of Object.entries(a.attendance)){const [cls,day,session,...rest]=key.split('|');valid(classes.has(cls)&&date(day)&&(!rest.length)&&isObj(att.marks),'考勤数据或日期无效');for(const id of Object.keys(att.marks))valid(Object.hasOwn(students,id)&&students[id].class_name===cls,'考勤学生关联错误')}
  // Authenticate and model configuration are intentionally outside the business backup.
  // Discard user-supplied snapshots: restoring unvalidated historical data could bypass the checks above.
  const next=defaults();for(const k of [...arrays,...objects])if(k!=='users')next[k]=clone(['scoreHistory','aiActionReceipts'].includes(k)?(Array.isArray(a[k])?a[k]:[]):a[k]);
  next.questionScores=next.questionScores.filter(q=>!questions.get(pair(q))?.archived);
  next.users=users;next.organization=clone(a.organization);next.settings={...clone(DEFAULT_SETTINGS),subjectRules:clone(a.settings.subjectRules),analysisRules:{...DEFAULT_SETTINGS.analysisRules,...a.settings.analysisRules},alertThresholds:{...DEFAULT_SETTINGS.alertThresholds,...a.settings.alertThresholds},llmConfig:{enabled:false,provider:'openai_compatible',baseUrl:'',apiKey:'',model:'',desensitizeBeforeCall:true}};
  const historical=(rows,old,id,check)=>{
   const seen=new Set(),known=new Map(old.map(x=>[x[id],x])),output=[...old];
   for(const x of rows){valid(isObj(x)&&str(x[id],150)&&!seen.has(x[id])&&check(x),'备份审计历史坏损或记录重复：'+id);seen.add(x[id]);
    const prior=known.get(x[id]);if(prior){const {restored_unverified:a,...p}=prior,{restored_unverified:b,...n}=x;valid(same(p,n),'备份试图覆盖本机已有审计记录，已拒绝');continue}
    output.push({...x,...(!signedLocal||x.restored_unverified?{restored_unverified:true}:{})});
   }return output
  };
  const auditOK=x=>str(x.user_id,150)&&str(x.user_name,200)&&str(x.role_code,80)&&str(x.action,150)&&typeof x.detail==='string'&&x.detail.length<=4000&&timestamp(x.created_at);
  const gradeMark=(value,status)=>['PRESENT','ABSENT','EXEMPT','NO_SUBMIT'].includes(status)&&(status==='PRESENT'?typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1000:value===null);
  const historyOK=x=>str(x.operator,150)&&str(x.className,100)&&str(x.subject,80)&&str(x.examId,150)&&str(x.studentUid,150)&&['SCORE_DIRECT_UPDATE','SCORE_CORRECTION_APPROVED','SCORE_CORRECTION_REJECTED'].includes(x.kind)&&timestamp(x.createdAt)&&gradeMark(x.oldScore,x.oldStatus)&&gradeMark(x.newScore,x.newStatus);
  next.auditLogs=historical(next.auditLogs,state.analytics.auditLogs,'log_id',auditOK);
  next.scoreHistory=historical(next.scoreHistory,state.analytics.scoreHistory||[],'id',historyOK);
  migrateQuestionHistory(next);
  // The surrounding business_request savepoint covers permissions and business data together.
  if(hasGradeMap){
   const remove=db.prepare('DELETE FROM auth_grade_classes WHERE class_name=?');
   for(const row of gradeMap)if(!classes.has(row.class_name))remove.run(row.class_name);
  }
  for(const id of changedScopes){
   db.prepare('UPDATE account_access SET updated_at=MAX(updated_at+1,?) WHERE user_id=?').run(Date.now(),id);
   db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(id);
  }
  next.aiActionReceipts=[...(state.analytics.aiActionReceipts||[])];next.dataVersions=[];state={pii:{students:clone(students)},analytics:next,snapshots:{}};
  db.exec('DELETE FROM business_files');const stmt=db.prepare('INSERT INTO business_files(id,name,type,size,owner,class_name,subject,created_at,content,class_names) VALUES(?,?,?,?,?,?,?,?,?,?)');for(const f of files.values())stmt.run(f.id,f.name,f.type,f.size,f.owner,f.class_name||'',f.subject||'',f.created_at||new Date().toISOString(),f.content,f.class_names);
  appendAuditLog({user,action:'BACKUP_RESTORE',resource:'business',detail:'已恢复业务数据与附件；账号凭据及模型配置未变更；有效年级组长的具体班级按现有年级归属重新计算；历史回退快照未导入'});persist();
  return {ok:true,students:Object.keys(students).length,exams:exams.size,files:files.size,historySnapshotsRestored:false,sourceVerified:signedLocal};
 }
 function upsertUser(u){if(!u?.user_id)throw new Error('用户ID缺失');const safe={user_id:String(u.user_id),org_id:'org_local',display_name:String(u.display_name||u.username||u.user_id),role_code:String(u.role_code||'teacher'),role_name:String(u.role_name||''),allowed_classes:Array.isArray(u.allowed_classes)?u.allowed_classes.map(String):[],allowed_subjects:Array.isArray(u.allowed_subjects)?u.allowed_subjects.map(String):[],allowed_grades:Array.isArray(u.allowed_grades)?u.allowed_grades.map(String):[]};let users=state.analytics.users,i=users.findIndex(x=>x.user_id===safe.user_id);if(i<0)users.push(safe);else users[i]=safe;persist();return clone(safe)}
 function getUsers(){return clone(state.analytics.users)}
 function getUser(id){return clone(state.analytics.users.find(u=>u.user_id===id)||null)}
 function initOrganization({name,classNames}){if(name)state.analytics.organization.name=String(name).trim().slice(0,150);if(classNames)for(const x of classNames){const c=String(x).trim();if(c&&c.length<100&&!state.analytics.classes.includes(c))state.analytics.classes.push(c)};persist();return clone(state.analytics.organization)}
 load();
 return {archiveChangedQuestions,DEFAULT_SETTINGS,initStore:()=>{},persist,getPiiVault,getAnalyticsStore,getSubjectRule,appendAuditLog,createVersionSnapshot,restoreVersionSnapshot,upsertStudentPii,getStudentPii,listAllStudentsPii,resetToSeedData:()=>{throw new Error('未提供示例数据')},clearAllData,exportFullBackup,restoreFromBackupPayload,upsertUser,getUsers,getUser,initOrganization,getState:()=>clone(state),getStateView:()=>state,reload:load,begin,end,endRead};
}
module.exports={createStore,validateSettingsPatch,validateProof,validPracticeUrl,cleanLabel};
