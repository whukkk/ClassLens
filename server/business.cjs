'use strict';
const {randomUUID,createHash}=require('node:crypto');
const createLegacy=require('./business-legacy.cjs');
const {validateSettingsPatch,validateProof,validPracticeUrl,cleanLabel}=require('./business-store.cjs');
function createBusiness(db){
 const l=createLegacy(db),s=l.store,r=l.rbac;
 let queue=Promise.resolve();
 const fail=(status,message)=>{throw Object.assign(new Error(message),{statusCode:status})};
 const ok=(body,headers)=>({status:200,body,headers});
 const response=(status,error)=>({status,body:{error}});
 const getFile=id=>db.prepare('SELECT id,name,type,size,owner,class_name,subject,created_at,class_names FROM business_files WHERE id=?').get(id);
 const admin=u=>u.role_code==='school_admin';
 const manager=u=>['school_admin','grade_lead','homeroom_teacher'].includes(u.role_code);
 const teacher=u=>['subject_teacher','teacher'].includes(u.role_code);
 const classGrade=cls=>{try{return db.prepare('SELECT grade_name FROM auth_grade_classes WHERE class_name=?').get(cls)?.grade_name||''}catch{return ''}};
 const actualClass=(u,cls)=>!!cls&&cls!=='ALL'&&r.canAccessClass(u,cls);
 const actualSubject=(u,sub)=>!!sub&&sub!=='ALL'&&r.canAccessSubject(u,sub);
 function scoreRecord(u,a,{examId,studentUid,subject}){
  if(!examId||!studentUid||!subject||subject==='ALL')fail(400,'请选择考试、学生与具体学科');
  const st=studentScope(u,studentUid);scope(u,st.class_name,subject,true);
  const exam=a.exams.find(e=>e.exam_id===examId);
  if(!exam||!(exam.classes||[exam.class_name]).includes(st.class_name)||!Object.hasOwn(exam.subjects||{},subject))fail(404,'当前班级学科无此考试成绩');
  const rec=a.scores.find(v=>v.exam_id===examId&&v.student_uid===studentUid&&v.subject===subject);
  if(!rec)fail(404,'正式成绩不存在，请先录入成绩');
  return {st,exam,rec};
 }
 function mark(body,rec){
  if(!['PRESENT','ABSENT','EXEMPT','NO_SUBMIT'].includes(body.status))fail(400,'请选择有效成绩状态');
  if(body.status==='PRESENT'&&(typeof body.score!=='number'||!Number.isFinite(body.score)||body.score<0||body.score>Number(rec.full_score)))fail(400,'成绩超出满分或无效');
  return {score:body.status==='PRESENT'?body.score:null,status:body.status};
 }
 const revision=rec=>({score:rec.score,status:rec.status,revision:rec.revision||null,fullScore:rec.full_score});
 function changed(rec,old){return rec.score!==old.score||rec.status!==old.status||(rec.revision||null)!==(old.revision||null)||(old.fullScore!==undefined&&rec.full_score!==old.fullScore)}
 function applyMark(rec,next){rec.score=next.score;rec.status=next.status;rec.revision=randomUUID();rec.updated_at=new Date().toISOString()}
 function reasonText(x,label='修改原因'){const v=String(x||'').trim();if(!v||v.length>2000)fail(400,'请填写'+label+'（1–2000字）');return v}
 function notify(a,uid,cls,sub,title,detail){a.notifications.unshift({notif_id:'ntf_'+randomUUID(),target_user_id:uid,class_name:cls,subject:sub,title,detail,view:'scores',read:false,created_at:new Date().toISOString()})}
 const canReview=(u,item)=>u.role_code==='homeroom_teacher'&&u.user_id!==item.requester&&actualClass(u,item.className)&&actualSubject(u,item.subject);
 function correctionView(a,u,item){
  const st=s.getStudentPii(item.studentUid),cls=item.className||st?.class_name||'',exam=a.exams.find(e=>e.exam_id===item.examId);
  if(!actualClass(u,cls)||!actualSubject(u,item.subject)||(!manager(u)&&item.requester!==u.user_id))return null;
  return {...item,className:cls,gradeName:item.gradeName||classGrade(cls),studentName:item.studentName||st?.real_name||'',studentNo:item.studentNo||st?.student_no||'',examTitle:item.examTitle||exam?.title||'',requesterName:item.requesterName||s.getUser(item.requester)?.display_name||'',reviewerName:item.reviewerName||s.getUser(item.reviewer)?.display_name||'',reviewOpinion:item.reviewOpinion||'',canReview:item.decision==='PENDING'&&canReview(u,{...item,className:cls})};
 }
 function addHistory(a,user,kind,st,exam,sub,old,next,reason,extra={}){
  const item={id:'hist_'+randomUUID(),kind,examId:exam.exam_id,examTitle:exam.title,studentUid:st.student_uid,studentName:st.real_name,studentNo:st.student_no,className:st.class_name,gradeName:classGrade(st.class_name),subject:sub,oldScore:old.score,oldStatus:old.status,newScore:next.score,newStatus:next.status,score:next.score,status:next.status,reason,operator:user.user_id,operatorName:user.display_name,createdAt:new Date().toISOString(),...extra};
  if(kind==='SCORE_DIRECT_UPDATE'||kind==='SCORE_CORRECTION_APPROVED')s.archiveChangedQuestions(a,item,Number(exam.subjects[sub]));
  a.scoreHistory.unshift(item);
  s.appendAuditLog({user,action:kind,resource:item.id,className:st.class_name,subject:sub,detail:JSON.stringify({examId:exam.exam_id,studentUid:st.student_uid,oldScore:old.score,newScore:next.score,oldStatus:old.status,newStatus:next.status,applicationId:extra.applicationId||null})});
  return item;
 }
 function logInScope(x,u){
  const cls=Array.isArray(x.classes)&&x.classes.length?x.classes:(x.class_name?[x.class_name]:[]);
  const subs=Array.isArray(x.subjects)&&x.subjects.length?x.subjects:(x.subject?[x.subject]:[]);
  return cls.length>0&&cls.every(c=>actualClass(u,c))&&subs.every(sub=>actualSubject(u,sub));
 }
 function logsFor(a,u){return a.auditLogs.flatMap(x=>{
  if(admin(u))return [x];
  if(logInScope(x,u)&&(x.user_id===u.user_id||manager(u)))return [x];
  if(x.user_id===u.user_id)return [{log_id:x.log_id,user_id:x.user_id,user_name:x.user_name,role_code:x.role_code,action:x.action,result:x.result,created_at:x.created_at,resource:'历史业务',detail:'历史业务范围无法确认或已撤销，详情已隐藏。',redacted:true}];
  return [];
 })}
 const bounded=(v,max,label,required=false)=>{if(v!==undefined&&typeof v!=='string')fail(400,label+'必须为文本');const t=String(v??'').trim();if(t.length>max||required&&!t)fail(400,label+'不能为空或超出'+max+'字');return t};
 const integer=(v,min,max,label)=>{const n=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;if(!Number.isInteger(n)||n<min||n>max)fail(400,label+'必须为'+min+'–'+max+'的整数');return n};
 const numeric=v=>typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.trim()!==''&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v.trim())&&Number.isFinite(Number(v));
 const bool=(v,label)=>{if(typeof v!=='boolean')fail(400,label+'必须为布尔值');return v};
 const dateField=(v,label,required=false)=>{if(v===undefined&&!required)return;if(!validDate(v))fail(400,label+'无效，请选择实际日期')};
 const enumField=(v,allowed,label)=>{if(v!==undefined&&!allowed.includes(v))fail(400,label+'无效')};
 const resourceKey=u=>u.user_id;
 function resourceScope(u,a,body,prev){
  let cls=String(body.class_name??body.className??prev?.class_name??(admin(u)?'ALL':u.allowed_classes.length===1?u.allowed_classes[0]:'')).trim();
  let sub=String(body.subject??prev?.subject??(u.allowed_subjects.includes('*')?'通用':u.allowed_subjects.length===1?u.allowed_subjects[0]:'')).trim();
  if(!cls||!sub)fail(400,'请明确知识库文档的班级和学科范围');
  if(cls==='ALL'&&!admin(u))fail(403,'知识库共享必须选择具体授权班级');
  if(cls!=='ALL'){scope(u,cls,null,true);if(!a.classes.includes(cls))fail(400,'请选择已登记班级')}
  if(sub==='通用'||sub==='班务'){if(!u.allowed_subjects.includes('*')&&!u.allowed_subjects.includes(sub))fail(403,'当前学科教师请选择授权学科')}
  else if(sub==='ALL'||!Object.hasOwn(a.settings.subjectRules,sub))fail(400,'请选择已登记学科');else scope(u,null,sub,true);
  if(prev?.class_name&&prev.class_name!=='ALL'&&prev.class_name!==cls&&!admin(u))fail(403,'原文档班级不可转移，请另建文档');
  if(prev?.subject&&prev.subject!==sub&&!admin(u))fail(403,'原文档学科不可转移，请另建文档');
  return {class_name:cls,subject:sub};
 }
 function canReadResource(u,row){
  if(admin(u))return true;
  if(!row.class_name||row.class_name==='ALL'||!actualClass(u,row.class_name))return false;
  return actualSubject(u,row.subject)&&(row.owner_user_id===u.user_id||row.shared===true);
 }
 function resourceView(u,row){return {...row,canEdit:admin(u)||row.owner_user_id===u.user_id,scopeBound:!!row.class_name&&row.class_name!=='ALL'}};
 function templateData(u,body,old={}){
  const kind=body.kind??old.kind??'report',name=bounded(body.name??old.name,120,'模板名称',true),c=body.config??old.config??{};
  if(!['comm','report'].includes(kind)||!c||typeof c!=='object'||Array.isArray(c))fail(400,'模板类型或参数无效');
  if(kind==='comm'){
   if(teacher(u))fail(403,'学科教师暂无家校沟通模板权限，可保存学科报告模板');
   enumField(c.length,['short','medium','long'],'沟通模板长度');
   if(c.hideExactScore!==undefined)bool(c.hideExactScore,'隐藏分数');
   return {name,kind,config:{note:bounded(c.note,2000,'补充要求'),length:c.length||'medium',hideExactScore:c.hideExactScore!==false}};
  }
  const reportType=c.reportType||'class_quality';if(!l.exporter.REPORT_TYPES.some(x=>x.id===reportType))fail(400,'报告类型不存在');
  if(teacher(u)&&['class_weekly_public','class_weekly_internal','parent_meeting'].includes(reportType))fail(403,'当前账号不可使用班级行政或家校报告模板');
  if(c.hideExactScore!==undefined)bool(c.hideExactScore,'隐藏分数');if(c.showSignature!==undefined)bool(c.showSignature,'签字栏');
  return {name,kind,config:{customTitle:bounded(c.customTitle,200,'报告标题'),reportType,hideExactScore:c.hideExactScore===true,showSignature:c.showSignature!==false}};
 }
 function writeValidation(method,path,body,a,user){
  if(method==='GET')return;
  const put=method==='PUT',post=method==='POST',has=k=>Object.hasOwn(body,k);
  const textFields=(keys,max)=>{for(const k of keys)if(has(k))body[k]=bounded(body[k],max,k)};
  const scopedTeaching=['/api/schedules','/api/teaching/plans','/api/teaching/assignments','/api/teaching/assessments'].includes(path)&&post;
  if(scopedTeaching){
   if(!body.class_name||body.class_name==='ALL'||!body.subject||body.subject==='ALL')fail(400,'请选择具体班级及学科');
   if(!Object.hasOwn(a.settings.subjectRules,body.subject)&&!(body.subject==='班务'&&manager(user)))fail(400,'请选择已登记学科');
  }
  if(path==='/api/todos'&&post||/^\/api\/todos\/[^/]+$/.test(path)&&put){
   if(post||has('title'))body.title=bounded(body.title,200,'待办标题',true);
   if(has('due_date'))dateField(body.due_date,'待办截止日期',true);
   if(post&&body.subject&&!Object.hasOwn(a.settings.subjectRules,body.subject)&&!(body.subject==='班务'&&manager(user)))fail(400,'待办学科无效');
   textFields(['category','blocked_reason','source_view'],1000);if(has('priority_reason'))body.priority_reason=bounded(body.priority_reason,2000,'待办补充说明');
   enumField(body.status,['TODO','IN_PROGRESS','DONE','DEFERRED','BLOCKED','CANCELLED'],'待办状态');if(body.priority==='NORMAL')body.priority='MEDIUM';enumField(body.priority,['HIGH','MEDIUM','LOW'],'优先级');
  }
  if(path==='/api/schedules'&&post||/^\/api\/schedules\/[^/]+$/.test(path)&&put){
   if(post||has('topic'))body.topic=bounded(body.topic,200,'课程名称',true);
   if(has('date'))dateField(body.date,'课程日期',true);
   if(has('time_slot') && typeof body.time_slot==='string')body.time_slot=body.time_slot.trim().replace(/\s*[-–—]\s*/g,'-');
   if(has('time_slot')&&!/^\d{2}:\d{2}\s*[-–—]\s*\d{2}:\d{2}$/.test(body.time_slot||''))fail(400,'时间段请使用 HH:mm-HH:mm');
   if(has('time_slot')){const nums=String(body.time_slot).split(/\s*[-–—]\s*/).map(t=>t.split(':').map(Number));if(nums.some(([h,m])=>h>23||m>59)||nums[0][0]*60+nums[0][1]>=nums[1][0]*60+nums[1][1])fail(400,'课程结束时间必须晚于开始时间')}
   enumField(body.prep_status,['PENDING','READY','DONE'],'备课状态');textFields(['feedback'],50000);
  }
  if(path==='/api/teaching/plans'&&post||/^\/api\/teaching\/plans\/[^/]+$/.test(path)&&put){
   if(post||has('unit_title'))body.unit_title=bounded(body.unit_title,200,'教学课题',true);
   textFields(['textbook_version','objectives','key_points','homework_plan','assessment_plan','reflection'],50000);
   if(put){const plan=a.teachingPlans.find(x=>x.plan_id===path.split('/')[4]);if(!plan)return;
    if(has('expectedRevision')&&(body.expectedRevision??null)!==(plan.revision??null))fail(409,'教学计划已更新，请刷新后重试');
    const planned=has('planned_hours')?integer(body.planned_hours,1,10000,'计划课时'):plan.planned_hours,completed=has('completed_hours')?integer(body.completed_hours,0,10000,'完成课时'):plan.completed_hours;
    if(completed>planned)fail(400,'完成课时不能超过计划；请先调整计划课时或显式核对完成记录');
    if(has('planned_hours'))body.planned_hours=planned;if(has('completed_hours'))body.completed_hours=completed;
   }
  }
  if(/^\/api\/teaching\/preps\/[^/]+$/.test(path)&&put){
   if(has('topic'))body.topic=bounded(body.topic,200,'教案课题',true);
   enumField(body.status,['DRAFT','REVIEWED','READY'],'教案状态');
   if(body.sections!==undefined){if(!body.sections||typeof body.sections!=='object'||Array.isArray(body.sections))fail(400,'教案正文必须为字段对象');const allowed=['objectives','key_difficulties','warmup','activities','board_design','questions','in_class_practice','layered_homework','reflection_template','followup_plan'];for(const key of Object.keys(body.sections)){if(!allowed.includes(key))fail(400,'不支持的教案正文项');body.sections[key]=bounded(body.sections[key],100000,'教案正文')}}
  }
  if(path==='/api/teaching/assignments'&&post||/^\/api\/teaching\/assignments\/[^/]+$/.test(path)&&put){
   if(post||has('title'))body.title=bounded(body.title,200,'作业标题',true);
   if(has('tier_type')&&!['分层组合任务','基础巩固','重点提升','综合应用','拓展练习','针对性补练'].includes(body.tier_type))fail(400,'请选择有效的作业分层类型');
   if(has('estimated_minutes'))body.estimated_minutes=integer(body.estimated_minutes,5,1440,'预计分钟数');
   textFields(['learning_goal','tasks_text','answer_guide','check_focus','completion_note'],100000);
  }
  if(path==='/api/teaching/assessments'&&post||/^\/api\/teaching\/assessments\/[^/]+$/.test(path)&&put){
   if(post||has('title'))body.title=bounded(body.title,200,'测评名称',true);
   if(has('total_score')&&(!Number.isFinite(Number(body.total_score))||Number(body.total_score)<=0||Number(body.total_score)>10000))fail(400,'试卷总分无效');
   if(has('total_score'))body.total_score=Number(body.total_score);
   if(has('duration_min'))body.duration_min=integer(body.duration_min,1,1440,'测评时长');
   if(has('teacher_approved'))bool(body.teacher_approved,'人工审核');
   if(has('items')){if(!Array.isArray(body.items)||body.items.length>500)fail(400,'题目数量无效');const seen=new Set();body.items=body.items.map((it,i)=>{if(!it||typeof it!=='object'||Array.isArray(it))fail(400,'题目结构无效');const no=bounded(String(it.no??i+1),80,'题号',true);if(seen.has(no))fail(400,'题号不可重复');seen.add(no);const points=Number(it.points);if(!Number.isFinite(points)||points<=0||points>10000)fail(400,'题目分值无效');if(it.options!=null&&(!Array.isArray(it.options)||it.options.length>26||it.options.some(x=>typeof x!=='string'||x.length>5000)))fail(400,'试题选项无效');return {...it,no,points,stem:bounded(it.stem,20000,'题干'),answer:bounded(it.answer,20000,'参考答案'),analysis:bounded(it.analysis,40000,'解析')};})}
  }
  if(path==='/api/activities'&&post||/^\/api\/activities\/[^/]+$/.test(path)&&put){if(post||has('title'))body.title=bounded(body.title,200,'活动名称',true);if(has('date'))dateField(body.date,'活动日期',true);enumField(body.status,['PLANNED','COMPLETED'],'活动状态');textFields(['summary','outline','kind','owner'],50000)}
  if(path==='/api/duties'&&post||/^\/api\/duties\/[^/]+$/.test(path)&&put){if(has('duty_day')){const d=bounded(body.duty_day,40,'值日时间',true),m=d.match(/^(\d{1,2})月(\d{1,2})日$/);if(!/^周[一二三四五六日天]$/.test(d)&&!validDate(d)&&!(m&&Number(m[1])>=1&&Number(m[1])<=12&&Number(m[2])>=1&&Number(m[2])<=new Date(2024,Number(m[1]),0).getDate()))fail(400,'值日日期请选择周一至周日或真实日期');}if(has('completed'))bool(body.completed,'完成情况');textFields(['group_name','rotation_rule'],500)}
  if(path==='/api/collabs'&&post||/^\/api\/collabs\/[^/]+$/.test(path)&&put){if(post||has('title'))body.title=bounded(body.title,200,'协作标题',true);if(has('due_date'))dateField(body.due_date,'协作截止日期',true);enumField(body.status,['OPEN','IN_PROGRESS','FEEDBACK','CLOSED'],'协作状态');textFields(['feedback','shared_scope','description','detail'],50000)}
  if(/^\/api\/students\/[^/]+\/growth-notes$/.test(path)&&post){body.content=bounded(body.content,50000,'成长观察',true);if(has('date'))dateField(body.date,'观察日期',true);if(body.next_check_date){dateField(body.next_check_date,'复查日期',true);const now=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);if(body.next_check_date<(body.date||now))fail(400,'复查日期不能早于观察日期')}textFields(['category'],100)}
  if(/^\/api\/exams\/[^/]+$/.test(path)&&put){const ex=a.exams.find(e=>e.exam_id===path.split('/')[3]);if(!ex)fail(404,'考试不存在');if(has('title')){body.title=bounded(body.title,100,'考试名称',true);if(l.hasExamConflict(a.exams,body.title,ex.exam_date,l.examClassSubjects(ex),ex.exam_id))fail(409,'同班同日同学科已有该名称考试')};if(has('exam_type'))body.exam_type=bounded(body.exam_type,20,'考试类型',true);for(const k of ['include_in_trend','include_in_term_summary','allow_cross_exam_compare'])if(has(k))bool(body[k],k)}
  if(/^\/api\/comms\/[^/]+$/.test(path)&&put){if(has('follow_up_date')&&body.follow_up_date!=='')dateField(body.follow_up_date,'跟进日期',true);if(has('content'))body.content=bounded(body.content,50000,'沟通正文',true);if(has('approved'))bool(body.approved,'审核状态')}
  if(path==='/api/alerts/action'&&put){if(body.due_date)dateField(body.due_date,'截止日期',true);if(body.snooze_until)dateField(body.snooze_until,'重新提醒日期',true);enumField(body.status,['ACTIVE','FOLLOWED','SNOOZED','DISMISSED'],'提醒状态');if(has('note'))body.note=bounded(body.note,2000,'提醒备注')}
  if(path==='/api/interventions'&&post||/^\/api\/interventions\/[^/]+$/.test(path)&&put){if(post||has('measures'))body.measures=bounded(body.measures,50000,'干预措施',true);if(has('intervention_date'))dateField(body.intervention_date,'干预日期',true);enumField(body.status,['ONGOING','EVALUATED','CLOSED','COMPLETED','CANCELLED'],'干预状态');textFields(['teacher_note','expected_goal','intervention_type'],50000)}
 }

 function auditPage(a,u,q={}){const all=logsFor(a,u),limit=Math.min(500,Math.max(1,Number(q.limit)||100)),offset=Math.max(0,Number(q.offset)||0);return {auditLogs:all.slice(offset,offset+limit),total:all.length,offset,limit}}
 function mutationScope(before,after,raw,body,data){
  let cs=[],ss=[];const url=new URL(raw,'http://localhost'),routePath=url.pathname;
  const add=x=>{if(!x||typeof x!=='object')return;cs.push(x.class_name,x.className,...(Array.isArray(x.classes)?x.classes:[]));ss.push(x.subject,x.subjectName,...(Array.isArray(x.subjects)?x.subjects.map(v=>typeof v==='object'?v.name:v):Object.keys(x.subjects||{})));if(x.subjectCells)ss.push(...Object.keys(x.subjectCells));if(x.studentUid||x.student_uid){const st=after.pii.students[x.studentUid||x.student_uid]||before.pii.students[x.studentUid||x.student_uid];if(st)cs.push(st.class_name)}};
  add(body);add(data);if(Array.isArray(body.rows))for(const row of body.rows)if(row.include!==false)add(row);
  cs.push(url.searchParams.get('className'));ss.push(url.searchParams.get('subject'));
  for(const v of Object.values(data||{}))if(v&&typeof v==='object'&&!Array.isArray(v))add(v);
  for(const [base,[table,key]] of Object.entries(collections)){
   if(routePath.startsWith(base+'/')){const id=routePath.slice(base.length+1).split('/')[0],row=after.analytics[table]?.find(x=>x[key]===id)||before.analytics[table]?.find(x=>x[key]===id);add(row)}
  }
  if(routePath.startsWith('/api/students/')){const id=routePath.split('/')[3],st=after.pii.students[id]||before.pii.students[id];if(st)cs.push(st.class_name)}
  return {classes:[...new Set(cs.filter(x=>typeof x==='string'&&x&&x!=='ALL'&&x!=='*'))],subjects:[...new Set(ss.filter(x=>typeof x==='string'&&x&&x!=='ALL'&&x!=='*'))]};
 }
 function effectiveRecipient(raw){
  if(!raw)return null;if(raw.role_code==='school_admin')return raw;
  const realClasses=s.getAnalyticsStore().classes,classes=(raw.allowed_classes||[]).filter(c=>realClasses.includes(c));
  let strict=false;try{strict=!!db.prepare('SELECT strict_scope FROM account_access WHERE user_id=?').get(raw.user_id)?.strict_scope}catch{}
  return {...raw,allowed_classes:strict?classes.filter(c=>!!classGrade(c)&&(raw.allowed_grades||[]).includes(classGrade(c))):classes,allowed_subjects:(raw.allowed_subjects||[]).filter(sub=>sub==='*'&&['grade_lead','homeroom_teacher'].includes(raw.role_code)||Object.hasOwn(s.getAnalyticsStore().settings.subjectRules,sub))};
 }

 function gradeFromClass(cls,provided){const known=classGrade(cls);if(known&&provided&&String(provided)!==known)fail(400,'班级与已登记年级不一致');return known||String(provided||'')}

 const validDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
 const subjectList=(u,v,cls)=>Object.keys(s.getAnalyticsStore().settings.subjectRules).filter(sub=>r.canAccessClass(v,cls)&&r.canAccessSubject(u,sub)&&r.canAccessSubject(v,sub));
 const activeAccount=id=>!!db.prepare('SELECT 1 FROM account_credentials WHERE user_id=? AND disabled=0').get(id);

 const scope=(u,c,sub,write=false)=>{
  if(c&&c!=='ALL'&&!r.canAccessClass(u,c))fail(403,'无权访问该班级');
  if(sub&&sub!=='ALL'&&!r.canAccessSubject(u,sub))fail(403,'无权访问该学科');
  if(write&&c&&c!=='ALL'&&!s.getAnalyticsStore().classes.includes(c))fail(400,'请先登记班级');
  if(write&&!admin(u)&&(c==='ALL'||sub==='ALL'&&(!manager(u)||!u.allowed_subjects.includes('*'))))fail(403,'请指定授权范围');
 };
 function fileReferences(id){const a=s.getAnalyticsStore();return {exam:a.v45ExamPapers.filter(p=>p.id===id),student:a.studentPapers.filter(p=>p.id===id)}}
 function referenced(id){const refs=fileReferences(id);return refs.exam.length+refs.student.length>0}
 function deleteUnreferenced(id){if(!referenced(id))db.prepare('DELETE FROM business_files WHERE id=?').run(id)}
 function staged(f){return f&&!referenced(f.id)&&Date.now()-Date.parse(f.created_at)>=0&&Date.now()-Date.parse(f.created_at)<=24*60*60*1000}
 function fileClasses(f){
  if(!f)return null;
  try{const list=JSON.parse(f.class_names??'[]');if(!Array.isArray(list)||new Set(list).size!==list.length||list.some(c=>typeof c!=='string'||!s.getAnalyticsStore().classes.includes(c))||f.class_name&&list.length&&(list.length!==1||list[0]!==f.class_name))return null;
   return list.length?list:f.class_name?[f.class_name]:[];
  }catch{return null}
 }
 const sameClasses=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&new Set(b).size===b.length&&a.every(c=>b.includes(c));
 function fileAccess(u,f){
  if(!f)return false;
  const refs=fileReferences(f.id),a=s.getAnalyticsStore();
  if(refs.exam.length+refs.student.length>1)return false;
  if(f.subject&&!r.canAccessSubject(u,f.subject))return false;
  const cls=fileClasses(f);if(!cls||cls.some(c=>!r.canAccessClass(u,c)))return false;
  if(refs.exam.length){const p=refs.exam[0],e=a.exams.find(x=>x.exam_id===p.examId);return !!e&&Array.isArray(p.classes)&&p.classes.length>0&&p.classes.every(c=>(e.classes||[e.class_name]).includes(c))&&p.classes.every(c=>r.canAccessClass(u,c))&&Object.hasOwn(e.subjects||{},p.subject)&&r.canAccessSubject(u,p.subject)&&(!f.subject||f.subject===p.subject)&&(!cls.length||sameClasses(cls,p.classes))}
  if(refs.student.length){const p=refs.student[0],st=s.getStudentPii(p.studentUid);return !!st&&sameClasses(cls,[st.class_name])&&p.subject===f.subject&&r.canAccessClass(u,st.class_name)&&r.canAccessSubject(u,p.subject)}
  return staged(f)&&(admin(u)||f.owner===u.user_id);
 }
 function validateRecord(u,rec,write){if(!rec)return;scope(u,rec.class_name||rec.className,rec.subject,write);for(const c of rec.classes||[])scope(u,c,rec.subject,write);if(rec.student_uid||rec.studentUid){const st=studentScope(u,rec.student_uid||rec.studentUid),cls=rec.class_name||rec.className;if(cls&&cls!=='ALL'&&st.class_name!==cls)fail(400,'学生不属于所选班级')}}
 function studentScope(u,id){const st=s.getStudentPii(id);if(!st)fail(404,'学生不存在');scope(u,st.class_name);return st}
 const collections={
  '/api/schedules':['schedules','schedule_id'],'/api/todos':['todos','todo_id'],'/api/notifications':['notifications','notif_id'],'/api/teaching/plans':['teachingPlans','plan_id'],'/api/teaching/preps':['lessonPreps','prep_id'],'/api/teaching/assignments':['assignments','assignment_id'],'/api/teaching/assessments':['assessments','assessment_id'],'/api/resources':['resources','resource_id'],'/api/leaves':['leaveRequests','leave_id'],'/api/activities':['classActivities','activity_id'],'/api/duties':['dutySchedules','duty_id'],'/api/collabs':['teacherCollabs','collab_id'],'/api/interventions':['interventions','intervention_id'],'/api/comms':['communications','comm_id']
 };
 // Compare only the fields an editor is saving, inside the same transaction as the write.
 const editableFields={
  schedules:['topic','date','time_slot','feedback'],
  classActivities:['title','date','kind','owner','outline','summary','status'],
  dutySchedules:['group_name','duty_day','rotation_rule','student_uids'],
  assignments:['title','tier_type','learning_goal','tasks_text','answer_guide','estimated_minutes','check_focus','completion_note'],
  lessonPreps:['topic','sections'],
  todos:['status','due_date','title','priority','blocked_reason'],
  teacherCollabs:['status','feedback'],
  communications:['content','approved','workflow_status','follow_up_date']
 };
 function matchesOriginal(current,expected){
  if(typeof current==='string'&&typeof expected?.textDigest==='string'){
   return createHash('sha256').update(current,'utf8').digest('hex')===expected.textDigest;
  }
  return current===expected;
 }
 function checkSnapshot(table,rec,body){
  if((table==='assessments'||table==='lessonPreps')&&Object.hasOwn(body,'expectedRevision')&&
     (body.expectedRevision??'')!==(rec.revision??''))fail(409,'内容已更新，请重新核对后再操作');
  const keys=editableFields[table];
  if(!keys||!Object.hasOwn(body,'expectedFields'))return;
  const expected=body.expectedFields;
  if(!expected||typeof expected!=='object'||Array.isArray(expected))fail(400,'原记录信息不完整，请刷新');
  if(table==='communications'){
   const conflict=(msg='沟通稿已在其他窗口更新。请先复制要保留的内容，再刷新页面核对。')=>fail(409,msg);
   if(Object.hasOwn(expected,'content')&&!matchesOriginal(rec.content??'',expected.content))conflict();
   if((Object.hasOwn(body,'content')||Object.hasOwn(body,'approved')||Object.hasOwn(body,'workflow_status'))&&!Object.hasOwn(expected,'content'))conflict();
   if(Object.hasOwn(expected,'follow_up_date')&&!matchesOriginal(rec.follow_up_date??'',expected.follow_up_date))conflict('跟进日期已在其他窗口更新，请刷新页面核对。');
   if(Object.hasOwn(body,'follow_up_date')&&!Object.hasOwn(expected,'follow_up_date'))conflict('跟进日期已在其他窗口更新，请刷新页面核对。');
   if(Object.hasOwn(expected,'workflow_status')&&!matchesOriginal(rec.workflow_status??'',expected.workflow_status))conflict();
   if(Object.hasOwn(expected,'approved')&&Boolean(rec.approved)!==Boolean(expected.approved))conflict();
   return;
  }
  if(table==='todos'){
   const conflict=()=>fail(409,'待办状态或截止日期已在其他窗口更新，请刷新后核对。');
   if(Object.hasOwn(expected,'status')&&!matchesOriginal(rec.status??'',expected.status))conflict();
   if(Object.hasOwn(expected,'due_date')&&!matchesOriginal(rec.due_date??'',expected.due_date))conflict();
   if(Object.hasOwn(body,'status')&&!Object.hasOwn(expected,'status'))conflict();
   if(Object.hasOwn(body,'due_date')&&!Object.hasOwn(expected,'due_date'))conflict();
   return;
  }
  if(table==='teacherCollabs'){
   const conflict=()=>fail(409,'协作事项已有新反馈或状态已更新。请先复制要保留的内容，再取消并刷新页面核对。');
   if(Object.hasOwn(expected,'status')&&!matchesOriginal(rec.status??'',expected.status))conflict();
   if(Object.hasOwn(expected,'feedback')&&!matchesOriginal(rec.feedback??'',expected.feedback))conflict();
   if((Object.hasOwn(body,'status')||Object.hasOwn(body,'feedback'))&&(!Object.hasOwn(expected,'status')||!Object.hasOwn(expected,'feedback')))conflict();
   return;
  }
  const conflict=()=>fail(409,'其他窗口已修改同一项。请先复制要保留的内容，再取消并刷新页面核对。');
  for(const key of keys){
   if(!Object.hasOwn(body,key))continue;
   if(!Object.hasOwn(expected,key))conflict();
   if(key==='sections'){
    for(const field of Object.keys(body.sections||{})){
     if(!Object.hasOwn(expected.sections||{},field)||!matchesOriginal(rec.sections?.[field]??'',expected.sections[field]))conflict();
    }
   }else if(key==='student_uids'){
    const members=value=>Array.isArray(value)?JSON.stringify([...value].sort()):null;
    if(members(rec[key])!==members(expected[key]))conflict();
   }else if(!matchesOriginal(rec[key]??'',expected[key]))conflict();
  }
 }
 function validateWrite(u,path,body,method){
  validateRecord(u,path==='/api/alerts/action'&&body.className==='ALL'?{...body,className:undefined}:body,true);
  const cls=body.className||body.class_name||body.targetClass||body.target_class;
  for(const x of ['className','class_name','targetClass','target_class'])if(body[x]&&!(path==='/api/alerts/action'&&body[x]==='ALL'))scope(u,body[x],null,true);
  for(const x of ['subject','subjectName'])if(body[x])scope(u,null,body[x],true);
  for(const id of [body.studentUid,body.student_uid,...(body.studentUids||body.student_uids||[])].filter(Boolean)){const st=studentScope(u,id);if(cls&&cls!=='ALL'&&st.class_name!==cls)fail(400,'学生不属于所选班级')}
  for(const [base,[table,key]] of Object.entries(collections)){
   if(!path.startsWith(base+'/'))continue;if(table==='resources')continue;
   const id=path.slice(base.length+1).split('/')[0];
   if(['draft','generate','batch'].includes(id)||table==='notifications'&&id==='ALL')continue;
   const rec=s.getAnalyticsStore()[table]?.find(x=>x[key]===id);
   if(!rec)fail(404,'记录不存在');
   validateRecord(u,rec,true);
   // Scoped supervisory access remains available, but peer accounts cannot mutate personal teaching records.
   if(['todos','schedules','teachingPlans','lessonPreps','assignments','assessments','communications','interventions'].includes(table)&&!admin(u)&&rec.created_by!==u.user_id){
    const owner=s.getUser(rec.created_by),ranks={grade_lead:3,homeroom_teacher:2,subject_teacher:1,teacher:1};
    if(!owner||!(ranks[u.role_code]>ranks[owner.role_code]))fail(403,'仅记录创建者或所属上级管理员可以修改');
   }
   if(method==='DELETE' && ['schedules','todos','dutySchedules','teachingPlans'].includes(table)
      && Object.hasOwn(body,'expectedDeleteRevision') && body.expectedDeleteRevision!==(rec.revision??''))
    fail(409,'这条记录已更新，未删除。请核对最新内容。');
   checkSnapshot(table,rec,body);
   const originalClass=rec.class_name||rec.className;
   if(originalClass&&cls&&originalClass!==cls)fail(400,'不能在修改记录时重新指定班级');
   for(const uid of [...(rec.student_uids||[]),...(body.studentUids||body.student_uids||[])]){const st=studentScope(u,uid);if(originalClass&&originalClass!=='ALL'&&st.class_name!==originalClass)fail(400,'学生不属于记录班级')}
   if(table==='resources'&&!admin(u)&&rec.owner_user_id!==u.user_id&&(!path.endsWith('/reuse')||!rec.shared))fail(403,'无权访问此资料');
  }
 }
 function download(name,ctype,data){return ok(Buffer.isBuffer(data)?data:Buffer.from(data,'utf8'),{'Content-Type':ctype,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name),'X-Content-Type-Options':'nosniff'})}
 async function inner(method,rawUrl,body,user){
  const url=new URL(rawUrl,'http://localhost'),path=url.pathname,q=Object.fromEntries(url.searchParams),a=s.getAnalyticsStore(),write=method!=='GET';
  // Legacy business create operations store snake_case fields. The public gateway also
  // accepts camelCase for class/student selection; normalize before any validation or
  // persistence so a selected class cannot silently fall back to a different one.
  const dutyEdit=method==='PUT'&&/^\/api\/duties\/[^/]+$/.test(path);
  if(dutyEdit||method==='POST'&&['/api/todos','/api/duties','/api/activities','/api/interventions','/api/collabs','/api/leaves','/api/schedules','/api/teaching/plans','/api/teaching/preps/draft','/api/teaching/assignments','/api/teaching/assessments'].includes(path)){
   for(const [canonical,alias,label] of [['class_name','className','班级'],['student_uid','studentUid','学生'],['student_uids','studentUids','学生列表']]){
    if(!Object.hasOwn(body,alias))continue;
    if(Object.hasOwn(body,canonical)&&JSON.stringify(body[canonical])!==JSON.stringify(body[alias]))fail(400,label+'字段不一致，请重新选择');
    body[canonical]=body[alias];
   }
  }
  if(dutyEdit || method==='POST' && path==='/api/duties'){
   const ids=body.student_uids;
   if(!dutyEdit || Object.hasOwn(body,'student_uids')){
    if(!Array.isArray(ids)||!ids.length||ids.some(id=>typeof id!=='string'||!id.trim())||new Set(ids).size!==ids.length)fail(400,'请选择不重复的值日学生');
   }
   if(!dutyEdit || Object.hasOwn(body,'group_name'))body.group_name=bounded(body.group_name,500,'值日小组',true);
  }
  scope(user,q.className||q.class_name,q.subject);if(path==='/api/attendance'&&method==='GET'){if(q.date)dateField(q.date,'考勤日期',true);if(q.session&&(q.session.includes('|')||q.session.length>80))fail(400,'考勤时段无效')}
  let ids=[];if(q.examIds){try{ids=JSON.parse(q.examIds)}catch{ids=q.examIds.split(',')}}if(!Array.isArray(ids))fail(400,'考试选择无效');for(const examId of [q.examId,...ids,body.examId,body.baseline_exam_id,...(Array.isArray(body.examIds)?body.examIds:[])].filter(Boolean)){
   const ex=a.exams.find(x=>x.exam_id===examId);if(!ex)fail(404,'考试不存在');if(!l.examVisible(ex,user))fail(403,'无权查看该考试');
  }
  if(q.studentUid)studentScope(user,q.studentUid);
  if(teacher(user)&&(/^\/api\/(attendance|leaves|activities|duties)(\/|$)/.test(path)))fail(403,'班级行政事务仅班级管理员及上级管理');
  if(teacher(user)&&path==='/api/students/roster'&&method==='GET')return ok({students:s.listAllStudentsPii().filter(st=>actualClass(user,st.class_name)&&(!q.className||q.className==='ALL'||q.className===st.class_name)).map(({guardian_contact_masked,...st})=>st)});

  if(teacher(user)&&(['/api/class-weekly-report'].includes(path)||path.startsWith('/api/reports/')&&['class_weekly_internal','class_weekly_public','parent_meeting'].includes(q.type)))fail(403,'班级综合事务报告仅班级管理员及上级查看');
  if(path.startsWith('/api/students/')&&!path.startsWith('/api/students/roster')){const id=path.split('/')[3];if(id)studentScope(user,id)}
  if(write){if(!admin(user)&&(!user.allowed_classes.length||!user.allowed_subjects.length))fail(403,'请先由管理员配置班级和学科权限');validateWrite(user,path,body,method);writeValidation(method,path,body,a,user)}
  if((/^\/api\/(data|versions)(\/|$)/.test(path)||(/^\/api\/(settings|exams)(\/|$)/.test(path)&&write))&&!admin(user))fail(403,'此操作需要校方管理员权限');
  if(path.startsWith('/api/rbac/users')&&write)fail(403,'请使用安全账号管理接口');
  if(path==='/api/rbac/users'&&method==='GET')return ok({currentUser:user,users:[user],roles:r.ROLE_DEFINITIONS,...auditPage(a,user,q)});
  if(path==='/api/v4/audit'&&method==='GET')return ok(auditPage(a,user,q));
  if(path==='/api/v4/score-history'&&method==='GET')return ok({items:a.scoreHistory.filter(x=>actualClass(user,x.className)&&actualSubject(user,x.subject)&&(manager(user)||x.operator===user.user_id||x.requester===user.user_id)&&(!q.examId||x.examId===q.examId)&&(!q.className||q.className==='ALL'||x.className===q.className)&&(!q.subject||q.subject==='ALL'||x.subject===q.subject))});
  if(path==='/api/v4/corrections'&&method==='GET'){
   if(q.decision&&!['PENDING','APPROVED','REJECTED','ALL'].includes(q.decision))fail(400,'审核状态无效');
   const items=a.v4Corrections.map(x=>correctionView(a,user,x)).filter(x=>x&&(!q.decision||q.decision==='ALL'||x.decision===q.decision)&&(!q.className||q.className==='ALL'||x.className===q.className)&&(!q.subject||q.subject==='ALL'||x.subject===q.subject));
   return ok({items});
  }
  if(path==='/api/v4/corrections'&&method==='POST'){
   if(!teacher(user))fail(403,'学科教师提交申请；年级组长、班级管理员请使用直接修改并留痕');
   validateProof(body.proof,true);
   const {st,exam,rec}=scoreRecord(user,a,body),next=mark(body,rec),old=revision(rec),reason=reasonText(body.reason);
   if(body.oldScore!==undefined&&body.oldScore!==old.score||body.oldStatus!==undefined&&body.oldStatus!==old.status||body.oldRevision!==undefined&&body.oldRevision!==old.revision)fail(409,'当前成绩已变化，请刷新后重新核对申请');
   if(next.score===old.score&&next.status===old.status)fail(400,'申请成绩与原成绩相同');
   if(a.v4Corrections.some(x=>x.decision==='PENDING'&&x.examId===body.examId&&x.studentUid===body.studentUid&&x.subject===body.subject))fail(409,'已有待审批的同一成绩申请，请等待处理');
   const approvers=s.getUsers().map(effectiveRecipient).filter(u=>u.role_code==='homeroom_teacher'&&u.user_id!==user.user_id&&activeAccount(u.user_id)&&actualClass(u,st.class_name)&&actualSubject(u,body.subject));
   if(!approvers.length)fail(409,'该班尚未开通有效的班级管理员，请先联系年级组长开通');
   const item={id:'fix_'+randomUUID(),examId:exam.exam_id,examTitle:exam.title,studentUid:st.student_uid,studentName:st.real_name,studentNo:st.student_no,className:st.class_name,gradeName:classGrade(st.class_name),subject:body.subject,score:next.score,status:next.status,reason,proof:{name:String(body.proof.name),data:String(body.proof.data)},oldScore:old.score,oldStatus:old.status,oldRevision:old.revision,oldFullScore:old.fullScore,requester:user.user_id,requesterName:user.display_name,createdAt:new Date().toISOString(),decision:'PENDING',reviewOpinion:''};
   a.v4Corrections.unshift(item);s.appendAuditLog({user,action:'SCORE_CORRECTION_REQUEST',resource:item.id,className:st.class_name,subject:body.subject,detail:'成绩修改申请，等待班级管理员审批'});
   for(const appr of approvers)notify(a,appr.user_id,st.class_name,body.subject,'收到成绩修改申请','有一条本班成绩修改申请待审核，请前往成绩管理。');
   return ok({ok:true,item:correctionView(a,user,item)});
  }
  if(/^\/api\/v4\/corrections\/[^/]+$/.test(path)&&method==='POST'){
   if(user.role_code!=='homeroom_teacher')fail(403,'仅所属班级管理员可以审批，年级组长及校方仅监督');
   const item=a.v4Corrections.find(x=>x.id===path.split('/')[4]);
   if(!item)fail(404,'申请不存在');
   const view=correctionView(a,user,item);if(!view||!canReview(user,view))fail(403,'无权审批该班级学科的申请');
   if(item.decision!=='PENDING')fail(409,'申请已处理');
   const decision=body.decision;if(!['APPROVED','REJECTED'].includes(decision))fail(400,'审核结果无效');
   const opinion=decision==='REJECTED'?reasonText(body.opinion||body.reviewOpinion,'驳回原因'):String(body.opinion||body.reviewOpinion||'').trim().slice(0,2000);
   const {st,exam,rec}=scoreRecord(user,a,item);
   if(st.class_name!==view.className)fail(409,'学生所属班级已变化，请重新核对审批范围');
   const old={score:item.oldScore,status:item.oldStatus,revision:item.oldRevision||null,fullScore:item.oldFullScore},next=mark(item,rec);
   if(decision==='APPROVED'&&changed(rec,old))fail(409,'原成绩已变化，请重新核对并驳回旧申请');
   if(decision==='APPROVED')applyMark(rec,next);
   Object.assign(item,{className:view.className,decision,reviewer:user.user_id,reviewerName:user.display_name,reviewedAt:new Date().toISOString(),reviewOpinion:opinion});
   addHistory(a,user,'SCORE_CORRECTION_'+decision,st,exam,item.subject,decision==='APPROVED'?old:revision(rec),decision==='APPROVED'?next:revision(rec),item.reason,{applicationId:item.id,requester:item.requester,requesterName:view.requesterName,reviewOpinion:opinion,requestedScore:item.score,requestedStatus:item.status,decision});
   notify(a,item.requester,st.class_name,item.subject,'成绩修改申请已'+(decision==='APPROVED'?'通过':'驳回'),'请在成绩管理查看审批结果及意见。');
   return ok({ok:true,item:correctionView(a,user,item)});
  }
  if(path==='/api/scores'&&method==='PUT'){
   if(!manager(user))fail(403,'学科教师不能直接修改正式成绩，请提交成绩修改申请');
   const {st,exam,rec}=scoreRecord(user,a,body),old=revision(rec),next=mark(body,rec),reason=reasonText(body.reason);
   if(next.score===old.score&&next.status===old.status)fail(400,'成绩未变化');
   if(body.oldScore!==undefined&&body.oldScore!==old.score||body.oldStatus!==undefined&&body.oldStatus!==old.status||body.oldRevision!==undefined&&body.oldRevision!==old.revision)fail(409,'当前成绩已变化，请刷新后重新修改');
   applyMark(rec,next);const history=addHistory(a,user,'SCORE_DIRECT_UPDATE',st,exam,body.subject,old,next,reason);
   return ok({ok:true,score:rec,history});
  }

  if(/^\/api\/versions\/[^/]+\/restore$/.test(path))fail(501,'历史回退无法保证关联数据完整，请使用完整业务数据备份恢复');
  if(path==='/api/data/seed'||path==='/api/settings/test-llm'||path.startsWith('/api/agent/')||path==='/api/teaching/preps/generate'||path==='/api/comms/generate'||path==='/api/comms/batch')fail(501,'请使用真实模型助手；此业务接口不再提供预设生成内容');
  if(path==='/api/resources'&&method==='GET'){
   const kw=String(q.q||'').trim().toLowerCase(),cls=q.className||'ALL';return ok({resources:a.resources.filter(row=>canReadResource(user,row)&&(!q.category||q.category==='ALL'||row.category===q.category)&&(cls==='ALL'||row.class_name===cls)&&(!kw||[row.title,row.content,...(Array.isArray(row.tags)?row.tags:[])].some(x=>String(x??'').toLowerCase().includes(kw)))).map(row=>resourceView(user,row))});
  }
  if(path==='/api/resources'&&method==='POST'){
   const scoped=resourceScope(user,a,body),title=bounded(body.title,200,'知识库标题',true),content=bounded(body.content,200000,'知识库正文',true),category=bounded(body.category??'教案',80,'知识库分类',true);
   const tags=(Array.isArray(body.tags)?body.tags:typeof body.tags==='string'?body.tags.split(/[,，\s]+/):[]).map(x=>bounded(x,60,'标签')).filter(Boolean).slice(0,30);
   if(body.shared!==undefined)bool(body.shared,'共享设置');
   const row={resource_id:'res_'+randomUUID(),...scoped,title,content,category,tags:[...new Set(tags)],shared:body.shared===true,starred:body.starred===true,owner_user_id:user.user_id,owner_name:user.display_name,version:1,created_at:new Date().toISOString(),updated_at:new Date().toISOString()};
   a.resources.unshift(row);s.appendAuditLog({user,action:'RESOURCE_CREATE',resource:row.resource_id,className:row.class_name,subject:row.subject});return ok({ok:true,resource:resourceView(user,row)});
  }
  const resourceRoute=path.match(/^\/api\/resources\/([^/]+)(?:\/(reuse))?$/);
  if(resourceRoute){
   const row=a.resources.find(x=>x.resource_id===resourceRoute[1]);
   if(!row||!canReadResource(user,row))fail(404,'知识库文档不存在或不在授权范围');
   const editable=admin(user)||row.owner_user_id===user.user_id;
   if(method==='GET'&&!resourceRoute[2])return ok({resource:resourceView(user,row)});
   if(method==='POST'&&resourceRoute[2]==='reuse'){
    const cls=String(body.className||row.class_name||'').trim();if(!cls||cls==='ALL')fail(400,'复用前请选择具体班级');
    scope(user,cls,null,true);if(row.class_name&&row.class_name!=='ALL'&&row.class_name!==cls)fail(403,'文档仅允许在已绑定班级复用');
    if(body.studentUid&&studentScope(user,body.studentUid).class_name!==cls)fail(400,'绑定学生不属于当前文档班级');
    const examTitle=bounded(body.examTitle??'',200,'考试名称');
    const res=await l.router.routeApi(rawUrl,{method,body:{...body,className:cls,examTitle},authenticatedUser:user});
    if(res.status<400)s.appendAuditLog({user,action:'RESOURCE_REUSE',resource:row.resource_id,className:cls,subject:row.subject});
    return {status:res.status,body:await res.json()};
   }
   if(!editable)fail(403,'仅文档创建者或校方管理员可修改');
   if(method==='DELETE'&&!resourceRoute[2] && Object.hasOwn(body,'expectedDeleteRevision')
      && body.expectedDeleteRevision!==String(row.version||1))fail(409,'文档已更新，未删除。请核对最新内容。');
   if(method==='DELETE'&&!resourceRoute[2]){a.resources=a.resources.filter(x=>x.resource_id!==row.resource_id);s.appendAuditLog({user,action:'RESOURCE_DELETE',resource:row.resource_id,className:row.class_name,subject:row.subject});return ok({ok:true})}
   if(method==='PUT'&&!resourceRoute[2]){
    if(body.expectedVersion!==undefined&&Number(body.expectedVersion)!==Number(row.version||1))fail(409,'文档已更新，请刷新后修改');
    const scoped=resourceScope(user,a,body,row),title=bounded(body.title??row.title,200,'知识库标题',true),content=bounded(body.content??row.content,200000,'知识库正文',true),category=bounded(body.category??row.category??'教案',80,'知识库分类',true);
    const tags=(Array.isArray(body.tags)?body.tags:typeof body.tags==='string'?body.tags.split(/[,，\s]+/):row.tags||[]).map(x=>bounded(x,60,'标签')).filter(Boolean).slice(0,30);
    if(body.shared!==undefined)bool(body.shared,'共享设置');Object.assign(row,scoped,{title,content,category,tags:[...new Set(tags)],shared:body.shared??row.shared===true,starred:body.starred??row.starred===true,version:Number(row.version||1)+1,updated_at:new Date().toISOString()});
    s.appendAuditLog({user,action:'RESOURCE_UPDATE',resource:row.resource_id,className:row.class_name,subject:row.subject});return ok({ok:true,resource:resourceView(user,row)})
   }
   fail(405,'知识库操作不支持')
  }
  if(path==='/api/templates'&&method==='GET')return ok({templates:a.templates.filter(t=>admin(user)||t.owner_user_id===user.user_id).map(t=>({...t,canEdit:admin(user)||t.owner_user_id===user.user_id}))});
  if(path==='/api/templates'&&method==='POST'){
   const row={template_id:'tpl_'+randomUUID(),...templateData(user,body),owner_user_id:user.user_id,updated_at:new Date().toISOString(),version:1};a.templates.unshift(row);s.appendAuditLog({user,action:'TEMPLATE_CREATE',resource:row.template_id});return ok({ok:true,template:row});
  }
  const templateRoute=path.match(/^\/api\/templates\/([^/]+)$/);
  if(templateRoute&&['DELETE','PUT'].includes(method)){
   const row=a.templates.find(t=>t.template_id===templateRoute[1]);if(!row||!(admin(user)||row.owner_user_id===user.user_id))fail(404,'模板不存在或不在授权范围');
   if(method==='DELETE'){a.templates=a.templates.filter(t=>t.template_id!==row.template_id);s.appendAuditLog({user,action:'TEMPLATE_DELETE',resource:row.template_id});return ok({ok:true})}
   if(body.expectedVersion!==undefined&&Number(body.expectedVersion)!==Number(row.version||1))fail(409,'模板已更新，请刷新后重试');Object.assign(row,templateData(user,body,row),{version:Number(row.version||1)+1,updated_at:new Date().toISOString()});s.appendAuditLog({user,action:'TEMPLATE_UPDATE',resource:row.template_id});return ok({ok:true,template:row})
  }
  const goalRoute=path.match(/^\/api\/students\/([^/]+)\/goals(?:\/([^/]+))?$/);
  if(goalRoute&&method==='POST'&&!goalRoute[2]){
   const st=studentScope(user,goalRoute[1]),subject=String(body.subject||'ALL');
   if(subject==='ALL'&&!user.allowed_subjects.includes('*'))fail(403,'学科教师仅可设置已授权学科目标');
   if(subject!=='ALL'&&!actualSubject(user,subject))fail(403,'无权设置该学科目标');
   const baseline=body.baseline_exam_id||l.analytics.getSortedExams({user}).filter(e=>(e.classes||[e.class_name]).includes(st.class_name)).at(-1)?.exam_id;
   const exam=a.exams.find(e=>e.exam_id===baseline);
   if(!exam||!l.examVisible(exam,user)||!(exam.classes||[exam.class_name]).includes(st.class_name))fail(400,'请选择该生所在班级的实际考试作为基线');
   const summary=l.analytics.getStudentExamSummary(exam,st.student_uid,user),actual=subject==='ALL'?summary.compositeRate:summary.subjects[subject]?.score,max=subject==='ALL'?100:Number(exam.subjects?.[subject]);
   if(actual===null||actual===undefined||!Number.isFinite(actual)||!Number.isFinite(max)||max<=0)fail(400,'该生没有可作为基线的实际成绩');
   const target=Number(body.target_value);if(!Number.isFinite(target)||target<=0||target>max)fail(400,'目标必须大于0且不超过实际考试满分 '+max);
   if(body.deadline_date)dateField(body.deadline_date,'目标截止日期',true);
   const goal={goal_id:'goal_'+randomUUID(),student_uid:st.student_uid,class_name:st.class_name,subject,baseline_exam_id:baseline,baseline_value:actual,baseline_full:max,baseline_date:exam.exam_date,target_value:target,deadline_date:body.deadline_date||'',note:bounded(body.note,2000,'目标说明'),created_by:user.user_id,created_at:new Date().toISOString()};
   a.stageGoals.unshift(goal);s.appendAuditLog({user,action:'STUDENT_GOAL_CREATE',resource:goal.goal_id,className:st.class_name,subject});return ok({ok:true,goal})
  }
  if(path==='/api/teaching/preps/draft'&&method==='POST'){
   const cls=String(body.class_name||'').trim(),subject=String(body.subject||'').trim(),topic=String(body.topic||'').trim(),content=String(body.content||'').trim(),duration=Number(body.duration_min||45);
   if(!cls||cls==='ALL'||!subject||subject==='ALL'||!topic||topic.length>200||!content||content.length>100000||!Number.isInteger(duration)||duration<1||duration>480)fail(400,'请填写班级、学科、课题、有效课时和教案正文');
   scope(user,cls,subject,true);if(!Object.hasOwn(a.settings.subjectRules,subject))fail(400,'请先添加学科');
   const now=new Date().toISOString(),prep={prep_id:'prp_'+randomUUID(),class_name:cls,subject,topic,textbook_version:String(body.textbook_version||'').slice(0,200),duration_min:duration,source_basis:'由教师提供并确认保存的文本',sections:{objectives:content,key_difficulties:'',warmup:'',activities:'',board_design:'',questions:'',in_class_practice:'',layered_homework:'',reflection_template:'',followup_plan:''},generation_mode:'TEACHER_CONFIRMED_TEXT',llm_notice:'教师确认保存，尚待审核',status:'DRAFT',created_by:user.user_id,updated_at:now};
   a.lessonPreps.unshift(prep);s.appendAuditLog({user,action:'LESSON_PREP_DRAFT_SAVE',resource:prep.prep_id});return ok({ok:true,prep});
  }
  if(path==='/api/comms/draft'&&method==='POST'){
   const ex=a.exams.find(e=>e.exam_id===body.examId),cls=String(body.className||'').trim(),content=String(body.content||'').trim(),scenario=l.comms.SCENARIOS.find(x=>x.id===body.scenario),style=l.comms.STYLES.find(x=>x.id===body.style);
   if(!ex||!cls||cls==='ALL'||!content||content.length>50000||!scenario||!style)fail(400,'请选择考试、具体班级、沟通场景和风格，并填写正文');
   scope(user,cls,null,true);if(!(ex.classes||[ex.class_name]).includes(cls))fail(400,'该班级未参加所选考试');
   if(teacher(user)&&scenario.scope==='class')fail(403,'班级家校沟通稿仅班级管理员及上级可创建');
   const st=scenario.scope==='student'?studentScope(user,body.studentUid):null;if(st&&st.class_name!==cls)fail(400,'学生不属于所选班级');if(!st&&body.studentUid)fail(400,'班级沟通稿不能指定个人');
   const subject=user.allowed_subjects.includes('*')?'ALL':(body.subject||user.allowed_subjects[0]);if(!subject||(subject!=='ALL'&&!r.canAccessSubject(user,subject)))fail(403,'无权查看所选学科');
   const now=new Date().toISOString(),audit=l.auditor.auditCommunicationText(content,{targetStudentUid:st?.student_uid||null,isParentFacing:true,user,className:cls});
   const rec={comm_id:'cm_'+randomUUID(),exam_id:ex.exam_id,class_name:cls,student_uid:st?.student_uid||null,student_name:st?.real_name||cls+' 全班家长',subject,scenario:scenario.id,scenario_label:scenario.label,style:style.id,style_label:style.label,options:{},content,versions:[{version:1,style:style.label,generationMode:'TEACHER_CONFIRMED_TEXT',content,createdAt:now}],evidence:{examTitle:ex.title},audit,workflow_status:'待审核',approved:false,follow_up_date:'',generation_mode:'TEACHER_CONFIRMED_TEXT',llm_notice:'教师确认保存，尚待审核',desensitized:false,created_by:user.user_id,updated_by:user.display_name,updated_at:now};
   a.communications.unshift(rec);s.appendAuditLog({user,action:'COMM_DRAFT_SAVE',resource:rec.comm_id});return ok(rec);
  }
  if(path==='/api/collabs/recipients'&&method==='GET'){
   const cls=q.className;if(!cls||cls==='ALL'||!a.classes.includes(cls))fail(400,'请选择真实的具体班级');scope(user,cls);
   const users=s.getUsers().map(effectiveRecipient).filter(v=>v.user_id!==user.user_id&&activeAccount(v.user_id)).map(v=>({user_id:v.user_id,display_name:v.display_name,allowed_subjects:subjectList(user,v,cls)})).filter(v=>v.allowed_subjects.length);
   return ok({users,subjects:Object.keys(a.settings.subjectRules).filter(sub=>r.canAccessSubject(user,sub))});
  }
  if(path==='/api/classes'&&method==='GET')return ok({classes:a.classes.filter(c=>r.canAccessClass(user,c))});
  if(path==='/api/classes'&&method==='POST'){
   if(!admin(user))fail(403,'仅管理员可登记班级');const n=String(body.name||'').trim();if(!cleanLabel(body.name)||n.length>100||n.includes('|')||n==='ALL'||n==='*')fail(400,'请输入有效班级名称');if(a.classes.includes(n))fail(409,'班级已存在');a.classes.push(n);s.appendAuditLog({user,action:'CLASS_CREATE',resource:n});return ok({ok:true,classes:a.classes});
  }
  if(path==='/api/students/roster'&&method==='GET')return ok({students:s.listAllStudentsPii().filter(st=>r.canAccessClass(user,st.class_name)&&(q.className===undefined||q.className==='ALL'||q.className===st.class_name))});
  if(path==='/api/students/roster'&&method==='POST'){if(!manager(user))fail(403,'仅班级管理员及上级可登记学生名册');if(!body.className)fail(400,'请选择班级');scope(user,body.className,null,true);const x=s.upsertStudentPii({realName:body.name,studentNo:body.no,className:body.className,gradeName:gradeFromClass(body.className,body.gradeName)});s.appendAuditLog({user,action:'STUDENT_REGISTER',resource:x.record.student_uid,className:body.className});return ok({ok:true,student:x.record})}
  const subRoute=path.match(/^\/api\/students\/([^/]+)\/(papers|practices)(?:\/([^/]+))?$/);
  if(subRoute){const [_,uid,kind,rid]=subRoute,st=studentScope(user,uid),table=kind==='papers'?'studentPapers':'studentPractices';const items=a[table];
   if(method==='GET')return ok({[kind]:items.filter(x=>x.studentUid===uid&&r.canAccessSubject(user,x.subject)&&(kind!=='papers'||fileAccess(user,getFile(x.id))))});
   if(method==='POST'&&!rid){const subject=String(body.subject||'').trim();if(!subject||subject==='ALL')fail(400,'请选择学科');scope(user,st.class_name,subject,true);let item;
    if(kind==='papers'){const f=getFile(body.id);if(!f||!staged(f)||f.owner!==user.user_id||!fileAccess(user,f)||!sameClasses(fileClasses(f),[st.class_name])||f.subject!==subject||f.name!==body.name||f.size!==Number(body.size)||items.some(x=>x.id===f.id))fail(400,'请先上传与学生班级及学科一致的附件');item={id:f.id,name:f.name,type:f.type,size:f.size,subject}}
    else{const title=String(body.title||'').trim(),questionType=String(body.questionType||'').trim(),content=String(body.content||'').trim(),sourceUrl=String(body.sourceUrl||'');if(!title||!questionType||title.length>200||questionType.length>200||content.length>100000||!validPracticeUrl(sourceUrl))fail(400,'训练题型或内容无效');item={id:'practice_'+randomUUID(),title,questionType,content,sourceUrl,subject}}
    Object.assign(item,{studentUid:uid,owner:user.user_id,createdAt:new Date().toISOString()});items.push(item);s.appendAuditLog({user,action:'STUDENT_'+kind.toUpperCase()+'_CREATE',resource:item.id});return ok({ok:true,[kind==='papers'?'paper':'practice']:item});
   }
   if(method==='DELETE'&&rid){const i=items.findIndex(x=>x.id===rid&&x.studentUid===uid);if(i<0)fail(404,'记录不存在');const item=items[i];scope(user,st.class_name,item.subject,true);if(!admin(user)&&item.owner!==user.user_id)fail(403,'仅创建者或管理员可删除');items.splice(i,1);if(kind==='papers')deleteUnreferenced(rid);return ok({ok:true})}
   fail(405,'操作不支持');
  }
  if(path==='/api/files'&&method==='POST'){
   const id=String(body.id||'p_'+randomUUID()),name=String(body.name||'').trim().replace(/[\/\r\n]/g,'_'),type=String(body.type||'application/octet-stream'),legacyClass=String(body.className||''),sub=String(body.subject||'');
   if(!/^p_[a-z0-9_-]{8,100}$/i.test(id)||!name||name.length>255||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(type))fail(400,'附件信息无效');
   const explicit=Object.hasOwn(body,'classes'),classes=explicit?body.classes:(legacyClass?[legacyClass]:[]);
   if(!Array.isArray(classes)||new Set(classes).size!==classes.length||classes.some(c=>typeof c!=='string'||!c||c==='ALL'||c==='*'||!a.classes.includes(c))||explicit&&(!classes.length||legacyClass&&(classes.length!==1||classes[0]!==legacyClass)))fail(400,'附件班级范围无效或冲突');
   if(!admin(user)&&(!classes.length||!sub||sub==='ALL'))fail(403,'请指定授权的具体班级与学科');
   if(sub&&!Object.hasOwn(a.settings.subjectRules,sub))fail(400,'请选择已登记学科');
   for(const cls of classes)scope(user,cls,sub,true);scope(user,null,sub,true);
   const c=classes.length===1?classes[0]:'';
   if(getFile(id))fail(409,'附件已存在');
   // Quotas count all unattached uploads, including expired ones; use DELETE to clean them.
   const bound=new Set([...a.v45ExamPapers,...a.studentPapers].map(x=>x.id)),stagedRows=db.prepare('SELECT id,owner,created_at,size FROM business_files').all().filter(x=>!bound.has(x.id));
   const pending=stagedRows.filter(x=>x.owner===user.user_id);
   if(pending.length>=30||pending.reduce((n,x)=>n+x.size,0)>=120*1024*1024)fail(429,'暂存附件已达上限，请移除未使用附件后重试');
   let raw=String(body.data||'');if(raw.startsWith('data:'))raw=raw.slice(raw.indexOf(',')+1);
   if(!raw||raw.length>17*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw))fail(400,'附件编码或大小不正确');const content=Buffer.from(raw,'base64');if(!content.length||content.length>12*1024*1024)fail(400,'附件不能超过12MB');if(pending.reduce((n,x)=>n+x.size,0)+content.length>120*1024*1024)fail(429,'暂存附件总容量已达120MB，请移除未使用附件');
   db.prepare('INSERT INTO business_files(id,name,type,size,owner,class_name,subject,created_at,content,class_names) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,name,type,content.length,user.user_id,c,sub,new Date().toISOString(),content,JSON.stringify(classes));return ok({ok:true,file:{id,name,type,size:content.length}});
  }
  if(/^\/api\/files\/[^/]+$/.test(path)){
   const id=path.split('/')[3],f=getFile(id);if(!f)fail(404,'附件不存在');if(method!=='DELETE'&&!fileAccess(user,f))fail(403,'无权访问该附件');
   if(method==='GET'){const {content}=db.prepare('SELECT content FROM business_files WHERE id=?').get(id);return download(f.name,'application/octet-stream',Buffer.from(content))}
   if(method==='DELETE'){if(!admin(user)&&f.owner!==user.user_id)fail(403,'无权删除附件');if(a.v45ExamPapers.some(p=>p.id===id)||a.studentPapers.some(p=>p.id===id))fail(409,'请先移除考试中的附件');db.prepare('DELETE FROM business_files WHERE id=?').run(id);return ok({ok:true})}
  }
  if(method==='POST'&&['/api/todos','/api/duties','/api/activities','/api/interventions','/api/collabs','/api/teaching/assessments'].includes(path)){const cls=body.class_name||body.className;if(!cls||cls==='ALL')fail(400,'请选择具体班级');for(const uid of [body.student_uid,...(body.student_uids||[])].filter(Boolean)){if(studentScope(user,uid).class_name!==cls)fail(400,'学生不属于所选班级')}}
  if(path==='/api/attendance'&&method==='POST'){if(!body.className||body.className==='ALL')fail(400,'请选择具体点名班级');if(body.date&&!validDate(body.date)||body.session&&String(body.session).includes('|'))fail(400,'日期或考勤时段无效');if(!Array.isArray(body.marks)||!body.marks.length)fail(400,'请选择需要登记的学生');const seen=new Set();for(const m of body.marks){const st=studentScope(user,m.student_uid);if(st.class_name!==body.className||seen.has(m.student_uid)||!['UNRECORDED','PRESENT','LATE','EARLY_LEAVE','LEAVE','ABSENT','PENDING'].includes(m.status))fail(400,'学生班级、重复记录或点名状态无效');seen.add(m.student_uid);const existing=a.attendance?.[body.className+'|'+(body.date||new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10))+'|'+(body.session||'早自习/全日')]?.marks?.[m.student_uid];if(Object.hasOwn(m,'expectedStatus')&&m.expectedStatus!==(existing?.status||'UNRECORDED'))fail(409,'考勤已由其他窗口更新，请核对后重试');if(existing?.leave_id&&a.leaveRequests.some(l=>l.leave_id===existing.leave_id&&!l.returned)&&m.status!=='LEAVE')fail(409,'该学生有有效请假审批，需先确认返校，不可覆盖联动考勤')}}
  if(path==='/api/collabs'&&method==='POST'){const target=effectiveRecipient(s.getUser(body.to_user_id));if(!target||target.user_id===user.user_id||!activeAccount(target.user_id))fail(400,'请选择真实且可登录的其他协作教师账号');const cls=body.class_name||body.className,shared=subjectList(user,target,cls),sub=body.subject||shared[0];if(!shared.includes(sub))fail(403,'协作教师未获得相应班级或学科授权');body.subject=sub}
  if(/^\/api\/collabs\/[^/]+$/.test(path)&&method==='PUT'){const item=a.teacherCollabs.find(c=>c.collab_id===path.split('/')[3]);if(!item||(!admin(user)&&![item.from_user_id,item.to_user_id].includes(user.user_id)))fail(403,'仅协作双方或管理员可更新事项')}
  if(/^\/api\/duties\/[^/]+$/.test(path)&&method==='DELETE'){const id=path.split('/')[3];a.dutySchedules=a.dutySchedules.filter(x=>x.duty_id!==id);s.appendAuditLog({user,action:'DUTY_DELETE',resource:id});return ok({ok:true})}
  if(/^\/api\/leaves\/[^/]+$/.test(path)&&method==='PUT'&&(body.returned!==true||body.status&&body.status!=='RETURNED'))fail(400,'请假状态只能通过确认返校操作更新');
  if(path==='/api/leaves'&&method==='POST'){enumField(body.leave_type,['事假','病假','病假(仅简述)','病假（仅简述）','公假'],'请假类型');validateProof(body.proof);const start=body.start_date,end=body.end_date||start;if(!validDate(start)||!validDate(end)||end<start||Date.parse(end)-Date.parse(start)>365*86400000)fail(400,'请填写有效请假起止日期，最长366天')}
  if(path==='/api/teaching/plans'&&method==='POST'){const planned=Number(body.planned_hours??2),completed=Number(body.completed_hours??0);if(!Number.isInteger(planned)||planned<1||planned>10000||!Number.isInteger(completed)||completed<0||completed>planned)fail(400,'预计和完成课时须为有效整数，完成不能超过预计');body.planned_hours=planned;body.completed_hours=completed;}
  if(path==='/api/teaching/assessments'&&method==='POST'&&(!Array.isArray(body.items)||!body.items.length))fail(400,'请先录入至少一道真实试题');
  if(path==='/api/teaching/assessments'&&method==='POST'||/^\/api\/teaching\/assessments\/[^/]+$/.test(path)&&method==='PUT'){if(body.items!==undefined&&(!Array.isArray(body.items)||body.items.length>500||body.items.some(it=>!it||typeof it!=='object'||Array.isArray(it)||!Number.isFinite(Number(it.points)))))fail(400,'试题格式或分值无效')}
  if(path==='/api/interventions'&&method==='POST'){
   const cls=body.class_name||body.className;if(!body.subject)body.subject=user.allowed_subjects.includes('*')?'ALL':user.allowed_subjects.length===1?user.allowed_subjects[0]:'';
   if(!body.subject||body.subject==='ALL'&&!user.allowed_subjects.includes('*'))fail(403,'请选择授权学科');
   if(body.subject!=='ALL')scope(user,cls,body.subject,true);
   if(!Array.isArray(body.student_uids)||!body.student_uids.length||new Set(body.student_uids).size!==body.student_uids.length)fail(400,'请选择不重复的实际学生');
   const baseline=body.baseline_exam_id||l.analytics.getSortedExams({user}).filter(e=>(e.classes||[e.class_name]).includes(cls)).at(-1)?.exam_id,ex=a.exams.find(e=>e.exam_id===baseline);
   if(!ex||!l.examVisible(ex,user)||!(ex.classes||[ex.class_name]).includes(cls)||body.subject!=='ALL'&&!Object.hasOwn(ex.subjects||{},body.subject))fail(400,'请选择该班实际考试作为干预基线');
   if(body.student_uids.some(uid=>!a.scores.some(r=>r.exam_id===baseline&&r.student_uid===uid&&r.status==='PRESENT'&&(body.subject==='ALL'?actualSubject(user,r.subject):r.subject===body.subject))))fail(400,'参与学生需有实际基线成绩');
   body.baseline_exam_id=baseline;
  }
  if(path==='/api/schedules'&&method==='POST'&&body.plan_id){const plan=a.teachingPlans.find(x=>x.plan_id===body.plan_id);if(!plan||plan.class_name!==body.class_name||plan.subject!==body.subject)fail(400,'教学计划须与课程班级、学科相符')}
  


  if(path==='/api/v45/intake/questions'&&method==='POST'){
   const exam=a.exams.find(e=>e.exam_id===body.examId);if(!exam||!l.examVisible(exam,user))fail(404,'考试不存在或不在授权范围');
   if(!Array.isArray(body.items)||!body.items.length||body.items.length>5000)fail(400,'请选择 1–5000 条实际小题成绩');
   const groups=new Map(),pending=[];
   for(const item of body.items){
    const uid=String(item.uid||item.studentUid||''),subject=String(item.subject||'');
    const {st,rec}=scoreRecord(user,a,{examId:body.examId,studentUid:uid,subject});
    if(rec.status!=='PRESENT'||typeof rec.score!=='number'||!Number.isFinite(rec.score))fail(400,'仅对有有效实考成绩的学生补录小题');
    const no=bounded(String(item.questionNo||''),80,'题号',true),questionType=bounded(item.questionType??'未标注题型',100,'题型',true),knowledgePoint=bounded(item.knowledgePoint??'未标注知识点',200,'知识点',true);
    if(typeof item.score!=='number'||typeof item.fullScore!=='number'||!Number.isFinite(item.score)||!Number.isFinite(item.fullScore)||item.fullScore<=0||item.fullScore>rec.full_score||item.score<0||item.score>item.fullScore)fail(400,'小题分值无效');
    const key=JSON.stringify([uid,subject]);let g=groups.get(key);
    if(!g){
     g={rec,seen:new Set(),score:0,full:0,cls:st.class_name,subject,uid};
     for(const old of a.questionScores.filter(q=>q.exam_id===exam.exam_id&&q.student_uid===uid&&q.subject===subject)){
      const qno=String(old.question_no||'').trim(),fs=Number(old.full_score),sc=old.score===null||old.score===''?NaN:Number(old.score);if(!qno||g.seen.has(qno)||!Number.isFinite(fs)||!Number.isFinite(sc)||fs<=0||fs>rec.full_score||sc<0||sc>fs)fail(409,'该生现有小题数据异常，须先由管理员核实，不追加新数据');
      g.seen.add(qno);g.full+=fs;g.score+=sc;
     }groups.set(key,g)
    }
    if(g.seen.has(no))fail(409,'该生该科该题已登记，不覆盖既有小题明细');
    g.seen.add(no);g.score+=item.score;g.full+=item.fullScore;
    pending.push({exam_id:exam.exam_id,student_uid:uid,subject,question_no:no,question_type:questionType,knowledge_point:knowledgePoint,score:item.score,full_score:item.fullScore,created_by:user.user_id,created_at:new Date().toISOString()});
   }
   for(const g of groups.values())if(g.full-g.rec.full_score>1e-8||g.score-g.rec.score>1e-8||(g.full-g.score)-(g.rec.full_score-g.rec.score)>1e-8)fail(400,'累计小题得分/失分与正式总分矛盾，请核对真实答卷及正式成绩');
   a.questionScores.push(...pending);
   for(const g of groups.values())s.appendAuditLog({user,action:'QUESTION_SCORE_SUPPLEMENT',resource:exam.exam_id,className:g.cls,subject:g.subject,detail:'对已实考学生补录实际小题数据，不修改正式总分'});
   return ok({ok:true,count:pending.length,examId:exam.exam_id})
  }
  if(path==='/api/v45/intake/save'&&method==='POST'&&teacher(user)&&body.newStudents?.length)fail(403,'请先联系班级管理员登记学生名册');
  if(path==='/api/v45/intake/save'&&method==='POST')for(const paper of body.papers||[]){const f=getFile(paper.id),cls=fileClasses(f);if(!f||!cls||!staged(f)||f.owner!==user.user_id||!fileAccess(user,f)||f.name!==paper.name||f.size!==Number(paper.size)||f.subject&&f.subject!==paper.subject||(!cls.length?!admin(user):!sameClasses(cls,body.classes)))fail(400,'请上传与考试班级及学科一致的真实试卷附件')}
  if(path==='/api/import/preview'&&method==='POST'){if(typeof body.text!=='string'||!body.text.trim()||body.text.length>8*1024*1024)fail(400,'请选择有效 CSV 文件');const preview=l.importer.parseScoreFilePreview(body.text,String(body.fileName||'成绩.csv'),body.sheetName||null,body.customMapping||null);
   if(!admin(user)){for(const row of preview.rows||[]){if(row.className&&(!actualClass(user,row.className)))fail(403,'导入文件包含未授权班级');for(const sub of Object.keys(row.subjectCells||{}))if(!actualSubject(user,sub))fail(403,'导入文件包含未授权学科');}}
   return ok(preview)}
  if(path==='/api/import/commit'&&method==='POST'){
   if(!Array.isArray(body.rows)||!body.rows.length||body.rows.length>20000)fail(400,'请选择有效成绩记录');
   const keys=new Set(),groups=new Map(),meta=new Map();
   const checkSub=(sub,full)=>{if(!Object.hasOwn(a.settings.subjectRules,sub)||!Number.isFinite(full)||full<=0||full>1000)fail(400,'学科或满分配置无效');scope(user,null,sub,true)};
   for(const m of body.subjectsMeta||[]){if(!m||typeof m!=='object'||Array.isArray(m)||m.fullScore!==undefined&&!numeric(m.fullScore))fail(400,'学科满分无效');const full=Number(m.fullScore??s.getSubjectRule(m.subject).fullScore);checkSub(m.subject,full);if(meta.has(m.subject)&&meta.get(m.subject)!==full)fail(400,'学科满分不一致');meta.set(m.subject,full)}
   let includedRecords=0;
   for(const row of body.rows){
    if(row?.include===false)continue;
    if(!row||typeof row!=='object'||Array.isArray(row))fail(400,'成绩行格式无效');
    const cls=row.className||body.className,title=l.importer.sanitizeCellText(row.examTitle||body.examTitle||'').text,date=String(row.examDate||body.examDate||'');
    // Match duplicate checks to the exact persisted canonical title and identity.
    row.examTitle=title;row.examDate=date;row.className=cls;row.studentNo=l.importer.sanitizeCellText(row.studentNo).text;row.realName=l.importer.sanitizeCellText(row.realName).text;
    if(!cls||cls==='ALL'||!String(row.studentNo||'').trim()||!String(row.realName||'').trim()||!title||title.length>200||!validDate(date))fail(400,'成绩行必须填写真实姓名、学号、班级、考试名称及有效日期');
    if(row.subjectCells&&typeof row.subjectCells==='object'&&!Array.isArray(row.subjectCells)&&Object.values(row.subjectCells).length&&Object.values(row.subjectCells).every(c=>c?.status==='UNRECORDED')){if((row.questionCells||[]).some(c=>c?.score!==null&&c?.score!==''&&c?.score!==undefined))fail(400,'未录入正式成绩不可录入小题');row.include=false;continue}
    scope(user,cls,null,true);row.gradeName=gradeFromClass(cls,row.gradeName);if(teacher(user)){const existing=s.listAllStudentsPii().find(st=>st.student_no===String(row.studentNo).trim()&&st.class_name===cls&&st.real_name===String(row.realName).trim());if(!existing)fail(403,'请先联系班级管理员登记学生名册')}const key=JSON.stringify([String(row.studentNo).trim(),title,date]);if(keys.has(key))fail(400,'存在重复成绩行');keys.add(key);
    const groupKey=JSON.stringify([title,date]),g=groups.get(groupKey)||{title,date,classes:new Set(),subjects:new Map(meta),recordedSubjects:new Set(),classSubjects:new Map()};groups.set(groupKey,g);g.classes.add(cls);
    for(const [sub,cell] of Object.entries(row.subjectCells||{})){
     if(!cell||typeof cell!=='object'||Array.isArray(cell)||cell.fullScore!==undefined&&!numeric(cell.fullScore))fail(400,'成绩单元格或满分无效');const full=Number(cell.fullScore??g.subjects.get(sub)??s.getSubjectRule(sub).fullScore);checkSub(sub,full);scope(user,cls,sub,true);
     if(g.subjects.has(sub)&&g.subjects.get(sub)!==full)fail(400,'同次考试同一学科满分不一致');g.subjects.set(sub,full);
     if(!['PRESENT','ABSENT','EXEMPT','NO_SUBMIT','UNRECORDED'].includes(cell.status))fail(400,'请修正无效成绩状态后导入');
     if(cell.status==='UNRECORDED'){if(cell.score!==null&&cell.score!==''&&cell.score!==undefined)fail(400,'未录入成绩不能包含实际分值');continue}includedRecords++;g.recordedSubjects.add(sub);
     if(!g.classSubjects.has(cls))g.classSubjects.set(cls,new Set());
     g.classSubjects.get(cls).add(sub);
     if(cell.status==='PRESENT'&&(!numeric(cell.score)||Number(cell.score)<0||Number(cell.score)>full))fail(400,'成绩超出满分');
    }
    if(!Object.keys(row.subjectCells||{}).length)fail(400,'每名学生至少选择一门学科成绩');
    const questionKeys=new Set(),questionTotals=new Map();for(const cell of row.questionCells||[]){
     if(!cell||typeof cell!=='object'||Array.isArray(cell))fail(400,'小题结构无效');
     scope(user,cls,cell.subject,true);if(!Object.hasOwn(row.subjectCells||{},cell.subject))fail(400,'小题必须关联已录入学科');cell.questionNo=String(cell.questionNo??'').trim();const key=JSON.stringify([cell.subject,cell.questionNo]);if(!cell.questionNo||questionKeys.has(key)||!numeric(cell.fullScore)||Number(cell.fullScore)<=0||Number(cell.fullScore)>g.subjects.get(cell.subject))fail(400,'题号或满分无效（含重复题号）');questionKeys.add(key);
     if(cell.score===null||cell.score===''||cell.score===undefined){cell.score=null;continue}
     if(!numeric(cell.score)||Number(cell.score)<0||Number(cell.score)>Number(cell.fullScore))fail(400,'题目分数不正确');
     const total=row.subjectCells[cell.subject];if(total.status!=='PRESENT')fail(400,'缺考等非实考状态不可录入小题');
     const q=questionTotals.get(cell.subject)||{score:0,full:0};q.score+=Number(cell.score);q.full+=Number(cell.fullScore);questionTotals.set(cell.subject,q);
    }
    for(const [sub,t] of questionTotals){const total=Number(row.subjectCells[sub].score),full=g.subjects.get(sub);if(t.full-full>1e-8||t.score-total>1e-8||(t.full-t.score)-(full-total)>1e-8)fail(400,'累计小题得分/失分与正式总分矛盾，请核对实际试卷')}
   }
   if(!includedRecords)fail(400,'没有实际成绩或明确的考试状态可以导入');
   for(const g of groups.values())if(l.hasExamConflict(a.exams,g.title,g.date,Object.fromEntries(g.classSubjects),body.mergeExamId))fail(409,'该班级已存在同名、同日、同学科考试，请补录或提交成绩修正');
   if(body.mergeExamId!==undefined){
    const ex=a.exams.find(e=>e.exam_id===body.mergeExamId),g=groups.values().next().value;
    if(!manager(user)||!ex||groups.size!==1||ex.title!==g.title||ex.exam_date!==g.date||
       !(ex.classes||[ex.class_name]).every(c=>actualClass(user,c))||!Object.keys(ex.subjects).every(sub=>actualSubject(user,sub)))fail(400,'请由有完整班级和学科权限的管理员确认同场考试');
    for(const sub of g.recordedSubjects)if(Object.hasOwn(ex.subjects,sub)&&Number(ex.subjects[sub])!==g.subjects.get(sub))fail(400,'同场考试的学科满分不一致');
    // Merged exams can have different subject sets in each class.
    const roster=new Map(s.listAllStudentsPii().map(st=>[st.student_uid,st.class_name]));
    if(a.scores.some(r=>r.exam_id===ex.exam_id&&g.classSubjects.get(roster.get(r.student_uid))?.has(r.subject)))fail(409,'该班级已存在同名、同日、同学科考试，请补录或提交成绩修正');
   }
  }
  if(path==='/api/import/template')return download('班镜标准成绩模板.csv','text/csv;charset=utf-8',l.importer.buildStandardTemplateCsv());
  if(path==='/api/data/clear'&&method==='POST'){s.clearAllData(user);db.exec('DELETE FROM business_files');return ok({ok:true})}
  if(path==='/api/data/backup')return download('班镜数据备份.json','application/json;charset=utf-8',JSON.stringify(s.exportFullBackup()));
  if(path==='/api/reports/export'){
   const payload=await l.router.buildReportPayload({...q,showSignature:q.showSignature!=='false',hideExactScore:q.hideExactScore==='true',user});
   if(payload.privacyCheck?.passed===false)fail(422,'报告含有未通过的隐私检查项，请在预览中核对并修正后再导出');
   const f=String(q.format||'csv').toLowerCase(),ex=l.exporter,ooxml=require('./report-ooxml.cjs');
   let result;
   if(f==='csv')result=download('成绩分析.csv','text/csv;charset=utf-8',ex.exportReportToCsv(payload));
   else if(['excel','xls','xlsx'].includes(f))result=download('成绩分析.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ooxml.reportXlsx(payload));
   else if(['word','doc','docx'].includes(f))result=download('成绩分析.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',ooxml.reportDocx(payload));
   else if(f==='pdf'||f==='html')result=download('成绩分析-打印.html','text/html;charset=utf-8',ex.exportReportToPdfHtml(payload));
   if(result){l.router.saveReportVersion(payload,user);const log=a.auditLogs[0];if(log?.action==='REPORT_EXPORT'){const cls=q.studentUid?s.getStudentPii(q.studentUid)?.class_name:null;log.classes=cls?[cls]:q.className&&q.className!=='ALL'?[q.className]:a.classes.filter(c=>actualClass(user,c));log.subjects=q.subject&&q.subject!=='ALL'?[q.subject]:Object.keys(a.settings.subjectRules||{}).filter(sub=>actualSubject(user,sub));if(log.classes.length===1)log.class_name=log.classes[0];if(log.subjects.length===1)log.subject=log.subjects[0];}return result}

   fail(400,'不支持的导出格式');
  }
  if(path==='/api/settings'&&write){
   delete body.llmConfig;
   try{validateSettingsPatch(body,a.organization)}catch(e){fail(400,e.message)}
  }
  if(path.startsWith('/api/rbac/users/')&&write){if(body.role_code&&!r.ROLE_DEFINITIONS[body.role_code])fail(400,'角色无效');for(const c of body.allowed_classes||[])if(c!=='*'&&!a.classes.includes(c))fail(400,'授权班级不存在');for(const sub of body.allowed_subjects||[])if(sub!=='*'&&!Object.hasOwn(a.settings.subjectRules,sub))fail(400,'授权学科不存在');if(path.split('/')[4]===user.user_id&&body.role_code&&body.role_code!=='school_admin')fail(400,'不能取消自己的管理员角色');const target=s.getUser(path.split('/')[4]);if(target?.role_code==='school_admin'&&body.role_code&&body.role_code!=='school_admin'&&activeAccount(target.user_id)&&s.getUsers().filter(u=>u.role_code==='school_admin'&&activeAccount(u.user_id)).length<=1)fail(400,'必须保留至少一个有效管理员')}
  if(/^\/api\/exams\/[^/]+$/.test(path)&&method==='DELETE'){const id=path.split('/')[3];if(!a.exams.some(e=>e.exam_id===id))fail(404,'考试不存在');if(a.v4Corrections.some(x=>x.examId===id)||a.scoreHistory.some(x=>x.examId===id))fail(409,'该考试已有成绩修改审计历史，不可直接删除');if(a.interventions.some(x=>x.baseline_exam_id===id)||a.stageGoals.some(x=>x.baseline_exam_id===id))fail(409,'该考试关联教学干预或学习目标，不可直接删除');const removed=a.v45ExamPapers.filter(p=>p.examId===id).map(p=>p.id);a.v45ExamPapers=a.v45ExamPapers.filter(p=>p.examId!==id);a.v4Corrections=a.v4Corrections.filter(p=>p.examId!==id);for(const id of removed)deleteUnreferenced(id)}
  const res=await l.router.routeApi(rawUrl,{method,body,authenticatedUser:user});
  const data=await res.json();
  if(res.ok&&path==='/api/v45/intake/context')data.questionScores=q.examId?l.analytics.validQuestionRows(q.examId,{user,className:q.className||'ALL',subject:q.subject||'ALL'}).map(x=>({uid:x.student_uid,subject:x.subject,questionNo:x.question_no,questionType:x.question_type,knowledgePoint:x.knowledge_point,score:x.score,fullScore:x.full_score})):[];
  // Stamp the stored row and its response together, including legacy records on first edit.
  if(res.ok && (method==='POST'||method==='PUT')){
   for(const [base,field] of [['/api/teaching/plans','plan'],['/api/todos','todo'],['/api/schedules','schedule'],['/api/duties','duty']]){
    if(!data[field] || !(path===base || path.startsWith(base+'/')))continue;
    const [table,key]=collections[base];
    const row=a[table].find(item=>item[key]===data[field][key]);
    if(row){row.revision=randomUUID();data[field].revision=row.revision}
   }
  }


  if(path==='/api/v45/papers'&&Array.isArray(data.papers))data.papers=data.papers.filter(p=>fileAccess(user,getFile(p.id))).map(p=>({...p,classes:p.classes.filter(c=>r.canAccessClass(user,c))}));
  if(path==='/api/bootstrap'&&!admin(user)){data.dataVersions=[];data.dataImports=[]}
  if(teacher(user)&&path==='/api/students'&&Array.isArray(data.students))data.students=data.students.map(({guardian_contact_masked,...st})=>st);
  if(teacher(user)&&/^\/api\/students\/[^/]+$/.test(path)&&data.student){const {guardian_contact_masked,...st}=data.student;data.student=st;}
  if(path.startsWith('/api/v45/papers/')&&method==='DELETE'&&res.ok)deleteUnreferenced(path.split('/')[4]);
  return {status:res.status,body:data};
 }
 // These explicitly reviewed GET handlers do not modify business records. Unlike report
 // export, restore and writes they need no transaction snapshot or DB serialization.
 // They are still queued to read one coherent state after earlier write requests.
 const pureReadPaths=new Set(['/api/search','/api/students','/api/analysis/compare-classes','/api/reports/preview','/api/todos','/api/comms','/api/workbench/summary','/api/analysis/class','/api/alerts','/api/interventions']);
 function route(method,url,body={},auth){
  const run=async()=>{
   const stored=s.getUser(auth?.user_id||auth?.id||'');if(!stored)return response(401,'请登录');
   const u=auth?.role_code&&Array.isArray(auth.allowed_classes)&&Array.isArray(auth.allowed_subjects)?{...stored,...auth}:stored;
   const role=r.ROLE_DEFINITIONS[u.role_code];if(!role)return response(403,'角色未授权');
   const user={...u,allowed_classes:admin(u)?u.allowed_classes:u.allowed_classes.filter(c=>c!=='*'),perms:role};
    const methodName=String(method).toUpperCase(),routePath=new URL(url,'http://localhost').pathname;
    if(methodName==='GET'&&pureReadPaths.has(routePath)&&!(body&&Object.keys(body).length)){
      // Legacy assertions can append denial logs prior to throwing; retain existing
      // gateway semantics (rollback any such logs, record one sanitized denial).
      const logs=s.getAnalyticsStore().auditLogs.slice();
      let result;
      try{s.begin();l.setCurrentUser(user,true);result=await inner(methodName,url,{},user)}
      catch(e){result=response(e.statusCode||400,e.message||'操作失败')}
      finally{s.getAnalyticsStore().auditLogs=logs;s.endRead();l.setCurrentUser(null)}
      if(result.status===403)try{s.appendAuditLog({user,action:'ACCESS_DENIED',resource:routePath,result:'DENY',detail:'服务端权限检查已拒绝'});s.persist()}catch{}
      return result;
    }
    const previous=s.getState();let began=false;
   try{
    db.exec('SAVEPOINT business_request');began=true;s.begin();l.setCurrentUser(user,methodName==='GET'&&routePath==='/api/reports/export');
    const cleanBody=body&&typeof body==='object'?structuredClone(body):{};
    const actionRoutes={'/api/todos':{kind:'todos',id:'todo_id',key:'todo'},'/api/teaching/plans':{kind:'teachingPlans',id:'plan_id',key:'plan'},'/api/teaching/preps/draft':{kind:'lessonPreps',id:'prep_id',key:'prep'},'/api/comms/draft':{kind:'communications',id:'comm_id',raw:true}};
    let idem=null,result;
    if(Object.hasOwn(cleanBody,'ai_action_id')){
     const cfg=methodName==='POST'&&actionRoutes[routePath],key=cleanBody.ai_action_id;
     if(!cfg||typeof key!=='string'||!/^[a-zA-Z0-9:_-]{12,150}$/.test(key))fail(400,'受控AI操作标识无效');
     delete cleanBody.ai_action_id;
     const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
     const hash=createHash('sha256').update(JSON.stringify(canonical(cleanBody))).digest('hex'),a=s.getAnalyticsStore();
     const receipt=a.aiActionReceipts.find(r=>r.owner===user.user_id&&r.kind===cfg.kind&&r.key===key);
     if(receipt){
      if(receipt.payloadHash!==hash)fail(409,'AI操作标识已用于其他请求');
      const entity=a[cfg.kind].find(x=>x[cfg.id]===receipt.entityId);
      if(!entity||entity.created_by!==user.user_id)fail(409,'原记录已删除或不可恢复，请重新确认新的操作');
      scope(user,entity.class_name,entity.subject,true);
      if(entity.exam_id){const ex=a.exams.find(e=>e.exam_id===entity.exam_id);if(!ex||!l.examVisible(ex,user))fail(403,'当前已无权访问原考试')}
      if(entity.student_uid)studentScope(user,entity.student_uid);
      result=ok(cfg.raw?{...entity,deduplicated:true}:{ok:true,[cfg.key]:entity,deduplicated:true});
     }else idem={cfg,key,hash};
    }
    if(!result)result=await inner(methodName,url,cleanBody,user);
    if(result.status<400&&idem){const cfg=idem.cfg,entity=cfg.raw?result.body:result.body?.[cfg.key];if(!entity?.[cfg.id])fail(500,'受控操作未产生真实记录');s.getAnalyticsStore().aiActionReceipts.push({id:'aid_'+randomUUID(),owner:user.user_id,kind:cfg.kind,key:idem.key,payloadHash:idem.hash,entityId:entity[cfg.id],createdAt:new Date().toISOString()})}

    if(result.status<400&&String(method).toUpperCase()!=='GET'){
    const routePath=new URL(url,'http://localhost').pathname,nowState=s.getStateView(),oldIds=new Set(previous.analytics.auditLogs.map(x=>x.log_id)),scopeMeta=mutationScope(previous,nowState,url,body,result.body),pending=s.getAnalyticsStore().auditLogs.filter(x=>!oldIds.has(x.log_id));
    if(!pending.length){s.appendAuditLog({user,action:'BUSINESS_'+String(method).toUpperCase(),resource:routePath,className:scopeMeta.classes.length===1?scopeMeta.classes[0]:'',subject:scopeMeta.subjects.length===1?scopeMeta.subjects[0]:'',detail:'业务操作成功'});pending.push(s.getAnalyticsStore().auditLogs[0]);}
    for(const log of pending){if(!log.class_name&&scopeMeta.classes.length===1)log.class_name=scopeMeta.classes[0];if(!log.subject&&scopeMeta.subjects.length===1)log.subject=scopeMeta.subjects[0];if(!log.classes?.length&&!log.class_name&&scopeMeta.classes.length)log.classes=scopeMeta.classes;if(!log.subjects?.length&&!log.subject&&scopeMeta.subjects.length)log.subjects=scopeMeta.subjects;}
   }
   if(result.status>=400){s.end(false,previous);db.exec('ROLLBACK TO business_request; RELEASE business_request');if(result.status===403){s.appendAuditLog({user,action:'ACCESS_DENIED',resource:new URL(url,'http://localhost').pathname,result:'DENY',detail:'服务端权限检查已拒绝'});s.persist()}}else{s.end(true,previous);db.exec('RELEASE business_request')}
    return result;
   }catch(e){s.end(false,previous);if(began)try{db.exec('ROLLBACK TO business_request; RELEASE business_request')}catch{}if(e.statusCode===403)try{s.appendAuditLog({user,action:'ACCESS_DENIED',resource:new URL(url,'http://localhost').pathname,result:'DENY',detail:'服务端权限检查已拒绝'});s.persist()}catch{}return response(e.statusCode||400,e.message||'操作失败')}finally{l.setCurrentUser(null)}
  };
  const result=queue.then(run,run);queue=result.catch(()=>{});return result;
 }
 return {route,upsertUser:s.upsertUser,getUsers:s.getUsers,getUser:s.getUser,initOrganization:s.initOrganization,getState:s.getState,getAuthMetadata:()=>({classes:[...s.getAnalyticsStore().classes],subjects:Object.keys(s.getAnalyticsStore().settings.subjectRules||{})}),reload:s.reload};
}
module.exports={createBusiness};
