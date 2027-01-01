'use strict';
module.exports=function createLegacy(db){
const {createStore}=require('./business-store.cjs');
function comparableSummaries(previous,current){
  return !!previous && !!current && previous.exam_date < current.exam_date &&
    Object.keys(current.subjects).some(s=>current.subjects[s].status==='PRESENT'&&previous.subjects[s]?.status==='PRESENT');
}

function localDay(offset=0) {
  const d=new Date();d.setDate(d.getDate()+offset);
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
}

const DEFAULT_SETTINGS = {
  subjectRules: {
    '语文': { fullScore: 120, passScore: 72, excellentScore: 102, lowScore: 54, weight: 1.0 },
    '数学': { fullScore: 120, passScore: 72, excellentScore: 102, lowScore: 54, weight: 1.0 },
    '英语': { fullScore: 120, passScore: 72, excellentScore: 102, lowScore: 54, weight: 1.0 },
    '物理': { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    '化学': { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    '道法': { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    '历史': { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    '生物': { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    '地理': { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 }
  },
  analysisRules: { targetScoreRate: 80, enableScaleConversion: true, retentionDays: 365 },
  alertThresholds: {
    continuousDropExams: 2, continuousDropRate: 4.5, singleSubjectDropRate: 9.0,
    imbalanceSpreadRate: 22.0, nearPassMarginRate: 4.5, nearExcellentMarginRate: 3.5,
    quietImproverMinGainRate: 3.5, instabilityStdRate: 6.5, kpConcentrationLossRate: 38.0, muteTypes: []
  },
  llmConfig: {
    enabled: false, provider: 'openai_compatible',
    baseUrl: '', apiKey: '', model: '', desensitizeBeforeCall: true
  }
};


const store=createStore(db,DEFAULT_SETTINGS);let currentAuthUser=null,readScoreIndex=null,readIndexed=false;const modules=new Map(), cache=new Map();
// A wizard explicitly schedules every selected subject. Imported sheets can
// instead specify a different subject set in each class, including absences.
let legacyPlans;
function examClassSubjects(exam) {
  if (exam.class_subjects) return exam.class_subjects;
  if (!legacyPlans) {
    const data = store.getAnalyticsStore();
    legacyPlans = new Map();
    // Older imports did not persist the class/subject pairs.
    for (const log of data.auditLogs || []) {
      if (log.action === 'IMPORT_COMMIT') {
        for (const id of String(log.resource).split(',')) legacyPlans.set(id, new Map());
      }
    }
    if (legacyPlans.size) for (const row of data.scores) {
      const plan = legacyPlans.get(row.exam_id);
      if (!plan) continue;
      const cls = store.getStudentPii(row.student_uid)?.class_name;
      if (!cls) continue;
      if (!plan.has(cls)) plan.set(cls, new Set());
      plan.get(cls).add(row.subject);
    }
  }
  const old = legacyPlans.get(exam.exam_id);
  const subjects = Object.keys(exam.subjects || {});
  return Object.fromEntries((exam.classes || [exam.class_name]).map(cls =>
    [cls, old?.has(cls) ? subjects.filter(s=>old.get(cls).has(s)) : subjects]));
}
function hasExamConflict(exams, title, date, pairs, ignoreId) {
  return exams.some(other => {
    if (other.exam_id === ignoreId || other.title !== title || other.exam_date !== date) return false;
    const plan = examClassSubjects(other);
    return Object.entries(pairs).some(([cls,subjects]) =>
      Object.hasOwn(plan,cls) && [...subjects].some(sub=>plan[cls].includes(sub)));
  });
}
function addExamSubjects(plan, cls, subjects) {
  const previous = Object.hasOwn(plan,cls) ? plan[cls] : [];
  return {...plan, [cls]: [...new Set([...previous, ...subjects])]};
}
function canViewPersonalItem(user,row){
  if(user.role_code==='school_admin'||row.created_by===user.user_id)return true;
  const owner=store.getAnalyticsStore().users.find(x=>x.user_id===row.created_by);
  const ranks={grade_lead:3,homeroom_teacher:2,subject_teacher:1,teacher:1};
  return !!owner&&ranks[user.role_code]>ranks[owner.role_code];
}
function sortGrowthNotes(list) {
  return [...list].sort((a, b) => {
    const da = String(a.date || '');
    const db = String(b.date || '');
    if (db !== da) return db.localeCompare(da);
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
}
const __def=(id,fn)=>modules.set(id,fn);const __req=(id)=>{if(!cache.has(id)){let exp={};cache.set(id,exp);if(!modules.has(id))throw Error('Unavailable module '+id);modules.get(id)(exp,__req);}return cache.get(id)};
__def('server/db/store.js',exports=>Object.assign(exports,store));
__def('server/services/llmClient.js',exports=>Object.assign(exports,{callExternalLlm:async()=>{throw Error('此操作须使用已配置的 AI 助手')},testExternalLlmConnection:async()=>{throw Error('请在模型管理中测试连接')}}));
__def('server/services/agentService.js',exports=>Object.assign(exports,{handleChatQuery:async()=>{throw Error('请使用 AI 助手会话接口')},buildTeachingPlan:async()=>{throw Error('请使用 AI 助手会话接口')}}));

__def("server/services/rbac.js", function(exports, __req) {
const { appendAuditLog, getAnalyticsStore, getStudentPii, persist } = __req("server/db/store.js");
const ROLE_DEFINITIONS = {
  school_admin: {
    code: 'school_admin',
    name: '学校管理员',
    desc: '可管理用户、角色、班级、学科、考试、系统设置及全部授权数据',
    canManageUsers: true,
    canEditSettings: true,
    canCompareClasses: true,
    canImport: true
  },
  grade_lead: {
    code: 'grade_lead',
    name: '年级组长',
    desc: '管理授权年级的班级和教师；直接修正授权年级成绩并留痕；监督审批',
    canManageUsers: true,
    canEditSettings: false,
    canCompareClasses: true,
    canImport: true
  },
  homeroom_teacher: {
    code: 'homeroom_teacher',
    name: '班级管理员',
    desc: '管理本班学科教师、全科成绩及本班成绩修改审批',
    canManageUsers: true,
    canEditSettings: false,
    canCompareClasses: false,
    canImport: true
  },
  subject_teacher: {
    code: 'subject_teacher',
    name: '学科教师',
    desc: '仅可查看所任班级及授权学科的成绩分析、知识点与沟通话术，严禁越权查看其他学科或班级',
    canManageUsers: false,
    canEditSettings: false,
    canCompareClasses: false,
    canImport: true
  },
  teacher: {
    code: 'teacher',
    name: '普通教师',
    desc: '仅可查看个人负责的班级与学科数据',
    canManageUsers: false,
    canEditSettings: false,
    canCompareClasses: false,
    canImport: true
  }
};

function resolveRequestUser(req){if(!req.authenticatedUser)throw Object.assign(Error('请登录'),{statusCode:401});return req.authenticatedUser;}
function canAccessClass(user, className) {
  if (!user) return false;
  if (user.allowed_classes.includes('*')) return true;
  if (!className || className === 'ALL') return user.allowed_classes.length > 0;
  return user.allowed_classes.includes(className);
}

function canAccessSubject(user, subject) {
  if (!user) return false;
  if (user.allowed_subjects.includes('*')) return true;
  if (!subject || subject === 'ALL') return user.allowed_subjects.length > 0;
  return user.allowed_subjects.includes(subject);
}

function canAccessStudent(user, studentUid) {
  const pii = getStudentPii(studentUid);
  if (!pii) return false;
  return canAccessClass(user, pii.class_name);
}

function filterAuthorizedClasses(user, classes = []) {
  if (user.allowed_classes.includes('*')) return classes;
  return classes.filter((c) => user.allowed_classes.includes(c));
}

function filterAuthorizedSubjects(user, subjects = []) {
  if (user.allowed_subjects.includes('*')) return subjects;
  return subjects.filter((s) => user.allowed_subjects.includes(s));
}

function assertClassAccess(user, className, action = 'READ_CLASS') {
  if (className && className !== 'ALL' && !canAccessClass(user, className)) {
    appendAuditLog({
      user,
      action,
      resource: className,
      detail: `越权访问班级「${className}」已被拦截`,
      result: 'DENY'
    });
    persist();
    const err = new Error(`权限不足：当前角色「${user.display_name}」无权访问「${className}」的数据`);
    err.statusCode = 403;
    throw err;
  }
}

function assertSubjectAccess(user, subject, action = 'READ_SUBJECT') {
  if (subject && subject !== 'ALL' && !canAccessSubject(user, subject)) {
    appendAuditLog({
      user,
      action,
      resource: subject,
      detail: `越权访问学科「${subject}」已被拦截`,
      result: 'DENY'
    });
    persist();
    const err = new Error(`权限不足：当前角色「${user.display_name}」仅授权查看学科（${user.allowed_subjects.join('、')}），无权查看「${subject}」`);
    err.statusCode = 403;
    throw err;
  }
}

function assertStudentAccess(user, studentUid, action = 'READ_STUDENT') {
  const pii = getStudentPii(studentUid);
  if (!pii) {
    const err = new Error('未找到该学生档案');
    err.statusCode = 404;
    throw err;
  }
  if (!canAccessClass(user, pii.class_name)) {
    appendAuditLog({
      user,
      action,
      resource: studentUid,
      detail: `越权访问「${pii.class_name}」学生档案已被拦截`,
      result: 'DENY'
    });
    persist();
    const err = new Error(`权限不足：无权查看「${pii.class_name}」的学生数据`);
    err.statusCode = 403;
    throw err;
  }
  return pii;
}

function assertAdminAccess(user, action = 'ADMIN_ACTION') {
  if (user?.role_code!=='school_admin') {
    appendAuditLog({
      user,
      action,
      resource: 'rbac',
      detail: '非学校管理员尝试修改权限配置，已拦截',
      result: 'DENY'
    });
    persist();
    const err = new Error('权限不足：仅「学校管理员」可执行用户与角色管理操作');
    err.statusCode = 403;
    throw err;
  }
}

Object.assign(exports, { resolveRequestUser, canAccessClass, canAccessSubject, canAccessStudent, filterAuthorizedClasses, filterAuthorizedSubjects, assertClassAccess, assertSubjectAccess, assertStudentAccess, assertAdminAccess, ROLE_DEFINITIONS });
});


__def("server/services/contentAuditor.js", function(exports, __req) {
const { listAllStudentsPii } = __req("server/db/store.js");
const ANXIETY_OR_BLAME_WORDS = [
  '太差', '非常差', '彻底落后', '没救', '家长不负责', '不管孩子', '丢人',
  '肯定考不上', '拖后腿', '差生', '学渣', '无可救药', '极度糟糕'
];

const FORBIDDEN_INFERENCE_WORDS = [
  '态度不端正', '不努力', '懒惰', '偷懒', '智商', '脑子笨', '笨',
  '心理问题', '抑郁', '焦虑症', '家庭不和', '父母离异', '品行'
];

const RANK_DISCLOSURE_PATTERNS = [
  /第\s*\d+\s*名/,
  /班级排名/,
  /年级排名/,
  /全班第/,
  /倒数第/
];

/**
 * 构建单次外部 LLM 调用的 PII 脱敏映射表，并深度替换载荷中的真实姓名与学号
 */
function desensitizeForLlm(payload, targetStudentUids = null) {
  const allPii = listAllStudentsPii();
  const subset = targetStudentUids
    ? allPii.filter((s) => targetStudentUids.includes(s.student_uid))
    : allPii;

  const forwardMap = []; // { real, alias }
  subset.forEach((s) => {
    if (s.real_name) forwardMap.push({ real: s.real_name, alias: s.alias_code });
    if (s.student_no) forwardMap.push({ real: s.student_no, alias: `学号_${s.alias_code.replace(/\D/g, '') || '00'}` });
  });
  // Sort longest first to avoid partial substring replacement
  forwardMap.sort((a, b) => b.real.length - a.real.length);

  let serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  let replacedCount = 0;
  forwardMap.forEach((item) => {
    if (serialized.includes(item.real)) {
      const parts = serialized.split(item.real);
      replacedCount += parts.length - 1;
      serialized = parts.join(item.alias);
    }
  });

  return {
    sanitizedText: serialized,
    mapping: forwardMap,
    replacedCount
  };
}

/**
 * 本地安全还原脱敏代号为真实姓名
 */
function restoreFromLlm(text, mapping = []) {
  let out = String(text || '');
  // Restore alias -> real
  const sorted = [...mapping].sort((a, b) => b.alias.length - a.alias.length);
  sorted.forEach((item) => {
    if (out.includes(item.alias)) {
      out = out.split(item.alias).join(item.real);
    }
  });
  return out;
}

/**
 * 教育合规与隐私内容审核器（用于家校沟通与报告）
 */
function auditCommunicationText(text, { targetStudentUid = null, isParentFacing = true, user = currentAuthUser, className = null, nameCheckText = null } = {}) {
  const warnings = [];
  const body = String(text || '');

  // 1. 检查是否泄露其他学生姓名
  if (isParentFacing) {
    const target=targetStudentUid?listAllStudentsPii().find(s=>s.student_uid===targetStudentUid):null;
    // Never consult records invisible to the caller: even a generic warning is an existence oracle.
    const others = listAllStudentsPii().filter(s => s.student_uid !== targetStudentUid &&
      (!target||s.real_name!==target.real_name) &&
      (!user||user.allowed_classes.includes('*')||user.allowed_classes.includes(s.class_name)));
    const leakedNames = others.filter((o) => o.real_name && (nameCheckText??body).includes(o.real_name)).map((o) => o.real_name);
    if (leakedNames.length) {
      warnings.push({
        level: 'error',
        rule: 'privacy_leak',
        message: `检测到其他学生姓名（${'已隐藏'}），严禁向家长透露他人信息`
      });
    }

    // 2. 检查是否暴露排名
    if (RANK_DISCLOSURE_PATTERNS.some((re) => re.test(body))) {
      warnings.push({
        level: 'warn',
        rule: 'rank_disclosure',
        message: '内容中包含班级/年级排名表述，建议仅对比孩子个人历史表现，避免横向排名比较'
      });
    }
  }

  // 3. 检查焦虑或指责家长措辞
  const foundAnxiety = ANXIETY_OR_BLAME_WORDS.filter((w) => body.includes(w));
  if (foundAnxiety.length) {
    warnings.push({
      level: 'warn',
      rule: 'tone_anxiety',
      message: `检测到偏负面或易引发焦虑的措辞（${foundAnxiety.join('、')}），建议改为温和客观表达`
    });
  }

  // 4. 检查越界推断（态度/智力/心理/家庭）
  const foundInference = FORBIDDEN_INFERENCE_WORDS.filter((w) => body.includes(w));
  if (foundInference.length) {
    warnings.push({
      level: 'error',
      rule: 'ethics_inference',
      message: `检测到超出成绩依据的推断词（${foundInference.join('、')}），禁止凭分数推断态度、智力、心理或家庭情况`
    });
  }

  return {
    passed: warnings.filter((w) => w.level === 'error').length === 0,
    warningCount: warnings.length,
    warnings,
    checkedAt: new Date().toISOString()
  };
}

Object.assign(exports, { desensitizeForLlm, restoreFromLlm, auditCommunicationText });
});


__def("server/services/analyticsEngine.js", function(exports, __req) {
const { getAnalyticsStore, getStudentPii, getSubjectRule, listAllStudentsPii } = __req("server/db/store.js");
const { canAccessClass, canAccessSubject, filterAuthorizedClasses, filterAuthorizedSubjects } = __req("server/services/rbac.js");
function round1(n) {
  return Math.round(n * 10) / 10;
}

// Retain calculation precision without adding internal fields to API JSON.
const rawComposite = Symbol('unrounded composite rate');
const preciseRate = value => Math.round(value * 1e10) / 1e10;
function displayRate(value) {
  const rate=preciseRate(value);
  // Never round a value up across a whole percentage point (e.g. 59.96 to 60).
  for(let decimals=1;decimals<=10;decimals++){
    const scale=10**decimals,shown=Math.round(rate*scale)/scale;
    if(Math.floor(shown)===Math.floor(rate))return shown;
  }
  return rate;
}

function displayChange(value) {
  const exact = preciseRate(value);
  const magnitude = Math.abs(exact);
  if (magnitude === 0) return 0;
  if (magnitude >= 0.1) return Math.sign(exact) * displayRate(magnitude);
  for (let decimals = 4; decimals <= 10; decimals++) {
    const scale = 10 ** decimals, shown = Math.round(magnitude * scale) / scale;
    if (shown > 0) return Math.sign(exact) * shown;
  }
  return exact;
}

function subjectRate(summary, subject) {
  const cell = summary.subjects[subject];
  return cell?.status === 'PRESENT' ? preciseRate(cell.score / cell.fullScore * 100) : null;
}

// Compare only subjects with actual scores throughout the selected series.
// The full exam rate remains unchanged for the individual exam display.
function alignedScores(history, focus='ALL') {
  const current=history.at(-1);
  let subjects=Object.keys(current?.subjects||{}).filter(s=>
    (!focus||focus==='ALL'||s===focus)&&current.subjects[s].status==='PRESENT');
  if (!subjects.length) return {subjects:[],rows:[],rates:[],delta:null,rawDelta:null};
  const rows=[current];
  for (let i=history.length-2; i>=0; --i) {
    const exam=history[i];
    if (!exam || exam.exam_date>=rows[0].exam_date) continue;
    const common=subjects.filter(s=>exam.subjects[s]?.status==='PRESENT');
    if (!common.length) continue;
    subjects=common;
    rows.unshift(exam);
  }
  const weights=subjects.map(s=>Number(getSubjectRule(s).weight)).map(w=>w>0?w:1);
  const total=weights.reduce((n,w)=>n+w,0);
  const rates=rows.map(row=>preciseRate(subjects.reduce((n,s,i)=>{
    const cell=row.subjects[s];
    return n+weights[i]*cell.score/cell.fullScore*100;
  },0)/total));
  const rawDelta=rates.length>1?preciseRate(rates.at(-1)-rates[0]):null;
  return {subjects,rows,rates,rawDelta,delta:rawDelta===null?null:displayChange(rawDelta)};
}

// Keep the selected assessment visible. Only earlier, eligible exams can
// contribute to automatic trends. Term summaries and manual selection use
// their own explicit lists.
function automaticSeries(exams,target) {
  if(target.allow_cross_exam_compare===false||target.include_in_trend===false)return [target];
  return [...exams.filter(e=>e.exam_date<target.exam_date &&
    e.include_in_trend!==false && e.allow_cross_exam_compare!==false),target];
}
function previousFor(history,current,subject='ALL') {
  return history.findLast(h=>h.exam_date<current.exam_date &&
    (subject==='ALL'?comparableSummaries(h,current):
      h.subjects[subject]?.status==='PRESENT'&&current.subjects[subject]?.status==='PRESENT'));
}
// Compare the same pupils on their common assessed subjects, not the two
// independent class means. Only aggregate changes leave this function.
function pairedChange(before,after,subject) {
  if(!before?.size||!after?.size)return null;
  let sum=0,count=0;
  for(const [uid,last] of after) {
    const first=before.get(uid);
    if(!first||first.exam_date>=last.exam_date)continue;
    const {rawDelta:delta}=alignedScores([first,last],subject);
    if(delta!==null){sum+=delta;count++}
  }
  return count?{delta:displayChange(sum/count),count}:null;
}
function addTrendChanges(rows,samples,subject) {
  const prior=[];
  for (const row of rows) {
    const id=row.exam_id??row.examId, current=samples.get(id);
    row.comparison=null;
    if(!current?.size)continue;
    for(let i=prior.length-1;i>=0;i--) {
      const base=prior[i],comparison=pairedChange(base.scores,current,subject);
      if(comparison){
        row.comparison={...comparison,previousId:base.id,previousTitle:base.title};
        break;
      }
    }
    prior.push({id,title:row.title,scores:current});
  }
}


function round2(n) {
  return Math.round(n * 100) / 100;
}

function calcQuartiles(sorted) {
  if (!sorted.length) return { q1: 0, median: 0, q3: 0, iqr: 0 };
  const pct = (p) => {
    const pos = (sorted.length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
      return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    }
    return sorted[base];
  };
  const q1 = round1(pct(0.25));
  const median = round1(pct(0.5));
  const q3 = round1(pct(0.75));
  return { q1, median, q3, iqr: round1(q3 - q1) };
}

function calcStats(values) {
  if (!values.length) {
    return { count: 0, avg: 0, max: 0, min: 0, q1: 0, median: 0, q3: 0, iqr: 0, stdDev: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = sum / sorted.length;
  const { q1, median, q3, iqr } = calcQuartiles(sorted);
  const variance = sorted.reduce((acc, v) => acc + (v - avg) ** 2, 0) / sorted.length;
  return {
    count: sorted.length,
    rawAvg: avg,
    rawStdDev: Math.sqrt(variance),
    avg: round1(avg),
    max: round1(sorted[sorted.length - 1]),
    min: round1(sorted[0]),
    q1,
    median,
    q3,
    iqr,
    stdDev: round1(Math.sqrt(variance)),
    stdDev2: round2(Math.sqrt(variance))
  };
}

function toGradeLevel(rate) {
  if (rate === null || rate === undefined) return '未参考';
  if (rate >= 85) return 'A（优秀 ≥85%）';
  if (rate >= 75) return 'B（良好 75-84%）';
  if (rate >= 60) return 'C（及格 60-74%）';
  return 'D（待夯实 <60%）';
}

function calcZScore(value, mean, stdDev) {
  if (!stdDev || stdDev < 1e-10) return 0;
  return Math.round(((value - mean) / stdDev) * 100) / 100;
}

function getSortedExams({ trendOnly = false, user = currentAuthUser } = {}) {
  const store = getAnalyticsStore();
  return [...store.exams]
    .filter(e => !user || examVisible(e,user))
    .map(e => user ? scopeExam(e,user) : e)
    .filter((e) => (!trendOnly ? true : e.include_in_trend !== false))
    .sort((a, b) => String(a.exam_date).localeCompare(String(b.exam_date)));
}

function getLatestExamId(className='ALL',user=currentAuthUser) {
  const exams = getSortedExams({user}).filter(e=>className==='ALL'||(e.classes||[e.class_name]).includes(className));
  return exams.length ? exams[exams.length - 1].exam_id : null;
}

function listAllClasses(user = null) {
  const all = [...new Set([...(getAnalyticsStore().classes||[]),...listAllStudentsPii().map((s) => s.class_name)])].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return user ? filterAuthorizedClasses(user, all) : all;
}

function getScopedStudents(user = null, classFilter = 'ALL') {
  return listAllStudentsPii().filter((s) => {
    if (user && !canAccessClass(user, s.class_name)) return false;
    if (classFilter && classFilter !== 'ALL' && s.class_name !== classFilter) return false;
    return true;
  });
}

function getScopedSubjects(exam, user = null, className = "ALL") {
  const plan = examClassSubjects(exam);
  const classes = className === 'ALL' ? Object.keys(plan) : [className];
  const subs = Object.keys(exam.subjects || {}).filter(s=>classes.some(c=>Object.hasOwn(plan,c)&&plan[c].includes(s)));
  return user ? filterAuthorizedSubjects(user, subs) : subs;
}

function v44ActualRule(subject,exam,recordFull){
 const full=Number(exam?.subjects?.[subject]||recordFull||getSubjectRule(subject).fullScore);
 const cfg=getSubjectRule(subject,full),base=Number(cfg.fullScore)||full;
 const threshold=score=>preciseRate(Number(score)/base*full);
 return {...cfg,fullScore:full,passScore:threshold(cfg.passScore),excellentScore:threshold(cfg.excellentScore),lowScore:threshold(cfg.lowScore)};
}

// Per-request read-only index. No state or identity data survives request completion.
function studentExamRows(store,examId,studentUid){
  if(!readIndexed)return store.scores.filter(s=>s.exam_id===examId&&s.student_uid===studentUid);
  if(!readScoreIndex){readScoreIndex=new Map();for(const row of store.scores){let students=readScoreIndex.get(row.exam_id);if(!students)readScoreIndex.set(row.exam_id,students=new Map());let rows=students.get(row.student_uid);if(!rows)students.set(row.student_uid,rows=[]);rows.push(row)}}
  return readScoreIndex.get(examId)?.get(studentUid)||[];
}
function getStudentExamSummary(exam, studentUid, user = null) {
  const store = getAnalyticsStore();
  const allowedSubs = new Set(getScopedSubjects(exam, user, getStudentPii(studentUid)?.class_name));
  const student=getStudentPii(studentUid),participating=!!student&&(exam.classes||[exam.class_name]).includes(student.class_name);
  const rows = participating?studentExamRows(store,exam.exam_id,studentUid).filter(s=>allowedSubs.has(s.subject)):[];
  const subjects = {};
  let weightedRateSum = 0;
  let weightSum = 0;
  let totalScore = 0;
  let totalFull = 0;
  let presentSubjects = 0;
  const absentSubjects = [];

  rows.forEach((r) => {
    const rule=v44ActualRule(r.subject,exam,r.full_score);
    const fullScore = rule.fullScore;
    const weight = Number(rule.weight)>0?Number(rule.weight):1.0;
    const valid=r.status==='PRESENT'&&typeof r.score==='number'&&Number.isFinite(r.score)&&Number.isFinite(fullScore)&&fullScore>0&&r.score>=0&&r.score<=fullScore;
    if (!valid) {
      const status=r.status==='PRESENT'?'INVALID':r.status||'ABSENT';
      absentSubjects.push({ subject: r.subject, status });
      subjects[r.subject] = { subject: r.subject, status, score: null, fullScore, rate: null };
    } else {
      const rate = displayRate((r.score / fullScore) * 100);
      totalScore += r.score;
      totalFull += fullScore;
      weightedRateSum += (r.score/fullScore*100) * weight;
      weightSum += weight;
      presentSubjects++;
      subjects[r.subject] = {
        subject: r.subject,
        status: 'PRESENT',
        score: r.score,
        fullScore,
        rate,
        gradeLevel: toGradeLevel(rate),
        passed: r.score >= rule.passScore,
        excellent: r.score >= rule.excellentScore,
        low: r.score < rule.lowScore
      };
    }
  });

  if(participating)for(const subject of allowedSubs)if(!Object.hasOwn(subjects,subject)){absentSubjects.push({subject,status:'MISSING'});subjects[subject]={subject,status:'MISSING',score:null,fullScore:Number(exam.subjects[subject]),rate:null}}
  const exactRate = weightSum > 0 ? preciseRate(weightedRateSum / weightSum) : null;
  return {
    exam_id: exam.exam_id,
    exam_title: exam.title,
    exam_date: exam.exam_date,
    student_uid: studentUid,
    totalScore: round1(totalScore),
    totalFull: round1(totalFull),
    [rawComposite]: exactRate,
    compositeRate: exactRate===null?null:displayRate(exactRate),
    presentSubjects,
    absentSubjects: absentSubjects.map((a) => a.subject),
    absentDetails: absentSubjects,
    subjects
  };
}

function validQuestionRows(examId,{user=null,className='ALL',subject='ALL',studentUid=null}={}){
 const store=getAnalyticsStore(),ex=store.exams.find(e=>e.exam_id===examId);if(!ex||user&&!examVisible(ex,user))return [];
 const classes=new Set(ex.classes||ex.class_names||[ex.class_name]),roster=new Set(getScopedStudents(user,className).filter(st=>classes.has(st.class_name)&&(!studentUid||studentUid===st.student_uid)).map(st=>st.student_uid));
 const subs=new Set(getScopedSubjects(ex,user).filter(sub=>subject==='ALL'||sub===subject));
 const key=x=>[x.student_uid,x.subject].join('\u0000'),records=new Map(),duplicates=new Set();
 for(const r of store.scores||[]){if(r.exam_id!==examId||!roster.has(r.student_uid)||!subs.has(r.subject))continue;const k=key(r);if(records.has(k))duplicates.add(k);
  const full=Number(ex.subjects?.[r.subject]),score=r.score===null||r.score===''?NaN:Number(r.score);
  if(r.status==='PRESENT'&&Number.isFinite(full)&&full>0&&Number.isFinite(score)&&score>=0&&score<=full)records.set(k,{full,score,rows:[],seen:new Set(),invalid:false});
 }
 for(const q of store.questionScores||[]){if(q.exam_id!==examId)continue;const k=key(q),r=records.get(k);if(!r||duplicates.has(k))continue;const full=Number(q.full_score),score=q.score===null||q.score===''?NaN:Number(q.score),no=String(q.question_no||'').trim();
  if(!no||r.seen.has(no)||!Number.isFinite(full)||full<=0||full>r.full||!Number.isFinite(score)||score<0||score>full){r.invalid=true;continue}
  r.seen.add(no);r.rows.push({...q,question_no:no,score,full_score:full});
 }
 const valid=[];for(const [k,r] of records){if(r.invalid||duplicates.has(k))continue;const score=r.rows.reduce((v,q)=>v+q.score,0),full=r.rows.reduce((v,q)=>v+q.full_score,0);
  // Reject contradictory partial or full question rows rather than inferring false mastery.
  if(full-r.full>1e-8||score-r.score>1e-8||(full-score)-(r.full-r.score)>1e-8)continue;
  valid.push(...r.rows)
 }return valid
}

function getSubjectStats(examId, subject, { user = null, className = 'ALL' } = {}) {
  const store = getAnalyticsStore();
  const exam = store.exams.find((e) => e.exam_id === examId);
  if (!exam||!Object.hasOwn(exam.subjects||{},subject)) return null;
  if (user && !canAccessSubject(user, subject)) return null;

  const participating=new Set(Object.entries(examClassSubjects(exam)).filter(([,subs])=>subs.includes(subject)).map(([cls])=>cls));
  const allowedUids = new Set(getScopedStudents(user, className).filter(s=>participating.has(s.class_name)).map((s) => s.student_uid));
  const rows = store.scores.filter(
    (s) => s.exam_id === examId && s.subject === subject && allowedUids.has(s.student_uid)
  );
  const rule=v44ActualRule(subject,exam,rows[0]?.full_score||100);
  const present = rows.filter((r) => r.status==='PRESENT'&&typeof r.score==='number'&&Number.isFinite(r.score)&&r.score>=0&&r.score<=rule.fullScore);
  const presentSet=new Set(present),absent=rows.filter(r=>!presentSet.has(r));
  const values = present.map((r) => Number(r.score));
  const stats = calcStats(values);
  const n = values.length;

  const passCount = values.filter((v) => v >= rule.passScore).length;
  const excellentCount = values.filter((v) => v >= rule.excellentScore).length;
  const lowCount = values.filter((v) => v < rule.lowScore).length;
  const targetRate = store.settings.analysisRules?.targetScoreRate || 80;
  const targetAchievedCount = values.filter((v) => preciseRate(v / rule.fullScore * 100) >= targetRate).length;

  const buckets = [
    { key: 'b0', label: '得分率低于 60%', short: '<60%', minRate: -1, maxRate: 60 },
    { key: 'b1', label: '60% 至不足 70%', short: '60-69%', minRate: 60, maxRate: 70 },
    { key: 'b2', label: '70% 至不足 80%', short: '70-79%', minRate: 70, maxRate: 80 },
    { key: 'b3', label: '80% 至不足 90%', short: '80-89%', minRate: 80, maxRate: 90 },
    { key: 'b4', label: '90% 至不足 100%', short: '90-99%', minRate: 90, maxRate: 100 },
    { key: 'b5', label: `${rule.fullScore}分 (满分)`, short: '满分', minRate: 100, maxRate: 101 }
  ].map((b) => {
    const matched = present.filter((r) => {
      const rate = preciseRate(r.score / rule.fullScore * 100);
      return rate >= b.minRate && rate < b.maxRate;
    });
    return {
      key: b.key,
      label: b.label,
      short: b.short,
      count: matched.length,
      ratio: n ? round1((matched.length / n) * 100) : 0,
      students: matched.map((m) => {
        const p = getStudentPii(m.student_uid);
        return { student_uid: m.student_uid, real_name: p?.real_name || m.student_uid, score: m.score, rate: displayRate((m.score / rule.fullScore) * 100) };
      })
    };
  });

  // Only authentic and mutually consistent question rows from an actually present exam enter statistics.
  const qRows=validQuestionRows(examId,{user,className,subject}),kpMap=new Map(),qTypeMap=new Map();
  for(const q of qRows){
    const topic=q.knowledge_point||'未标注知识点',qt=q.question_type||'未标注题型',kKey=JSON.stringify([qt,topic]);
    let entry=kpMap.get(kKey);if(!entry){entry={knowledgePoint:topic,questionType:qt,questionNos:new Set(),fullScore:q.full_score,totalEarned:0,totalPossible:0,count:0,students:new Map()};kpMap.set(kKey,entry)}
    entry.questionNos.add(q.question_no);entry.totalEarned+=q.score;entry.totalPossible+=q.full_score;entry.count++;
    const st=entry.students.get(q.student_uid)||{score:0,full:0};st.score+=q.score;st.full+=q.full_score;entry.students.set(q.student_uid,st);
    const qtEntry=qTypeMap.get(qt)||{questionType:qt,earned:0,possible:0};qtEntry.earned+=q.score;qtEntry.possible+=q.full_score;qTypeMap.set(qt,qtEntry);
  }
  const knowledgePoints=[...kpMap.values()].map(k=>{
    const masteryRate=k.totalPossible>0?displayRate(k.totalEarned/k.totalPossible*100):0;
    const weak=[...k.students].filter(([,r])=>r.full>0&&r.score/r.full<0.7);
    return {knowledgePoint:k.knowledgePoint,questionType:k.questionType,questionNo:[...k.questionNos].join('、'),fullScore:k.questionNos.size===1?k.fullScore:null,masteryRate,lossRate:preciseRate(100-masteryRate),weakStudents:weak.length,weakStudentUids:weak.map(([uid])=>uid),weakStudentNames:weak.map(([uid])=>getStudentPii(uid)?.real_name).filter(Boolean),sampleCount:k.students.size,recordCount:k.count};
  }).sort((x,y)=>y.lossRate-x.lossRate);

  const questionTypes = [...qTypeMap.values()].map((t) => ({
    questionType: t.questionType,
    masteryRate: t.possible > 0 ? displayRate((t.earned / t.possible) * 100) : 0
  }));

  return {
    examId,
    examTitle: exam.title,
    subject,
    rule,
    presentCount: n,
    absentCount: absent.length,
    absentBreakdown: {
      ABSENT: absent.filter((a) => a.status === 'ABSENT').length,
      EXEMPT: absent.filter((a) => a.status === 'EXEMPT').length,
      NO_SUBMIT: absent.filter((a) => a.status === 'NO_SUBMIT').length
    },
    avg: stats.avg,
    avgRate: n ? displayRate((stats.rawAvg / rule.fullScore) * 100) : 0,
    max: stats.max,
    min: stats.min,
    q1: stats.q1,
    median: stats.median,
    q3: stats.q3,
    iqr: stats.iqr,
    stdDev: stats.stdDev,
    passCount,
    excellentCount,
    lowCount,
    passRate: n ? round1((passCount / n) * 100) : 0,
    excellentRate: n ? round1((excellentCount / n) * 100) : 0,
    lowRate: n ? round1((lowCount / n) * 100) : 0,
    targetScoreRate: targetRate,
    targetAchievedRate: n ? round1((targetAchievedCount / n) * 100) : 0,
    distribution: buckets,
    knowledgePoints,
    questionTypes
  };
}

function getClassAnalysis(examId = null, focusSubject = 'ALL', { user = null, className = 'ALL', trendFilter = 'ALL', termOnly=false } = {}) {
  const store = getAnalyticsStore();
  const exams = getSortedExams({user}).filter(e=>(className==='ALL'||(e.classes||[e.class_name]).includes(className))&&(!termOnly||e.include_in_term_summary!==false));
  if (!exams.length) {
    return { empty: true, message: '暂无考试数据，请先在「成绩管理」中导入成绩表。' };
  }

  const targetExam = examId?exams.find(e=>e.exam_id===examId):exams[exams.length-1];
  if(!targetExam)return {empty:true,message:'所选考试不在当前班级考试范围。'};
  const subjects = getScopedSubjects(targetExam, user, className);
  const authorizedClasses = listAllClasses(user);
  const resolvedClass = className && className !== 'ALL' ? className : (authorizedClasses.length === 1 ? authorizedClasses[0] : 'ALL');
  if (focusSubject && focusSubject!=='ALL' && !subjects.includes(focusSubject)) return {empty:true,message:'当前班级在本次考试中未开考该学科。'};

  const subjectStats = subjects
    .map((sub) => getSubjectStats(targetExam.exam_id, sub, { user, className: resolvedClass }))
    .filter(Boolean);

  const distinctFullScores = [...new Set(subjectStats.map((s) => s.rule.fullScore))];
  const hasMixedFullScores = distinctFullScores.length > 1;

  const scopedStudents = getScopedStudents(user,resolvedClass);
  const participating=new Set(Object.entries(examClassSubjects(targetExam)).filter(([,list])=>list.some(sub=>subjects.includes(sub)&&(!focusSubject||focusSubject==='ALL'||sub===focusSubject))).map(([cls])=>cls));
  const eligibleStudentCount=scopedStudents.filter(p=>participating.has(p.class_name)).length;
  const series = automaticSeries(exams,targetExam);
  const allTrendExams = termOnly ? exams : series;
  const earlier=series.slice(0,-1);

  const studentSummaries = scopedStudents
    .map((p) => {
      const cur = getStudentExamSummary(targetExam, p.student_uid, user);
      const past=earlier.map(e=>getStudentExamSummary(e,p.student_uid,user));
      const prev=previousFor(past,cur,focusSubject);
      const deltaPrev=alignedScores([prev,cur],focusSubject).delta;
      const histRates=alignedScores([...past,cur],focusSubject).rates;
      const histMean=histRates.length?round1(histRates.reduce((a,b)=>a+b,0)/histRates.length):null;
      const deltaHistMean=histMean===null?null:round1(histRates.at(-1)-histMean);
      return { ...p, summary: cur, deltaPrev, deltaHistMean, histMean };
    })
    .filter((s) => s.summary.presentSubjects > 0);

  const compositeRates = studentSummaries.map((s) => s.summary[rawComposite]);
  const totalScoresAllPresent = studentSummaries
    .filter((s) => s.summary.absentSubjects.length === 0 && s.summary.presentSubjects === subjects.length)
    .map((s) => s.summary.totalScore);
  const maxPossibleTotal = subjectStats.reduce((acc, s) => acc + s.rule.fullScore, 0);

  const compositeStats = calcStats(compositeRates);
  if(compositeStats.count)compositeStats.avg=displayRate(compositeStats.rawAvg);
  const totalStats = calcStats(totalScoresAllPresent);
  const totalAbsentRecords = subjectStats.reduce((acc, s) => acc + s.absentCount, 0);
  const targetRate = store.settings.analysisRules?.targetScoreRate || 80;

  const compN = compositeRates.length;
  const compPassRate = compN ? round1((compositeRates.filter((r) => r >= 60).length / compN) * 100) : 0;
  const compExcellentRate = compN ? round1((compositeRates.filter((r) => r >= 85).length / compN) * 100) : 0;
  const compLowRate = compN ? round1((compositeRates.filter((r) => r < 45).length / compN) * 100) : 0;
  const compTargetRate = compN ? round1((compositeRates.filter((r) => r >= targetRate).length / compN) * 100) : 0;

  const activeSubjectStat =
    focusSubject && focusSubject !== 'ALL'
      ? subjectStats.find((s) => s.subject === focusSubject) || null
      : null;

  const overallDistribution = [
    { key: 'b0', short: '<60%', label: '待夯实 (<60%)', min: -1, max: 60 },
    { key: 'b1', short: '60-69%', label: '及格起步 (60-69%)', min: 60, max: 70 },
    { key: 'b2', short: '70-79%', label: '稳步提升 (70-79%)', min: 70, max: 80 },
    { key: 'b3', short: '80-89%', label: '良好区间 (80-89%)', min: 80, max: 90 },
    { key: 'b4', short: '90-99%', label: '优秀冲刺 (90-99%)', min: 90, max: 100 },
    { key: 'b5', short: '100%', label: '满分表现', min: 100, max: 101 }
  ].map((b) => {
    const matched = studentSummaries.filter((s) => s.summary[rawComposite] >= b.min && s.summary[rawComposite] < b.max);
    return {
      key: b.key,
      short: b.short,
      label: b.label,
      count: matched.length,
      ratio: compN ? round1((matched.length / compN) * 100) : 0,
      students: matched.map((m) => ({
        student_uid: m.student_uid,
        real_name: m.real_name,
        score: m.summary.totalScore,
        presentSubjects: m.summary.presentSubjects,
        absentDetails: m.summary.absentDetails,
        rate: m.summary.compositeRate
      }))
    };
  });

  const sortedByRate = subjectStats.filter(s=>s.presentCount>0).sort((a, b) => b.avgRate - a.avgRate);
  const strongestSubjects = sortedByRate.slice(0, 2);
  const weakestSubjects = [...sortedByRate].reverse().slice(0, 2);

  // Multi-exam trend (respecting include_in_trend)
  const samples=new Map();
  const examTrends = allTrendExams.map((ex) => {
    const exSubs = getScopedSubjects(ex, user, resolvedClass);
    const subMap = {};
    exSubs.forEach((s) => {
      const st = getSubjectStats(ex.exam_id, s, { user, className: resolvedClass });
      if(st&&st.presentCount>0)subMap[s]={avg:st.avg,avgRate:st.avgRate,passRate:st.passRate,excellentRate:st.excellentRate,presentCount:st.presentCount};
    });
    const scores=new Map();
    for(const p of scopedStudents){
      const value=getStudentExamSummary(ex,p.student_uid,user);
      if(value.compositeRate!==null)scores.set(p.student_uid,value);
    }
    samples.set(ex.exam_id,scores);
    const exStudRates=Array.from(scores.values(),s=>s[rawComposite]);
    const cStats = calcStats(exStudRates);
    return {
      exam_id: ex.exam_id,
      title: ex.title,
      exam_date: ex.exam_date,
      exam_type: ex.exam_type || '月考',
      avgRate: cStats.count?displayRate(cStats.rawAvg):null,
      hasData:cStats.count>0,presentCount:cStats.count,passRate:cStats.count?round1(exStudRates.filter(x=>x>=60).length/cStats.count*100):null,excellentRate:cStats.count?round1(exStudRates.filter(x=>x>=85).length/cStats.count*100):null,
      stdDevRate: cStats.count?cStats.stdDev:null,
      subjects: subMap
    };
  });

  if(!termOnly)addTrendChanges(examTrends,samples,focusSubject);
  const previousChange=examTrends.find(t=>t.exam_id===targetExam.exam_id)?.comparison;
  const avgRateDelta=previousChange?.delta??null;
  const focused = focusSubject && focusSubject !== 'ALL';
  const selectedRate = row => focused ? subjectRate(row, focusSubject) : row[rawComposite];
  // Average each eligible exam before measuring variation across exams.
  const validTrends = examTrends.filter(t => t.exam_date <= targetExam.exam_date).map(t => {
    const rates = Array.from(samples.get(t.exam_id).values(), selectedRate).filter(r => r !== null);
    return rates.length ? rates.reduce((sum, r) => sum + r, 0) / rates.length : null;
  }).filter(r => r !== null);
  const classStabilityStd = validTrends.length >= 2 ? calcStats(validTrends).stdDev : null;

  // Boxplot summary per subject (normalized %)
  const boxPlots = subjectStats.filter(s=>s.presentCount>0).map((s) => ({
    subject: s.subject,
    min: round1((s.min / s.rule.fullScore) * 100),
    q1: round1((s.q1 / s.rule.fullScore) * 100),
    median: round1((s.median / s.rule.fullScore) * 100),
    q3: round1((s.q3 / s.rule.fullScore) * 100),
    max: round1((s.max / s.rule.fullScore) * 100),
    raw: { min: s.min, q1: s.q1, median: s.median, q3: s.q3, max: s.max, fullScore: s.rule.fullScore }
  }));

  // Heatmap matrix with optional Z-score & Grade conversion
  // Empirical percentile: proportion at or below this value, including ties.
  const ranked = studentSummaries.map(s => ({...s, rate:selectedRate(s.summary)}))
    .filter(s => s.rate !== null).sort((a,b) => b.rate-a.rate);
  const scaleStats = focused ? calcStats(ranked.map(s => s.rate)) : compositeStats;
  const percentiles = new Map();
  ranked.forEach(({rate},i)=>{
    if(!percentiles.has(rate))percentiles.set(rate,round1((ranked.length-i)/ranked.length*100));
  });
  // A list filter must not change the class statistics or the ranking sample.
  const heatmap = ranked.filter(s => trendFilter === 'UP' ? s.deltaPrev > 0 :
    trendFilter === 'DOWN' ? s.deltaPrev < 0 : true).map((s) => ({
      student_uid: s.student_uid,
      real_name: s.real_name,
      student_no: s.student_no,
      class_name: s.class_name,
      compositeRate: displayRate(s.rate),
      zScore: calcZScore(s.rate, scaleStats.rawAvg, scaleStats.rawStdDev),
      percentile: percentiles.get(s.rate),
      gradeLevel: toGradeLevel(s.rate),
      deltaPrev: s.deltaPrev,
      deltaHistMean: s.deltaHistMean,
      cells: (focused ? [focusSubject] : subjects).map((sub) => {
        const sc = s.summary.subjects[sub];
        return {
          subject: sub,
          status: sc ? sc.status : 'NOT_OFFERED',
          score: sc ? sc.score : null,
          rate: sc ? sc.rate : null
        };
      })
    }));

  const selectedStats = activeSubjectStat ? [activeSubjectStat] : subjectStats;
  const allKnowledgePoints = selectedStats.flatMap(st =>
    st.knowledgePoints.map(kp => ({ subject: st.subject, ...kp }))
  ).sort((a,b)=>b.lossRate-a.lossRate);

  // Structured 5-part Chinese class report (Facts / Trends / Phenomena / Suggestions / Limitations)
  const structuredReport = buildStructuredClassReport({
    exam: targetExam,
    resolvedClass,
    activeSubjectStat,
    compN,
    compositeStats,
    totalStats,
    maxPossibleTotal,
    compPassRate,
    compExcellentRate,
    compLowRate,
    compTargetRate,
    targetRate,
    totalAbsentRecords,
    strongestSubjects,
    weakestSubjects,
    avgRateDelta,
    prevExamTitle:previousChange?.previousTitle||null,
    pairedCount: previousChange?.count ?? 0,
    classStabilityStd,
    hasMixedFullScores,
    allKnowledgePoints,
    examCount: validTrends.length
  });

  return {
    empty: false,
    exam: targetExam,
    exams,
    authorizedClasses,
    selectedClass: resolvedClass,
    focusSubject,
    hasMixedFullScores,
    mixedFullScoreNote: hasMixedFullScores
      ? `本考包含不同满分学科（${distinctFullScores.join('分 / ')}分），跨科对比已按得分率(%)折算，跨考对比请结合试卷难度研判。`
      : null,
    scaleConversionRule: `标准分 Z = (个人得分率 - 班级均分率) / 班级标准差；百分位 = ${focused ? focusSubject : "综合"}得分率不高于本人的实考人数占比，同分同百分位；等级：A≥85%、B 75-84%、C 60-74%、D<60%。`,
    eligibleStudentCount,
    overview: activeSubjectStat
      ? {
          mode: 'subject',
          label: activeSubjectStat.subject,
          fullScore: activeSubjectStat.rule.fullScore,
          presentCount: activeSubjectStat.presentCount,
          absentCount: activeSubjectStat.absentCount,
          avg: activeSubjectStat.avg,
          avgRate: activeSubjectStat.avgRate,
          max: activeSubjectStat.max,
          min: activeSubjectStat.min,
          q1: activeSubjectStat.q1,
          median: activeSubjectStat.median,
          q3: activeSubjectStat.q3,
          iqr: activeSubjectStat.iqr,
          stdDev: activeSubjectStat.stdDev,
          passRate: activeSubjectStat.passRate,
          excellentRate: activeSubjectStat.excellentRate,
          lowRate: activeSubjectStat.lowRate,
          targetAchievedRate: activeSubjectStat.targetAchievedRate,
          avgRateDelta
        }
      : {
          mode: 'all',
          label: '全科综合',
          fullScore: maxPossibleTotal,
          presentCount: compN,
          absentCount: totalAbsentRecords,
          totalSampleCount: totalScoresAllPresent.length,
          avg: totalScoresAllPresent.length?totalStats.avg:null,
          avgRate: compositeStats.avg,
          max: totalScoresAllPresent.length?totalStats.max:null,
          min: totalScoresAllPresent.length?totalStats.min:null,
          q1: compositeStats.q1,
          median: compositeStats.median,
          medianTotal: totalScoresAllPresent.length?totalStats.median:null,
          q3: compositeStats.q3,
          iqr: compositeStats.iqr,
          stdDev: totalScoresAllPresent.length?totalStats.stdDev:null,
          stdDevRate: compositeStats.stdDev,
          passRate: compPassRate,
          excellentRate: compExcellentRate,
          lowRate: compLowRate,
          targetAchievedRate: compTargetRate,
          avgRateDelta,
          classStabilityStd
        },
    distribution: activeSubjectStat ? activeSubjectStat.distribution : overallDistribution,
    subjectStats,
    boxPlots,
    strongestSubjects,
    weakestSubjects,
    examTrends,
    heatmap,
    knowledgePoints: allKnowledgePoints,
    structuredReport,
    narrative: [
      `【数据事实】${structuredReport.facts}`,
      `【变化趋势】${structuredReport.trends}`,
      `【可能需关注现象】${structuredReport.phenomena}`,
      `【可执行教学建议】${structuredReport.suggestions}`,
      `【当前分析限制】${structuredReport.limitations}`
    ]
  };
}

function buildStructuredClassReport(ctx) {
  const scopeLabel = ctx.resolvedClass === 'ALL' ? '授权年级汇总' : ctx.resolvedClass;
  const stat = ctx.activeSubjectStat;
  if(!(stat?stat.presentCount:ctx.compN))return {
    facts:'本次没有有效实考成绩，均分、得分率和达标情况暂不统计。',
    trends:'暂无可比成绩。',phenomena:'缺考、免考、未交卷和未录入均不按零分计算。',
    suggestions:'请核对参考情况及补录进度。',limitations:'暂无足够数据评估教学成效。'
  };
  const [firstPoint, secondPoint] = ctx.allKnowledgePoints.filter(k=>k.lossRate>0);

  const facts = stat
    ? `${scopeLabel}「${ctx.exam.title}」${stat.subject}满分 ${stat.rule.fullScore} 分，实考 ${stat.presentCount} 人，另有 ${stat.absentCount} 人缺考或免考，不按 0 分计入统计。平均分为 ${stat.avg} 分，平均得分率为 ${stat.avgRate}%，中位数为 ${stat.median} 分。中间一半学生的成绩在 ${stat.q1} 至 ${stat.q3} 分之间，成绩分散程度（标准差）为 ${stat.stdDev} 分。及格率为 ${stat.passRate}%，优秀率为 ${stat.excellentRate}%，低分率为 ${stat.lowRate}%。本阶段的目标得分率为 ${ctx.targetRate}%，有 ${stat.targetAchievedRate}% 的学生达到这一目标。`
    : `${scopeLabel}「${ctx.exam.title}」共有 ${ctx.compN} 人纳入综合成绩统计。另有 ${ctx.totalAbsentRecords} 人次单科缺考或免考，相应记录已剔除。综合平均得分率为 ${ctx.compositeStats.avg}%，中位数为 ${ctx.compositeStats.median}%，中间一半学生的得分率跨度为 ${ctx.compositeStats.iqr} 个百分点，标准差为 ${ctx.compositeStats.stdDev} 个百分点。综合及格率为 ${ctx.compPassRate}%，优秀率为 ${ctx.compExcellentRate}%，低分率为 ${ctx.compLowRate}%。本阶段的目标得分率为 ${ctx.targetRate}%，有 ${ctx.compTargetRate}% 的学生达到这一目标。`;

  let trends;
  if (ctx.exam.allow_cross_exam_compare === false) {
    trends = '本次考试不与其他考试直接比较，暂不判断成绩的升降。';
  } else if (ctx.examCount < 2 || ctx.avgRateDelta == null) {
    trends = ctx.examCount === 1
      ? '目前只有 1 次考试成绩可供分析，还看不出成绩的变化趋势。'
      : '目前没有可用于前后比较的考试成绩，暂时无法判断变化趋势。';
  } else {
    const change = ctx.avgRateDelta > 0
      ? `提高了 ${ctx.avgRateDelta} 个百分点`
      : ctx.avgRateDelta < 0
        ? `下降了 ${Math.abs(ctx.avgRateDelta)} 个百分点`
        : '持平';

    trends = `与「${ctx.prevExamTitle}」相比，同一批学生（${ctx.pairedCount} 人）${stat?stat.subject:'共同实考科目'}的平均得分率${change}。近 ${ctx.examCount} 次考试的${stat?stat.subject:'综合'}平均得分率标准差为 ${ctx.classStabilityStd} 个百分点。`;
  }

  const formatSubjects = (subjects) =>
    subjects.map((s) => `${s.subject}（${s.avgRate}%）`).join('、');

  const phenomena = [
    !stat && ctx.strongestSubjects[0]?.avgRate > ctx.weakestSubjects[0]?.avgRate
      ? `从本次各科平均得分率看，${formatSubjects(ctx.strongestSubjects.slice(0,1))}相对较高，${formatSubjects(ctx.weakestSubjects.slice(0,1))}相对较低。`
      : '',
    firstPoint
      ? `从小题得分情况看，${firstPoint.subject}「${firstPoint.knowledgePoint}」相关试题的失分率为 ${firstPoint.lossRate}%，有 ${firstPoint.weakStudents} 名学生在这部分的得分率低于 70%。`
      : ctx.allKnowledgePoints.length
        ? '已登记的小题没有失分，未录入的题目不作判断。'
        : '当前范围没有小题得分明细，暂时无法判断知识点掌握情况。'
  ].filter(Boolean).join('');

  let suggestions;
  if (firstPoint) {
    const formatPoint = (point) => `${point.subject}「${point.knowledgePoint}」`;
    const hasSecondPoint = secondPoint?.knowledgePoint &&
      (secondPoint.subject !== firstPoint.subject ||
        secondPoint.knowledgePoint !== firstPoint.knowledgePoint);

    const lessonPlan = hasSecondPoint
      ? `建议下周安排 2 节讲评课，第一节重点讲${formatPoint(firstPoint)}，第二节重点讲${formatPoint(secondPoint)}。每节课先让学生独立订正原题，再选几种有代表性的错法一起分析，最后换一道同类题当堂练习。`
      : `建议下周用 2 节课讲评${formatPoint(firstPoint)}。第一节课先让学生独立订正原题，再结合几份有代表性的答卷，找出容易出错的地方。第二节课换一组同类题让学生独立完成，针对仍然出错的地方再作讲解。`;

    suggestions = `${lessonPlan}课后可参考「教学干预」模块中的 7 类临时分组安排作业。原题仍有困难的学生先练基础题，能独立订正的学生再做变式题。随后安排一次 15 分钟的小测，看看哪些学生还会在同一处出错。`;
  } else if (ctx.allKnowledgePoints.length) {
    suggestions = '已登记的小题均答对，可结合未登记的题目再决定是否需要讲评。';
  } else {
    const weakSubject = stat?.subject || ctx.weakestSubjects[0]?.subject;
    suggestions = `建议先${weakSubject ? `从${weakSubject}试卷入手，` : ''}翻看几份中低分学生的答卷，找出大家失分较多的基础题，看看错法是否相同。可按实际错题情况临时分组，给各组布置几道有针对性的基础题。下次课再换一道同类题，让学生独立完成，检查订正后是否真正掌握。`;
  }

  const limitations = [
    ctx.hasMixedFullScores ? '各科满分不同，比较各科成绩时已统一换算为得分率。' : '',
    ctx.exam.allow_cross_exam_compare === false
      ? '按本次考试的设置，成绩不能直接与其他考试比较。'
      : '不同次考试的试卷难度可能有差别，判断成绩变化时，还要结合教研组对试卷难度的分析。',
    '报告只反映学生在考试中的作答情况，不能仅凭考试成绩判断学生的学习态度、智力水平或心理状态。'
  ].filter(Boolean).join('');

  return { facts, trends, phenomena, suggestions, limitations };
}

function compareClasses(examId, subject, user = null) {
  const classes = listAllClasses(user);
  const resolvedExamId = examId || getLatestExamId();
  const ex=getSortedExams({user}).find(x=>x.exam_id===resolvedExamId);
  const taken=new Set(ex?.classes||[ex?.class_name]);
  const rows = classes.map((cls) => {
    const st = subject && subject !== 'ALL'
      ? getSubjectStats(resolvedExamId, subject, { user, className: cls })
      : getClassAnalysis(resolvedExamId, 'ALL', { user, className: cls }).overview;
    return {
      className: cls, participated:taken.has(cls)&&(!subject||subject==='ALL'||!!examClassSubjects(ex)[cls]?.includes(subject)),
      presentCount: st?.presentCount || 0,
      absentCount: st?.absentCount || 0,
      avg: st?.presentCount ? st.avg : null,
      avgRate: st?.presentCount ? st.avgRate : null,
      median: st?.presentCount ? st.median : null,
      stdDev: st?.presentCount ? st.stdDev : null,
      passRate: st?.presentCount ? st.passRate : null,
      excellentRate: st?.presentCount ? st.excellentRate : null
    };
  });
  return { examId: resolvedExamId, subject: subject || 'ALL', classes: rows };
}

function getStudentProfile(studentUid, examId = null, user = null) {
  const store = getAnalyticsStore();
  const pii = getStudentPii(studentUid);
  if (!pii) return null;
  if (user && !canAccessClass(user, pii.class_name)) return null;

  const exams = getSortedExams({user}).filter(e=>(e.classes||e.class_names||[e.class_name]).includes(pii.class_name));
  if (!exams.length) return {student:pii,exam:null,insufficientData:true,history:[],message:'尚未录入有效考试成绩。'};

  const targetExam = examId?exams.find(e=>e.exam_id===examId):exams[exams.length-1];
  if(!targetExam)return {student:pii,exam:null,insufficientData:true,history:[],message:'所选考试未覆盖该生所在班级。'};
  const history = automaticSeries(exams,targetExam)
    .map((ex) => getStudentExamSummary(ex, studentUid, user))
    .filter((h) => h.presentSubjects > 0);

  const current = history.find((h) => h.exam_id === targetExam.exam_id);
  if (!current) {
    return { student: pii, exam:user?scopeExam(targetExam,user):targetExam, insufficientData:true, history:history.map(h=>({exam_id:h.exam_id,title:h.exam_title,compositeRate:h.compositeRate})), message:'该生在所选考试中暂无有效实考成绩。请核实缺考、免考或遗漏录入。' };
  }

  const prev = previousFor(history,current)||null;
  const aligned=alignedScores(history);
  const histMeanRate=round1(aligned.rates.reduce((n,x)=>n+x,0)/aligned.rates.length);
  const deltaVsHistMean=aligned.rates.length<2?null:round1(aligned.rates.at(-1)-histMeanRate);

  const examSubs = getScopedSubjects(targetExam, user, pii.class_name);
  const classSubStats = {};
  examSubs.forEach((sub) => {
    const st = getSubjectStats(targetExam.exam_id, sub, { user, className: pii.class_name });
    if (st) classSubStats[sub] = st;
  });

  const subjectDetails = examSubs.map((sub) => {
    const curSub = current.subjects[sub];
    const prevSub = previousFor(history,current,sub)?.subjects[sub];
    const clsSt = classSubStats[sub];
    const deltaScore = curSub?.status === 'PRESENT' && prevSub?.status === 'PRESENT' && prevSub.fullScore===curSub.fullScore ? round1(curSub.score - prevSub.score) : null;
    const deltaRate = curSub?.status === 'PRESENT' && prevSub?.status === 'PRESENT' ? displayChange((curSub.score/curSub.fullScore-prevSub.score/prevSub.fullScore)*100) : null;
    return {
      subject: sub,
      status: curSub?.status || 'MISSING',
      score: curSub?.score ?? null,
      fullScore:curSub?.fullScore??v44ActualRule(sub,targetExam).fullScore,
      rate: curSub?.rate ?? null,
      prevScore: prevSub?.status === 'PRESENT' ? prevSub.score : null,
      prevFullScore:prevSub?.fullScore??null,
      deltaScore,
      deltaRate,
      classAvgRate: clsSt?.avgRate ?? null,
      classMedian: clsSt?.median ?? null,
      vsClassRate: curSub?.rate != null && clsSt ? round1(curSub.rate - clsSt.avgRate) : null
    };
  });

  const presentSubDetails = subjectDetails.filter((d) => d.status === 'PRESENT');
  const sortedSubs = [...presentSubDetails].sort((a, b) => b.rate - a.rate);
  // Only describe a relative strength or weakness when there is a real difference.
  const top = sortedSubs[0]?.rate, bottom = sortedSubs.at(-1)?.rate;
  const strongSubjects = sortedSubs.filter(s => top > bottom && s.rate === top);
  const weakSubjects = sortedSubs.filter(s => top > bottom && s.rate === bottom);

  const subRates = presentSubDetails.map((d) => d.rate);
  const balanceStats = calcStats(subRates);
  const balanceSpread = subRates.length >= 2 ? round1(balanceStats.max - balanceStats.min) : 0;
  const balanceLevel =
    subRates.length < 2 ? '单科授权数据（不评均衡度）' : balanceStats.stdDev <= 6 ? '均衡发展' : balanceStats.stdDev <= 12 ? '轻度分化' : '存在明显学科不均衡';

  const histRates = aligned.rates;
  const stability =
    histRates.length < 2
      ? { sufficient: false, stdDev: null, label: '历史考试次数不足（少于2次），暂不评估稳定性' }
      : (() => {
          const stStats = calcStats(histRates);
          return { sufficient: true, stdDev: stStats.stdDev, label: stStats.stdDev <= 4 ? '表现稳定' : stStats.stdDev <= 8 ? '小幅正常波动' : '跨次波动偏大' };
        })();

  const allowedSubSet = {has:sub=>!user||user.allowed_subjects.includes('*')||user.allowed_subjects.includes(sub)};
  const qRows=validQuestionRows(current.exam_id,{user,className:pii.class_name,studentUid}),kp=new Map();
  for(const q of qRows){const questionType=q.question_type||'未标注题型',topic=q.knowledge_point||'未标注知识点',key=JSON.stringify([q.subject,questionType,topic]);
    const r=kp.get(key)||{subject:q.subject,questionType,knowledgePoint:topic,questionNos:[],score:0,fullScore:0};
    r.questionNos.push(q.question_no);r.score+=q.score;r.fullScore+=q.full_score;kp.set(key,r);
  }
  const knowledgeMastery=[...kp.values()].map(r=>({subject:r.subject,questionNo:r.questionNos.join('、'),questionType:r.questionType,knowledgePoint:r.knowledgePoint,score:preciseRate(r.score),fullScore:preciseRate(r.fullScore),masteryRate:displayRate(r.score/r.fullScore*100),lostScore:round1(r.fullScore-r.score)})).sort((x,y)=>x.masteryRate-y.masteryRate);

  const masteredKps = knowledgeMastery.filter((k) => k.masteryRate >= 80);
  const pendingKps = knowledgeMastery.filter((k) => k.masteryRate < 70);

  // Stage goals + automatic achievement check
  const goals = (store.stageGoals || [])
    .filter((g) => g.student_uid === studentUid && (g.subject === 'ALL' ? !user||user.allowed_subjects.includes('*') : allowedSubSet.has(g.subject)))
    .map((g) => {
      const eligible = !g.baseline_date || targetExam.exam_id === g.baseline_exam_id || targetExam.exam_date > g.baseline_date;
      const cur = current.subjects[g.subject];
      const scaled = g.subject !== 'ALL' && Boolean(g.baseline_full && cur?.fullScore && cur.fullScore !== g.baseline_full);
      const rawActual = !eligible ? null
        : g.subject === 'ALL' ? (current[rawComposite] ?? null)
        : (cur?.status === 'PRESENT' && typeof cur.score === 'number'
          ? (scaled ? preciseRate(cur.score / cur.fullScore * g.baseline_full) : preciseRate(cur.score))
          : null);
      const achieved = rawActual !== null && rawActual >= g.target_value;
      let actual = rawActual === null ? null : (g.subject === 'ALL' || scaled ? displayRate(rawActual) : cur.score);
      if (actual !== null && rawActual < g.target_value && actual >= g.target_value) {
        for (let d = 2; d <= 10; d++) {
          const s = Math.round(rawActual * 10 ** d) / 10 ** d;
          if (s < g.target_value) { actual = s; break; }
        }
        if (actual >= g.target_value) actual = rawActual;
      }
      return {
        ...g,
        actual_value: actual,
        actual_score: eligible && cur?.status === 'PRESENT' ? cur.score : null,
        actual_full: cur?.fullScore ?? null,
        achieved,
        comparison_note: actual !== null && scaled ? '按基线满分折算' : ''
      };
    });

  // Linked interventions, communications & growth notes
  const interventions = (store.interventions || []).filter((it) => it.student_uids.includes(studentUid)&&(!user||canViewPersonalItem(user,it)&&canAccessClass(user,it.class_name)&&(user.allowed_subjects.includes('*')||allowedSubSet.has(it.subject)))).map(it=>({...it,student_uids:it.student_uids.filter(uid=>!user||canAccessClass(user,getStudentPii(uid)?.class_name))}));
  const communications = (store.communications || []).filter((c) => c.student_uid === studentUid&&(!user||canAccessClass(user,c.class_name)&&(user.allowed_subjects.includes('*')||allowedSubSet.has(c.subject)&&c.created_by===user.user_id)));
  const growthNotes = sortGrowthNotes((store.studentGrowthNotes || []).filter((g) => g.student_uid === studentUid&&(!user||user.allowed_subjects.includes('*')||g.owner_user_id===user.user_id&&allowedSubSet.has(g.subject))));

  const compositeDelta = alignedScores([prev,current]).delta;
  const highlights = [];
  if (compositeDelta !== null && compositeDelta > 0) {
    highlights.push(`本次综合得分率 ${current.compositeRate}%，共同实考科目较「${prev.exam_title}」提升 +${compositeDelta} 个百分点（与可比考次均值相比  ${deltaVsHistMean >= 0 ? '+' : ''}${deltaVsHistMean} 个百分点）。`);
  }
  if (strongSubjects.length) {
    highlights.push(`本次得分率相对较高的学科：${strongSubjects.map((s) => `${s.subject}（${s.score}/${s.fullScore}，得分率 ${s.rate}%）`).join('、')}。`);
  }
  if (masteredKps.length) {
    highlights.push(`已扎实掌握知识点：${masteredKps.slice(-2).map((k) => `${k.subject}·${k.knowledgePoint}(${k.masteryRate}%)`).join('、')}。`);
  }
  if (!highlights.length) highlights.push('本次实考成绩已记录，可结合答卷核对具体表现。');

  const concerns = [];
  if (current.absentDetails.length) {
    concerns.push(`本次存在特殊参考状态：${current.absentDetails.map((a) => `${a.subject}(${({EXEMPT:'免考',NO_SUBMIT:'未交卷',ABSENT:'缺考',MISSING:'未录入',INVALID:'待核实'})[a.status] || '待核实'})`).join('、')}，均未按0分计入统计。`);
  }
  const droppedSubs = presentSubDetails.filter((d) => d.deltaRate !== null && d.deltaRate <= -7);
  if (droppedSubs.length) {
    concerns.push(`单科较上次明显回落：${droppedSubs.map((d) => `${d.subject} ${d.prevScore}/${d.prevFullScore} → ${d.score}/${d.fullScore}（${d.deltaRate} 个百分点）`).join('、')}。`);
  }
  if (pendingKps.length) {
    concerns.push(`掌握率低于 70% 的知识点有${pendingKps.slice(0,2).map(k=>`${k.subject}·${k.knowledgePoint}（${k.questionNo}，${k.masteryRate}%）`).join('、')}。`);
  }
  if (!concerns.length && weakSubjects.length) {
    concerns.push(`下一阶段可优先在相对偏弱的「${weakSubjects[0].subject}」（得分率 ${weakSubjects[0].rate}%）上争取突破。`);
  }

  if (!concerns.length) concerns.push(presentSubDetails.length < 2
    ? '本次只有一科有效成绩，暂不比较学科强弱。'
    : '本次实考各科得分率相同，暂不区分学科强弱。');
  const primaryWeak = weakSubjects[0];
  const suggestions = [
    primaryWeak
      ? `针对「${primaryWeak.subject}」每天安排 15 分钟错题重做，重点稳住基础与中档得分。`
      : '请结合本次答卷和实际失分情况安排后续练习。',
    pendingKps.length
      ? `优先练习「${pendingKps[0].subject}·${pendingKps[0].knowledgePoint}」（${pendingKps[0].questionType}），先复述思路再完成 3 道变式题。`
      : knowledgeMastery.length ? '已登记的知识点掌握率均达到 70%，可结合答卷复习。'
      : '当前未导入小题知识点明细，建议结合纸质试卷圈出失分题型定向复盘（不虚构具体知识点）。',
    goals.length
      ? `持续跟进已设阶段目标：${goals[0].subject} → ${goals[0].target_value}（${goals[0].comparison_note||"当前"} ${goals[0].actual_value ?? '待测'}，${goals[0].achieved ? '已达成' : '推进中'}）。`
      : `建议为「${primaryWeak?.subject || '综合表现'}」设定下一次月考提升 5% 的阶段小目标。`
  ];

  return {
    student: pii,
    exam: user?scopeExam(targetExam,user):targetExam,
    current,
    prev,
    compositeDelta,
    histMeanRate,
    deltaVsHistMean,
    tier: current.compositeRate >= 85 ? '优势拓展（临时）' : current.compositeRate >= 70 ? '重点提升（临时）' : '基础巩固（临时）',
    history: history.map((h) => ({ exam_id: h.exam_id, title: h.exam_title, exam_date: h.exam_date, totalScore: h.totalScore, totalFull: h.totalFull, compositeRate: h.compositeRate })),
    subjectDetails,
    strongSubjects,
    weakSubjects,
    balance: { stdDev: balanceStats.stdDev, spread: balanceSpread, label: balanceLevel },
    stability,
    knowledgeMastery,
    masteredKps,
    pendingKps,
    hasQuestionData: knowledgeMastery.length > 0,
    goals,
    interventions,
    communications,
    growthNotes,
    highlights,
    concerns,
    suggestions,
    ethicsNotice: '本画像严格基于客观成绩与小题数据生成，不凭分数推断学习态度、智力、心理状态、家庭情况或人格特征；分组仅为临时教学安排。'
  };
}

function listStudentsOverview(examId = null, { user = null, className = 'ALL' } = {}) {
  const exams = getSortedExams({user}).filter(e=>className==='ALL'||(e.classes||[e.class_name]).includes(className));
  const targetExam = examId ? exams.find((e) => e.exam_id === examId) : exams[exams.length - 1];
  if (!targetExam) return getScopedStudents(user,className).map(pii=>({...pii,totalScore:null,totalFull:null,compositeRate:null,deltaRate:null,absentSubjects:[],subjects:[],tier:'暂无成绩',alertBadges:[]}));

  const alerts = computeAlerts(targetExam.exam_id, { user, className }).alerts;
  const alertMap = new Map();
  alerts.forEach((a) => {
    if (a.actionStatus === 'DISMISSED') return;
    if (!a.student_uid) return;
    if (!alertMap.has(a.student_uid)) alertMap.set(a.student_uid, []);
    alertMap.get(a.student_uid).push(a.typeLabel);
  });

  const prior=automaticSeries(exams,targetExam).slice(0,-1);

  return getScopedStudents(user, className).map((pii) => {
    const cur = getStudentExamSummary(targetExam, pii.student_uid, user);
    let prev=null;
    for(let i=prior.length-1;i>=0 && cur.compositeRate!==null;i--){
      if(!(prior[i].classes||[prior[i].class_name]).includes(pii.class_name))continue;
      const candidate=getStudentExamSummary(prior[i],pii.student_uid,user);
      if(candidate.compositeRate!==null&&comparableSummaries(candidate,cur)){prev=candidate;break}
    }
    const deltaRate=alignedScores([prev,cur]).delta;

    return {
      ...pii,
      totalScore: cur.totalScore,
      totalFull: cur.totalFull,
      compositeRate: cur.compositeRate,
      deltaRate,
      absentSubjects: cur.absentSubjects,
      subjects: cur.subjects,
      tier: cur.compositeRate === null ? '无本次记录' : cur.compositeRate >= 85 ? '优势拓展' : cur.compositeRate >= 70 ? '重点提升' : '基础巩固',
      alertBadges: alertMap.get(pii.student_uid) || []
    };
  });
}

function computeAlerts(examId = null, { user = null, className = 'ALL' } = {}) {
  const store = getAnalyticsStore();
  const exams = getSortedExams({user}).filter(e=>className==='ALL'||(e.classes||[e.class_name]).includes(className));
  const empty=()=>({exam:null,thresholds:store.settings.alertThresholds,summary:{total:0,active:0,high:0,medium:0,positive:0},alerts:[]});
  if(!exams.length)return empty();
  const targetExam=examId?exams.find(e=>e.exam_id===examId):exams.at(-1);if(!targetExam)return empty();
  const series=automaticSeries(exams,targetExam),th=store.settings.alertThresholds,muted=new Set(th.muteTypes||[]);
  const participating=new Set(targetExam.classes||[targetExam.class_name]);
  const students=getScopedStudents(user,className).filter(st=>participating.has(st.class_name));
  const scopeId=require('node:crypto').createHash('sha256').update(JSON.stringify([user?.user_id||'system',user?.role_code||'',...(user?.allowed_classes||[]).slice().sort(),null,...(user?.allowed_subjects||[]).slice().sort()])).digest('hex').slice(0,32);
  const expiresAt = localDay(21);

  const currentRates = students
    .map((s) => ({ uid: s.student_uid, rate: getStudentExamSummary(targetExam, s.student_uid, user).compositeRate }))
    .filter((x) => x.rate !== null)
    .sort((a, b) => b.rate - a.rate);
  const top20CutoffRate = currentRates[Math.max(0, Math.floor(currentRates.length * 0.2) - 1)]?.rate ?? 90;

  const alerts = [];
  const pushAlert = (student, type, typeLabel, severity, triggerRule, timeWindow, evidence, attention, measures) => {
    if (muted.has(type)) return;
    const legacyKey=`${targetExam.exam_id}:${student ? student.student_uid : 'CLASS@'+className}:${type}`,key=legacyKey+':'+scopeId;
    // Prior releases had a shared key across subjects and authors. Retain in storage,
    // but never expose the old ambiguous note/status to a restricted account.
    const legacy=user?.role_code==='school_admin'&&store.alertActions[legacyKey]?.updated_by===user.user_id?store.alertActions[legacyKey]:null;
    const savedAction=store.alertActions[key]||legacy||{status:'ACTIVE',note:'',due_date:'',snooze_until:''};
    const todayLocal=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
    const action=savedAction.status==='SNOOZED'&&(!savedAction.snooze_until||savedAction.snooze_until<=todayLocal)?{...savedAction,status:'ACTIVE'}:savedAction;
    alerts.push({
      alertKey: key,
      exam_id: targetExam.exam_id,
      student_uid: student?.student_uid || null,
      real_name: student?.real_name || (className === 'ALL' ? '班级整体' : className),
      class_name: student?.class_name || className,
      student_no: student?.student_no || '',
      type,
      typeLabel,
      severity,
      triggerRule,
      timeWindow,
      expiresAt,
      evidence,
      attention,
      measures,
      actionStatus: action.status,
      actionNote: action.note || '',
      dueDate: action.due_date || '',
      snoozeUntil: action.snooze_until || ''
    });
  };

  students.forEach((student) => {
    let hist = series
      .map((ex) => getStudentExamSummary(ex, student.student_uid, user))
      .filter((h) => h.compositeRate !== null);

    // 长期没有成绩记录
    if (series.length >= 2 && (!hist.length || hist[hist.length - 1].exam_id !== targetExam.exam_id)) {
      pushAlert(
        student, 'missing_recent_records', '长期无成绩记录', 'medium',
        '最近考试缺失全部有效成绩记录',
        `截至 ${targetExam.exam_date}`,
        `该生在「${targetExam.title}」无有效实考记录（历史有效考次 ${hist.length} 次）。`,
        '核实学生是否因病休学、请假或转班漏登，避免学情档案断档。',
        ['核对考务缺考/请假名单，确认是否需补考或更新学籍状态']
      );
      return;
    }

    if (!hist.length) return;
    const cur = hist[hist.length - 1];
    const rawHistory=hist,aligned=alignedScores(hist);
    hist=aligned.rows.map((h,i)=>({...h,compositeRate:aligned.rates[i]}));
    const prev = hist.length >= 2 ? hist[hist.length - 2] : null;
    const timeWin = hist.length >= 2 ? `${hist[0].exam_date} 至 ${cur.exam_date}` : cur.exam_date;

    // 1. 成绩连续下降
    if (hist.length >= th.continuousDropExams + 1) {
      const slice = hist.slice(-(th.continuousDropExams + 1));
      let allDrop = true;
      for (let i = 1; i < slice.length; i++) if (!(slice[i].compositeRate < slice[i - 1].compositeRate)) allDrop = false;
      const totalDrop = preciseRate(slice[0].compositeRate - slice.at(-1).compositeRate);
      if (allDrop && totalDrop >= th.continuousDropRate) {
        pushAlert(
          student, 'continuous_drop', '成绩连续下降', 'high',
          `连续 ${th.continuousDropExams} 次下降且累计降幅 ≥ ${th.continuousDropRate} 个百分点`,
          timeWin,
          `近 ${slice.length} 次综合得分率：${slice.map((x) => `${x.exam_title} ${displayRate(x.compositeRate)}%`).join(' → ')}（累计下降 ${preciseRate(totalDrop)} 个百分点）${slice.at(-1).compositeRate < 60 ? '，且当前已低于及格线' : ''}。`,
          '连续多轮成绩回落，优先排查近期知识章节衔接断层。',
          ['约谈学生对照近两次试卷定位失分板块', '安排基础巩固小组面批', '以客观温和方式与家长同步具体薄弱点']
        );
      }
    }

    // 2. 单科明显波动
    if (prev) {
      Object.values(cur.subjects).forEach((s) => {
        const prev=previousFor(rawHistory,cur,s.subject);
        const ps=prev?.subjects[s.subject];
        if (s.status === 'PRESENT' && ps?.status === 'PRESENT') {
          const dropRate = preciseRate((ps.score/ps.fullScore-s.score/s.fullScore)*100);
          if (dropRate >= th.singleSubjectDropRate) {
            pushAlert(
              student, `subject_drop_${s.subject}`, `单科明显波动（${s.subject}）`, 'high',
              `单科得分率较上次下降 ≥ ${th.singleSubjectDropRate}%`,
              `${prev.exam_date} → ${cur.exam_date}`,
              `${s.subject}由「${prev.exam_title}」${ps.score}/${ps.fullScore}(${ps.rate}%) 降至本次 ${s.score}/${s.fullScore}(${s.rate}%)，下降 ${displayChange(dropRate)} 个百分点。`,
              `聚焦核查「${s.subject}」新学章节理解度或答题时间分配。`,
              [`抽查该生${s.subject}大题失分步骤并安排3道变式巩固`]
            );
          }
        }
      });
    }

    // 3. 学科发展不均衡
    const presSubs = Object.values(cur.subjects).filter((s) => s.status === 'PRESENT');
    if (presSubs.length >= 2) {
      const sorted = [...presSubs].sort((a, b) => b.rate - a.rate);
      const spread = round1(sorted[0].rate - sorted[sorted.length - 1].rate);
      if (spread >= th.imbalanceSpreadRate) {
        pushAlert(
          student, 'subject_imbalance', '学科发展不均衡', 'medium',
          `同次考试最高与最低学科得分率极差 ≥ ${th.imbalanceSpreadRate}%`,
          cur.exam_date,
          `优势科「${sorted[0].subject}」${sorted[0].rate}%，薄弱科「${sorted[sorted.length - 1].subject}」${sorted[sorted.length - 1].rate}%，极差 ${spread}%。`,
          `保护优势学科信心的同时防止「${sorted[sorted.length - 1].subject}」持续拖累。`,
          [`在「${sorted[sorted.length - 1].subject}」先保基础题得分，迁移优势科复盘习惯`]
        );
      }
    }

    // 4. 接近及格线或阶段目标
    const nearSub = presSubs.find((s) => {
      const rule=v44ActualRule(s.subject,targetExam,s.fullScore);
      const passRate = (rule.passScore / s.fullScore) * 100;
      const excRate = (rule.excellentScore / s.fullScore) * 100;
      return Math.abs(s.rate - passRate) <= th.nearPassMarginRate || (excRate - s.rate > 0 && excRate - s.rate <= th.nearExcellentMarginRate);
    });
    if (nearSub) {
      const rule=v44ActualRule(nearSub.subject,targetExam,nearSub.fullScore);
      const nearPass = Math.abs(nearSub.rate - rule.passScore / nearSub.fullScore * 100) <= th.nearPassMarginRate;
      pushAlert(
        student, 'near_threshold', nearPass ? '接近及格线' : '接近阶段目标线', 'medium',
        `距及格线 ±${th.nearPassMarginRate}% 或距优秀线 ≤${th.nearExcellentMarginRate}%`,
        cur.exam_date,
        `${nearSub.subject}得分 ${nearSub.score}/${nearSub.fullScore}，距${nearPass ? `及格线(${rule.passScore})` : `优秀线(${rule.excellentScore})`}仅差 ${Math.abs(nearSub.score - (nearPass ? rule.passScore : rule.excellentScore))} 分。`,
        '属于近期高性价比提分窗口，及时点拨最易跨线建立信心。',
        [`圈出${nearSub.subject}试卷中最易拿回的 5–8 分基础失误题并复测`]
      );
    }

    // 5. 持续进步但易被忽略
    if (hist.length >= 3) {
      const last3 = hist.slice(-3);
      const gain = preciseRate(last3[2].compositeRate - last3[0].compositeRate);
      if (last3[2].compositeRate > last3[1].compositeRate && last3[1].compositeRate > last3[0].compositeRate && gain >= th.quietImproverMinGainRate && cur.compositeRate < top20CutoffRate) {
        pushAlert(
          student, 'quiet_improver', '持续进步（易被忽略）', 'positive',
          `连续进步累计 ≥ ${th.quietImproverMinGainRate}% 且处于中游`,
          timeWin,
          `近三次综合得分率 ${last3.map((x) => displayRate(x.compositeRate) + '%').join(' → ')}（累计提高 ${displayChange(gain)} 个百分点），处于班级中游。`,
          '值得班主任主动点名表扬，强化学习正向循环。',
          ['发送一条基于真实提分数据的肯定微信给家长']
        );
      }
    }

    // 6. 多次表现不稳定
    if (hist.length >= 3) {
      const st = calcStats(hist.map((h) => h.compositeRate));
      if (st.rawStdDev >= th.instabilityStdRate) {
        pushAlert(
          student, 'unstable_performance', '多次表现不稳定', 'medium',
          `近3次以上综合得分率标准差 ≥ ${th.instabilityStdRate}%`,
          timeWin,
          `近 ${hist.length} 次综合得分率为 ${hist.map((h) => displayRate(h.compositeRate) + '%').join(' / ')}，标准差 ${st.stdDev}%。`,
          '起伏偏大通常与答题节奏或知识薄弱点随机暴露有关。',
          ['建立“先保基础、最后10分钟专查计算与漏答”的固定考试流程']
        );
      }
    }
  });

  // 7. 某一知识点集中失分（班级级）
  const allowedSubs = getScopedSubjects(targetExam, user);
  allowedSubs.forEach((sub) => {
    const st = getSubjectStats(targetExam.exam_id, sub, { user, className });
    st?.knowledgePoints?.forEach((kp) => {
      if (kp.lossRate >= (th.kpConcentrationLossRate || 38)) {
        pushAlert(
          null, `kp_loss_${sub}_${kp.knowledgePoint}`, `知识点集中失分（${sub}）`, 'high',
          `班级知识点平均失分率 ≥ ${th.kpConcentrationLossRate || 38}%`,
          targetExam.exam_date,
          `${sub}「${kp.knowledgePoint}」（${kp.questionNo}）班级失分率达 ${kp.lossRate}%，共 ${kp.weakStudents} 人掌握率低于 70%。`,
          '属于全班共性教学短板，需优先安排课堂微专题复盘。',
          [`下周安排 1–2 节「${kp.knowledgePoint}」专项讲评与变式小测`]
        );
      }
    });
  });

  // 8. 教学干预长期未跟进
  (store.interventions || [])
    .filter((it) => it.status === 'ONGOING' && (!user || canViewPersonalItem(user,it)&&canAccessClass(user,it.class_name)&&canAccessSubject(user,it.subject)) && (className==='ALL'||it.class_name===className))
    .forEach((it) => {
      const days = Math.floor((Date.now() - new Date(it.intervention_date).getTime()) / 86400000);
      if (days >= 14) {
        pushAlert(
          null, `intervention_overdue_${it.intervention_id}`, '教学干预待跟进评估', 'medium',
          '进行中的教学干预超过 14 天未更新结果',
          `${it.intervention_date} 至今（${days}天）`,
          `「${it.intervention_type}」（${it.subject || '综合'}，涉及 ${it.student_uids.length} 人）已推进 ${days} 天，尚未标记阶段评估结论。`,
          '建议结合最新测验结果评估干预是否有效，及时调整措施。',
          ['前往「教学干预」查看前后成绩对比并更新跟进备注']
        );
      }
    });

  // 9. 家校沟通任务未完成（高关注学生尚未生成/审核沟通）
  const highAlertUids = [...new Set(alerts.filter((a) => a.severity === 'high' && a.student_uid).map((a) => a.student_uid))];
  const completedCommUids = new Set(
    (store.communications || [])
      .filter((c) => c.exam_id === targetExam.exam_id && ['已审核', '已复制', '已手动发送', '已跟进'].includes(c.workflow_status))
      .map((c) => c.student_uid)
  );
  const pendingCommUids = highAlertUids.filter((uid) => !completedCommUids.has(uid));
  if (pendingCommUids.length) {
    const names = pendingCommUids.slice(0, 4).map((uid) => getStudentPii(uid)?.real_name || uid).join('、');
    pushAlert(
      null, 'pending_parent_comms', '家校沟通待完成', 'medium',
      '高关注预警学生尚未完成沟通审核',
      targetExam.exam_date,
      `本次有 ${pendingCommUids.length} 位重点关注学生（如 ${names}）尚未完成家校沟通审核。`,
      '建议优先为波动较大或连续下降学生生成温和客观的一对一反馈。',
      ['前往「家校沟通」为重点关注的学生逐一拟稿并审核']
    );
  }

  const sevOrder = { high: 0, medium: 1, positive: 2 };
  alerts.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);

  return {
    exam: targetExam,
    thresholds: th,
    summary: {
      total: alerts.length,
      active: alerts.filter((a) => a.actionStatus === 'ACTIVE').length,
      high: alerts.filter((a) => a.severity === 'high').length,
      medium: alerts.filter((a) => a.severity === 'medium').length,
      positive: alerts.filter((a) => a.severity === 'positive').length
    },
    alerts
  };
}


/* V4.4 selected-exam aggregation. Only selected, authorized records enter statistics. */
function getSelectedExamAnalysis(examIds,focusSubject='ALL',{user,className='ALL'}={}){
 const store=getAnalyticsStore(),ids=[...new Set(examIds||[])];
 if(ids.length<2)throw new Error('请至少选择两次考试');
 if(focusSubject!=='ALL'&&!canAccessSubject(user,focusSubject))throw new Error('当前身份无权分析所选学科');
 if(className!=='ALL'&&!canAccessClass(user,className))throw new Error('当前身份无权查看所选班级');
 const auth=new Set(listAllClasses(user)),scopeClasses=className==='ALL'?auth:new Set([className]);
 const exams=getSortedExams().filter(e=>ids.includes(e.exam_id));if(exams.length!==ids.length)throw new Error('选择的考试已删除，请重新选择');
 for(const e of exams){const classes=e.classes?.length?e.classes:[e.class_name];if(!classes.some(c=>scopeClasses.has(c)))throw new Error('所选考试不属于当前班级范围');if(e.allow_cross_exam_compare===false)throw new Error('「'+e.title+'」已关闭跨考对比，请重新选择')}
 const roster=getScopedStudents(user,className),byStudent=new Map(),subjectMap=new Map(),kpMap=new Map(),allObs=[],examRows=[];
 const round=n=>n==null?null:displayRate(n),mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null,ratio=(n,d)=>d?round1(n/d*100):null;
 const target=Number(store.settings.analysisRules?.targetScoreRate)||80;
 const endpoints=new Map(),samples=new Map();
 const qByExam=new Map(),scoreByExam=new Map();for(const id of ids){qByExam.set(id,[]);scoreByExam.set(id,new Map())}
 for(const x of store.scores||[]){const m=scoreByExam.get(x.exam_id);if(m)m.set(x.student_uid+'\u0000'+x.subject,x)}
 for(const q of store.questionScores||[]){const m=qByExam.get(q.exam_id);if(m)m.push(q)}
 for(const exam of exams){
  const scores=new Map();samples.set(exam.exam_id,scores);
  const classes=new Set(exam.classes?.length?exam.classes:[exam.class_name]);
  const authorizedSubs=getScopedSubjects(exam,user,className);
  const subs=focusSubject==='ALL'?authorizedSubs:authorizedSubs.filter(s=>s===focusSubject);
  const plan=examClassSubjects(exam);
  const eligible=roster.filter(s=>classes.has(s.class_name)&&subs.some(sub=>plan[s.class_name]?.includes(sub)));const records=scoreByExam.get(exam.exam_id);
  const obs=[];let missing=0,nonPresent=0,partial=0,invalid=0;
  const validPairs=new Set(),actualFull=[];
  if(!subs.length){examRows.push({examId:exam.exam_id,title:exam.title,date:exam.exam_date,subjects:[],expected:0,valid:0,missing:0,nonPresent:0,partial:0,meanRate:null,passRate:null,excellentRate:null,lowRate:null,targetRate:null,status:'所选学科未开考或不在授权范围',fullScores:[]});continue}
  function subjectRule(sub){const full=Number(exam.subjects[sub]);const cfg=getSubjectRule(sub,full);const configFull=Number(cfg.fullScore)||full;return {full,weight:Number(cfg.weight)>0?Number(cfg.weight):1,pass:Number(cfg.passScore)/configFull*100,excellent:Number(cfg.excellentScore)/configFull*100,low:Number(cfg.lowScore)/configFull*100}}
  const rules=new Map(subs.map(s=>[s,subjectRule(s)]));subs.forEach(s=>actualFull.push(s+' '+rules.get(s).full+'分'));
  for(const st of eligible){
   let rec=byStudent.get(st.student_uid);if(!rec){rec={uid:st.student_uid,name:st.real_name,className:st.class_name,values:{}};byStudent.set(st.student_uid,rec)}
   const valid=[],statuses=[];
   const scheduled=subs.filter(sub=>plan[st.class_name].includes(sub));
   for(const sub of scheduled){
    const r=records.get(st.student_uid+'\u0000'+sub),rule=rules.get(sub),score=r?.score==null||r?.score===''?null:Number(r.score);
    let agg=subjectMap.get(sub);if(!agg){agg={subject:sub,fulls:new Set(),valid:0,missing:0,nonPresent:0,invalid:0,values:[],passed:0,excellent:0,low:0};subjectMap.set(sub,agg)}agg.fulls.add(rule.full);
    if(!r){agg.missing++;statuses.push('missing');continue}
    if(r.status!=='PRESENT'){agg.nonPresent++;statuses.push(r.status);continue}
    if(score==null||!Number.isFinite(score)||!Number.isFinite(rule.full)||rule.full<=0||score<0||score>rule.full){agg.invalid++;statuses.push('invalid');continue}
    const rate=preciseRate(score/rule.full*100);agg.valid++;agg.values.push(rate);agg.passed+=+(rate+1e-9>=rule.pass);agg.excellent+=+(rate+1e-9>=rule.excellent);agg.low+=+(rate+1e-9<rule.low);validPairs.add(st.student_uid+'\u0000'+sub);
    valid.push({rate,rule,score,sub});statuses.push('valid')
   }
   if(!valid.length){const status=statuses.includes('invalid')?'成绩待核实':statuses.some(x=>x!=='missing')?'缺考 / 免考 / 未交卷':'未录入';if(status==='成绩待核实')invalid++;else if(status==='未录入')missing++;else nonPresent++;rec.values[exam.exam_id]={rate:null,status};continue}
   if(valid.length<scheduled.length)partial++;
   const rate=preciseRate(focusSubject==='ALL'?valid.reduce((n,x)=>n+x.rate*x.rule.weight,0)/valid.reduce((n,x)=>n+x.rule.weight,0):valid[0].rate);
   const rule=focusSubject==='ALL'?{pass:60,excellent:85,low:45}:valid[0].rule;
   const entry={uid:st.student_uid,name:st.real_name,className:st.class_name,examId:exam.exam_id,examTitle:exam.title,rate,passed:rate+1e-9>=rule.pass,excellent:rate+1e-9>=rule.excellent,low:rate+1e-9<rule.low,target:rate+1e-9>=target};
   const snapshot={exam_date:exam.exam_date,subjects:Object.fromEntries(valid.map(v=>[v.sub,{score:v.score,fullScore:v.rule.full,status:'PRESENT'}]))};
   scores.set(st.student_uid,snapshot);
   const first=endpoints.get(st.student_uid)?.[0]||snapshot;
   endpoints.set(st.student_uid,[first,snapshot]);
   obs.push(entry);allObs.push(entry);rec.values[exam.exam_id]={[rawComposite]:rate,rate:round(rate),status:valid.length<scheduled.length?'部分科目实考':'实考',raw:focusSubject==='ALL'?null:valid[0].score,full:focusSubject==='ALL'?null:valid[0].rule.full}
  }
  for(const q of validQuestionRows(exam.exam_id,{user,className,subject:focusSubject})){
   if(!validPairs.has(q.student_uid+'\u0000'+q.subject))continue;const full=Number(q.full_score),score=q.score==null||q.score===''?null:Number(q.score);if(!Number.isFinite(full)||full<=0||score==null||!Number.isFinite(score)||score<0||score>full)continue;
   const type=q.question_type||'未标注题型',topic=q.knowledge_point||'未标注知识点',key=[q.subject,type,topic].join('\u0000');
   let k=kpMap.get(key);if(!k){k={subject:q.subject,type,topic,score:0,full:0,items:0,exams:new Set(),students:new Map()};kpMap.set(key,k)}
   k.score+=score;k.full+=full;k.items++;k.exams.add(exam.exam_id);const st=k.students.get(q.student_uid)||{score:0,full:0};st.score+=score;st.full+=full;k.students.set(q.student_uid,st)
  }
  const n=obs.length;examRows.push({examId:exam.exam_id,title:exam.title,date:exam.exam_date,subjects:subs,fullScores:actualFull,expected:eligible.length,valid:n,missing,nonPresent,invalid,partial,meanRate:round(mean(obs.map(x=>x.rate))),passRate:ratio(obs.filter(x=>x.passed).length,n),excellentRate:ratio(obs.filter(x=>x.excellent).length,n),lowRate:ratio(obs.filter(x=>x.low).length,n),targetRate:ratio(obs.filter(x=>x.target).length,n),status:n?'有效成绩':'暂无有效成绩'})
 }
 const n=allObs.length;
 const overall={examCount:exams.length,validExamCount:examRows.filter(x=>x.valid>0).length,valid:n,uniqueValid:new Set(allObs.map(x=>x.uid)).size,expected:examRows.reduce((n,x)=>n+x.expected,0),missing:examRows.reduce((n,x)=>n+x.missing,0),nonPresent:examRows.reduce((n,x)=>n+x.nonPresent,0),invalid:examRows.reduce((n,x)=>n+(x.invalid||0),0),partial:examRows.reduce((n,x)=>n+x.partial,0),meanRate:round(mean(allObs.map(x=>x.rate))),passRate:ratio(allObs.filter(x=>x.passed).length,n),excellentRate:ratio(allObs.filter(x=>x.excellent).length,n),lowRate:ratio(allObs.filter(x=>x.low).length,n),targetRate:ratio(allObs.filter(x=>x.target).length,n),target};
 const distribution=[['低于60%',0,60],['60–69%',60,70],['70–79%',70,80],['80–89%',80,90],['90–99%',90,100],['满分',100,101]].map(([label,min,max])=>{const records=allObs.filter(r=>r.rate>=min&&r.rate<max).map(r=>({uid:r.uid,name:r.name,className:r.className,examId:r.examId,examTitle:r.examTitle,rate:round(r.rate)}));const count=records.length;return {label,count,ratio:ratio(count,n),records}});
 const subjects=[...subjectMap.values()].map(x=>({subject:x.subject,fullScores:[...x.fulls].sort((a,b)=>a-b),valid:x.valid,missing:x.missing,nonPresent:x.nonPresent,invalid:x.invalid,meanRate:round(mean(x.values)),passRate:ratio(x.passed,x.valid),excellentRate:ratio(x.excellent,x.valid),lowRate:ratio(x.low,x.valid)}));
 const knowledge=[...kpMap.values()].map(k=>({subject:k.subject,type:k.type,topic:k.topic,items:k.items,examCount:k.exams.size,lossRate:preciseRate(100-displayRate(k.score/k.full*100)),weakStudents:[...k.students.values()].filter(x=>x.full>0&&x.score/x.full<.7).length})).sort((a,b)=>b.lossRate-a.lossRate);
 const students=[...byStudent.values()].map(r=>{const vals=exams.map(e=>{const v=r.values[e.exam_id];return v?{...v,examId:e.exam_id}:{examId:e.exam_id,rate:null,status:'该次未开考 / 不属参考班级'}});const valid=vals.filter(x=>x.rate!=null);return {...r,values:vals,valid:valid.length,meanRate:round(mean(valid.map(x=>x[rawComposite]))),delta:valid.length>1?alignedScores(endpoints.get(r.uid),focusSubject).delta:null}}).sort((a,b)=>b.valid-a.valid||((b.meanRate??-1)-(a.meanRate??-1)));
 addTrendChanges(examRows,samples,focusSubject);
 const validRows=examRows.filter(e=>e.valid>0);
 overall.comparison=validRows.length>1?pairedChange(samples.get(validRows[0].examId),samples.get(validRows.at(-1).examId),focusSubject):null;
 return {examRows,overall,distribution,subjects,knowledge,students,examIds:exams.map(e=>e.exam_id),subject:focusSubject,className,method:'按各场实际满分折算得分率；同一学生每次有效参考计1人次；全科按已实考授权科目权重汇总。图表比较上一次可比场次，班级报告比较首末有效场次，个人变化比较本人首末有效场次。只比较不同日期的共同实考科目，同日各场不合并。缺考、免考、未录入和异常不计0分。'}
}


Object.assign(exports, { alignedScores, displayRate, displayChange, preciseRate, round1, round2, calcQuartiles, calcStats, toGradeLevel, calcZScore, getSortedExams, getLatestExamId, listAllClasses, getStudentExamSummary, validQuestionRows, getSubjectStats, getClassAnalysis, getSelectedExamAnalysis, compareClasses, getStudentProfile, listStudentsOverview, computeAlerts });
});


__def("server/services/interventionService.js", function(exports, __req) {
const { appendAuditLog, getAnalyticsStore, getStudentPii, persist } = __req("server/db/store.js");
const { computeAlerts, getClassAnalysis, getLatestExamId, getSortedExams, getStudentExamSummary, getSubjectStats, listStudentsOverview, alignedScores, displayRate, displayChange, preciseRate, round1, round2 } = __req("server/services/analyticsEngine.js");
const { assertClassAccess, canAccessClass, canAccessSubject } = __req("server/services/rbac.js");
/**
 * 动态生成 7 类临时教学分组（严格附有效期与退出条件，禁止作为永久标签）
 */
function buildTemporaryGroups(examId = null, { user = null, className = 'ALL' } = {}) {
  const resolvedExamId = examId || getLatestExamId(className,user);
  const exams = getSortedExams({user}).filter(e=>className==='ALL'||(e.classes||[e.class_name]).includes(className));
  const targetExam = exams.find((e) => e.exam_id === resolvedExamId);
  if (!targetExam) return { exam: null, groups: [], strategies: [] };

  const students = listStudentsOverview(resolvedExamId, { user, className }).filter((s) => s.compositeRate !== null);
  const alertsData = computeAlerts(resolvedExamId, { user, className });
  const analysis = getClassAnalysis(resolvedExamId, 'ALL', { user, className });
  const expiresAt = localDay(21);

  const pickByAlert = (pred) => {
    const uids = [...new Set(alertsData.alerts.filter(pred).map((a) => a.student_uid).filter(Boolean))];
    return students.filter((s) => uids.includes(s.student_uid));
  };

  const weakSub = analysis.weakestSubjects?.[0]?.subject || null;
  const weakSubStat = weakSub ? getSubjectStats(resolvedExamId, weakSub, { user, className }) : null;
  const hasWeakSubData = Boolean(weakSub && weakSubStat && weakSubStat.presentCount > 0);
  const weakSubFull = hasWeakSubData ? Number(weakSubStat.rule?.fullScore) : null;
  const weakSubPass = hasWeakSubData && Number.isFinite(Number(weakSubStat.rule?.passScore)) ? Number(weakSubStat.rule.passScore) : null;
  const weakSubEntry = hasWeakSubData ? Math.min(weakSubFull, round2(weakSubPass + weakSubFull * 0.06)) : null;
  const weakSubExit = hasWeakSubData ? Math.min(weakSubFull, round2(weakSubPass + weakSubFull * 0.08)) : null;
  const weakSubGainLow = hasWeakSubData ? round2(weakSubFull * 0.06) : null;
  const weakSubGainHigh = hasWeakSubData ? round2(weakSubFull * 0.1) : null;
  const singleSubStudents = hasWeakSubData
    ? students.filter((s) => {
        const sc = s.subjects?.[weakSub];
        return sc && sc.status === 'PRESENT' && sc.score < weakSubEntry;
      })
    : [];

  const hasItems = analysis.knowledgePoints.length>0;
  const topKp = analysis.knowledgePoints.find(k=>k.lossRate>0 && k.weakStudents>0) || null;
  const noGroup = hasItems ? '已登记小题中没有掌握率低于 70% 的学生。' : '尚未录入小题得分。';
  const kpStudents = topKp
    ? students.filter((s) => (topKp.weakStudentUids || []).includes(s.student_uid))
    : [];

  const groups = [
    {
      id: 'grp_foundation',
      name: '基础巩固组',
      rule: '本次综合得分率 < 70%',
      evidence: `基于「${targetExam.title}」综合得分率按实际成绩统计`,
      expiresAt,
      students: students.filter((s) => s.compositeRate < 70).map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: `${s.compositeRate}%` })),
      goal: '下一次检测稳住基础题得分，争取综合得分率提升 5%–8% 或跨过及格线',
      measures: ['作业减量提质：删去高难度压轴题，集中练习核心概念与基础计算', '每周安排 1 次 15 分钟错题面批，确保当天错题当天清'],
      exitCriteria: '下次单元测或月考综合得分率达到 72% 以上自动转入重点提升组'
    },
    {
      id: 'grp_boost',
      name: '重点提升组',
      rule: '本次综合得分率 70%–84.9%',
      evidence: `中坚提分群体，具备向优秀段（≥85%）突破的明确空间`,
      expiresAt,
      students: students.filter((s) => s.compositeRate >= 70 && s.compositeRate < 85).map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: `${s.compositeRate}%` })),
      goal: '提升中档综合题准确率与答题速度，逐步缩小与优秀线差距',
      measures: ['每晚增加 2 道中档变式训练并强化规范步骤书写', '课堂提问优先邀请讲解中档题解题切入点'],
      exitCriteria: '连续两次综合得分率 ≥ 85% 自动转入优势拓展组'
    },
    {
      id: 'grp_extension',
      name: '优势拓展组',
      rule: '本次综合得分率 ≥ 85%',
      evidence: `基础与中档掌握扎实，具备综合迁移与压轴探究条件`,
      expiresAt,
      students: students.filter((s) => s.compositeRate >= 85).map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: `${s.compositeRate}%` })),
      goal: '保持基础零失误，攻克综合压轴与分类讨论边界问题',
      measures: ['免做部分机械基础题，替换为每周 2 道高思维综合探究题', '鼓励担任错题微讲师，以讲代练巩固高阶思路'],
      exitCriteria: '每次考试后重新检查最新成绩，不固化优生身份'
    },
    {
      id: 'grp_progress',
      name: '进步关注组',
      rule: '近 2–3 次考试持续进步或单次提分 ≥ 4%',
      evidence: `来自纵向历史对比与「持续进步易被忽略」规则`,
      expiresAt,
      students: pickByAlert((a) => a.type === 'quiet_improver').concat(
        students.filter((s) => s.deltaRate !== null && s.deltaRate >= 4)
      ).filter((v, i, arr) => arr.findIndex((x) => x.student_uid === v.student_uid) === i)
        .map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: `${s.deltaRate >= 0 ? '+' : ''}${s.deltaRate ?? 0} 个百分点` })),
      goal: '及时巩固上升势头，通过具体正向反馈放大内驱力',
      measures: ['课间单独表扬具体提分板块，并向家长发送事实型进步表扬微信', '引导学生总结本次行之有效的复习方法并延续执行'],
      exitCriteria: '完成正向反馈且下次成绩保持稳定即可移出关注列表'
    },
    {
      id: 'grp_fluctuate',
      name: '成绩波动组',
      rule: '触发「成绩连续下降」「单科明显波动」或「多次表现不稳定」',
      evidence: `来自多期标准差与环比降幅规则引擎`,
      expiresAt,
      students: pickByAlert((a) => a.type === 'continuous_drop' || a.type === 'unstable_performance' || a.type.startsWith('subject_drop_'))
        .map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: `${s.compositeRate}%` })),
      goal: '定位波动根源（知识断层或答题节奏），在下一次测验中收窄起伏幅度',
      measures: ['师生共同对照近两份试卷统计“概念错 / 计算错 / 时间不够”比例', '固定“先做稳拿题、末10分钟复核”的考场检查清单'],
      exitCriteria: '连续两次成绩波动幅度收窄至 5% 以内自动退出本组'
    },
    {
      id: 'grp_single_sub',
      name: hasWeakSubData ? `单科辅导组（${weakSub}）` : '单科辅导组（暂无有效单科数据）',
      rule: hasWeakSubData ? `班级相对薄弱科「${weakSub}」得分低于 ${weakSubEntry} 分` : '当前考试暂无有效单科实考成绩',
      evidence: hasWeakSubData ? `「${weakSub}」当前班级平均得分率 ${weakSubStat?.avgRate ?? '—'}%` : '尚未录入有效实考成绩，暂不筛选单科辅导对象。',
      expiresAt,
      students: singleSubStudents.map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: `${s.subjects[weakSub].score}分` })),
      goal: hasWeakSubData ? `缩小「${weakSub}」与班级均分差距，下月至少提升 ${weakSubGainLow}–${weakSubGainHigh} 分` : '待录入有效实考成绩后再设定单科提分目标',
      measures: hasWeakSubData
        ? [`每周二、四课后开展 15 分钟「${weakSub}」基础例题过关抽查`, '与任课教师共享薄弱生清单，避免多科作业叠加造成负担']
        : ['先在成绩管理中录入有效实考成绩，再按实际薄弱学科安排针对性辅导'],
      exitCriteria: hasWeakSubData ? `下次「${weakSub}」得分稳定达到 ${weakSubExit} 分自动结组` : '待录入有效实考成绩后按实际学科分数线自动评估'
    },
    {
      id: 'grp_kp',
      name: topKp ? `知识点补强组（${topKp.subject}·${topKp.knowledgePoint}）` : '知识点补强组（暂无符合条件的学生）',
      rule: topKp ? `「${topKp.subject}·${topKp.knowledgePoint}」小题掌握率 < 70%` : noGroup,
      evidence: topKp ? `该知识点班级失分率达 ${topKp.lossRate}%（${topKp.questionNo}）` : noGroup,
      expiresAt,
      students: kpStudents.map((s) => ({ student_uid: s.student_uid, student_no:s.student_no, real_name: s.real_name, metric: '待巩固' })),
      goal: topKp ? `将「${topKp.knowledgePoint}」小组平均掌握率提升至 80% 以上` : '有符合条件的学生后再设定目标',
      measures: topKp
        ? [`围绕「${topKp.knowledgePoint}」印发 1 页共 4 题的阶梯微练习（2基础+2变式）`, '5 天后利用课前 8 分钟随堂复测验收']
        : [hasItems?'可继续跟踪后续小题表现。':'可在成绩管理中补录小题得分。'],
      exitCriteria: '随堂复测该知识点正确率 ≥ 80% 即完成补强'
    }
  ];

  // 8 actionable, low-cost teaching strategies
  const strategies = [
    { category: '分层教学建议', text: `课堂前 25 分钟讲清共性基础与核心通法，后 15 分钟按 A/B/C 临时分组布置分层任务单，避免“吃不饱”或“跟不上”。` },
    { category: '小组辅导建议', text: `优先针对「基础巩固组(${groups[0].students.length}人)」和「单科辅导组(${groups[5].students.length}人)」开展每周 2 次、每次不超过 15 分钟的微面批。` },
    { category: '一周教学调整建议', text: hasWeakSubData ? `下周压缩 1 节新课进度，专门用于「${targetExam.title}」错因归类讲评与「${weakSub}」基础题回炉。` : `下周结合「${targetExam.title}」已确认的真实学习情况安排基础题复盘与讲评。` },
    { category: '阶段复习建议', text: '采用“高频失分知识点微专题 → 错题重做 → 限时综合套卷”三步走，避免无差别整卷重复刷题。' },
    { category: '课堂提问建议', text: '基础回顾题优先请基础巩固组和进步关注组作答并及时肯定；变式拓展提问交由重点提升与优势拓展组。' },
    { category: '作业分层建议', text: '全班作业设为“必做基础 6 题（约15分钟）+ 选做提升 2 题”，严控总量防止增加师生批改负担。' },
    { category: '知识点补救建议', text: topKp ? `围绕「${topKp.knowledgePoint}」（失分率 ${topKp.lossRate}%）录制或整理 3 分钟解题口诀卡，配 3 道同类变式题限时过关。` : '结合纸质卷面高频错题整理 1 页纸复盘清单，次周小测检验。' },
    { category: '下一次测评建议', text: '在下次单元小测中保留 30% 本次高频失分点的同源变式题，导入系统后直接对比「教学干预前后效果」。' }
  ];

  return { exam: targetExam, expiresAt, groups, strategies };
}

/**
 * 评估每条教学干预在后续考试中的真实前后变化
 */
function listInterventionsWithEffect({ user = null, className = 'ALL' } = {}) {
  const store = getAnalyticsStore();
  const exams = getSortedExams({user});

  return (store.interventions || [])
    .filter((it) => (!user || canViewPersonalItem(user,it)&&canAccessClass(user, it.class_name)&&canAccessSubject(user,it.subject)) && (className === 'ALL' || it.class_name === className) && (!user || user.allowed_subjects.includes('*')||user.allowed_subjects.includes(it.subject)))
    .map((it) => {
      const baseExam = exams.find((e) => e.exam_id === it.baseline_exam_id);
      const baseIdx = exams.findIndex((e) => e.exam_id === it.baseline_exam_id);
      const afterExam = baseIdx<0||baseExam.allow_cross_exam_compare===false ? null : exams.slice(baseIdx+1).reverse().find(e=>
        e.allow_cross_exam_compare!==false&&e.include_in_trend!==false&&e.exam_date>(it.intervention_date||baseExam.exam_date)&&e.exam_date>baseExam.exam_date&&(e.classes||[e.class_name]).includes(it.class_name) && it.student_uids.some(uid=>{
          if(getStudentPii(uid)?.class_name!==it.class_name)return false;
          const summary=getStudentExamSummary(e,uid,user);
          if(!it.subject||it.subject==="ALL")return comparableSummaries(getStudentExamSummary(baseExam,uid,user),summary);
          return Number.isFinite(it.subject && it.subject!=='ALL'?summary.subjects[it.subject]?.rate:summary.compositeRate);
        })) || null;

      const rawDeltas = [];
      const studentEffects = it.student_uids.filter(uid=>!user||canAccessClass(user,getStudentPii(uid)?.class_name)).map((uid) => {
        const pii = getStudentPii(uid);
        const beforeSum = baseExam ? getStudentExamSummary(baseExam, uid, user) : null;
        const afterSum = afterExam ? getStudentExamSummary(afterExam, uid, user) : null;

        const pickVal = (sum) => {
          if (!sum) return null;
          if (it.subject && it.subject !== 'ALL') return sum.subjects?.[it.subject]?.rate ?? null;
          return sum.compositeRate;
        };
        const comparison=alignedScores([beforeSum,afterSum],it.subject);
        let beforeRate=comparison.rawDelta===null?pickVal(beforeSum):displayRate(comparison.rates[0]);
        let afterRate=comparison.rawDelta===null?null:displayRate(comparison.rates[1]);
        if(comparison.rawDelta!==null && comparison.rawDelta!==0 && (beforeRate===afterRate || Math.abs(comparison.rawDelta)<0.1)){
          for(let d=4;d<=6;d++){
            const scale=10**d,b=Math.round(comparison.rates[0]*scale)/scale,a=Math.round(comparison.rates[1]*scale)/scale;
            if(b!==a){beforeRate=b;afterRate=a;break}
          }
        }
        const deltaRate=comparison.delta;
        if (comparison.rawDelta !== null) rawDeltas.push(comparison.rawDelta);
        return {
          student_uid: uid,
          real_name: pii?.real_name || uid,
          beforeRate,
          afterRate,
          comparedSubjects: comparison.rawDelta===null?[]:comparison.subjects,
          deltaRate
        };
      });

      const rawAvgDelta = rawDeltas.length ? preciseRate(rawDeltas.reduce((a, b) => a + b, 0) / rawDeltas.length) : null;
      const avgDelta = rawAvgDelta === null ? null : displayChange(rawAvgDelta);

      return {
        ...it,
        baselineExamTitle: baseExam?.title || it.baseline_exam_id,
        afterExamTitle: afterExam?.title || null,
        studentEffects,
        effectSummary: afterExam && rawAvgDelta !== null
          ? {
              hasFollowUpExam: true,
              avgDeltaRate: avgDelta,
              improvedCount: rawDeltas.filter((d) => d > 0).length,
              totalEvaluated: rawDeltas.length,
              verdict: rawAvgDelta >= 3 ? '效果显著（建议继续巩固）' : rawAvgDelta > 0 ? '稳步向好（可微调延续）' : '暂未明显改善（建议调整辅导方式）'
            }
          : {
              hasFollowUpExam: false,
              avgDeltaRate: null,
              verdict: baseExam?.allow_cross_exam_compare===false?'基线考试已关闭跨考对比，暂不评估。':'尚无干预后的可比考试数据，待符合条件的成绩录入后再评估。'
            }
      };
    });
}

function createIntervention(payload, user = null) {
  const store = getAnalyticsStore();
  const className = payload.class_name || '';
  if (user) assertClassAccess(user, className, 'CREATE_INTERVENTION');

  const record = {
    intervention_id: `int_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    class_name: className,
    baseline_exam_id: payload.baseline_exam_id || getLatestExamId(),
    intervention_date: payload.intervention_date || localDay(),
    intervention_type: String(payload.intervention_type || '小组辅导').trim(),
    subject: payload.subject || 'ALL',
    student_uids: Array.isArray(payload.student_uids) ? payload.student_uids : [],
    measures: String(payload.measures || '').trim(),
    expected_goal: String(payload.expected_goal || '').trim(),
    teacher_note: String(payload.teacher_note || '').trim(),
    status: 'ONGOING',
    created_by: user?.user_id || 'system',
    created_at: new Date().toISOString()
  };
  if (!record.student_uids.length) throw new Error('请至少选择 1 位参与教学干预的学生');
  if (!record.measures) throw new Error('请填写具体采取的教学干预措施');

  store.interventions.unshift(record);
  appendAuditLog({
    user,
    action: 'INTERVENTION_CREATE',
    resource: record.intervention_id,
    detail: `新增教学干预「${record.intervention_type}」（${record.class_name}，涉及 ${record.student_uids.length} 人）`
  });
  persist();
  return record;
}

function updateIntervention(id, patch, user = null) {
  const store = getAnalyticsStore();
  const item = store.interventions.find((i) => i.intervention_id === id);
  if (!item) throw new Error('未找到对应教学干预记录');
  if (user) assertClassAccess(user, item.class_name, 'UPDATE_INTERVENTION');
  if (typeof patch.status === 'string') item.status = patch.status;
  if (typeof patch.teacher_note === 'string') item.teacher_note = patch.teacher_note;
  if (typeof patch.measures === 'string') item.measures = patch.measures;
  if (typeof patch.expected_goal === 'string') item.expected_goal = patch.expected_goal;
  persist();
  return item;
}

Object.assign(exports, { buildTemporaryGroups, listInterventionsWithEffect, createIntervention, updateIntervention });
});


__def("server/services/commGenerator.js", function(exports, __req) {
const { appendAuditLog, getAnalyticsStore, listAllStudentsPii, persist } = __req("server/db/store.js");
const { getClassAnalysis, getLatestExamId, getStudentProfile } = __req("server/services/analyticsEngine.js");
const { auditCommunicationText } = __req("server/services/contentAuditor.js");
const { buildTemporaryGroups } = __req("server/services/interventionService.js");
const { callExternalLlm } = __req("server/services/llmClient.js");
const { assertClassAccess, assertStudentAccess, canAccessClass } = __req("server/services/rbac.js");
const SCENARIOS = [
  { id: 'post_exam', label: '考试后成绩反馈', scope: 'student' },
  { id: 'praise_progress', label: '学生成绩进步表扬', scope: 'student' },
  { id: 'after_decline', label: '成绩下降后的沟通', scope: 'student' },
  { id: 'weak_subject', label: '单科薄弱情况反馈', scope: 'student' },
  { id: 'one_on_one', label: '一对一家长沟通话术', scope: 'student' },
  { id: 'phone_outline', label: '电话沟通提纲', scope: 'student' },
  { id: 'stage_feedback', label: '阶段性学习情况反馈', scope: 'student' },
  { id: 'goal_alignment', label: '学习目标沟通', scope: 'student' },
  { id: 'intervention_feedback', label: '教学干预后的阶段反馈', scope: 'student' },
  { id: 'milestone_encourage', label: '阶段性进步后的鼓励', scope: 'student' },
  { id: 'parent_action_guide', label: '家长配合事项说明', scope: 'student' },
  { id: 'joint_action_plan', label: '家校共同制定行动计划', scope: 'student' },
  { id: 'parent_meeting_speech', label: '家长会发言稿', scope: 'class' },
  { id: 'class_group_summary', label: '班级群整体情况总结', scope: 'class' }
];

const STYLES = [
  { id: 'warm', label: '温和鼓励型', desc: '先肯定再共情，保护孩子信心' },
  { id: 'objective', label: '专业客观型', desc: '数据严谨清晰，不夸大也不回避' },
  { id: 'concise_wechat', label: '简洁微信型', desc: '手机一屏读完，方便家长快速回复' },
  { id: 'detailed', label: '细致分析型', desc: '拆解各科与知识点细节，给足方法' },
  { id: 'collaborative', label: '家校协作型', desc: '明确学校与家庭轻负担分工' },
  { id: 'phone_script', label: '电话沟通型', desc: '分环节口语提纲，适合 5–8 分钟通话' },
  { id: 'meeting_speech', label: '家长会发言型', desc: '得体大方，面向全班家长同步' }
];

const WORKFLOW_STATUSES = ['草稿', '待审核', '已审核', '已复制', '已手动发送', '已跟进'];

const COMM_SYSTEM_PROMPT = `你是一位有15年一线经验的中国中小学班主任。
请严格根据提供的【脱敏事实数据】与教师参数，生成真实、自然、无模板味的家校沟通内容。
每份针对单个学生的沟通必须包含 6 个部分：
1. 有事实依据的肯定；
2. 对本次表现的客观描述；
3. 需要关注的具体问题；
4. 教师下一步可采取的措施；
5. 家长在家可配合的具体轻负担行动；
6. 积极、自然的结束语。
严禁：提及其他学生姓名/成绩/排名、将缺考说成零分、制造焦虑或指责家长、下结论性标签、承诺无法保证的提分幅度、凭分数推断态度/智力/心理或家庭情况。`;

function buildLocalStudentComm(profile, scenario, style, options = {}) {
  const {
    length = 'medium',           // short | medium | long
    includeData = true,
    includeGoal = true,
    includeHomeAction = true,
    hideExactScore = false,
    colloquial = true
  } = options;

  const name = profile.student.real_name;
  const examTitle = profile.exam.title;
  const cur = profile.current;
  const prev = profile.prev;
  const delta = profile.compositeDelta;
  const strong = profile.strongSubjects[0];
  const weak = profile.weakSubjects[0];
  const weakKp = profile.knowledgeMastery.find((k) => k.masteryRate < 70);
  const absentNote = cur.absentDetails?.length
    ? `（注：本次${cur.absentDetails.map((a) => `${a.subject}${a.status === 'EXEMPT' ? '免考' : a.status === 'NO_SUBMIT' ? '未交卷' : a.status === 'MISSING' ? '未录入' : '缺考'}`).join('、')}已单独记录，未按 0 分统计）`
    : '';

  const scoreStr = hideExactScore
    ? `整体处于「${cur.compositeRate >= 85 ? '优秀稳健' : cur.compositeRate >= 70 ? '良好稳步' : '基础巩固'}」区间`
    : profile.subjectDetails
        .filter((s) => s.status === 'PRESENT')
        .map((s) => `${s.subject} ${s.score}/${s.fullScore}`)
        .join('、');

  const greeting = colloquial ? `${name}家长您好！` : `尊敬的${name}家长，您好：`;

  // 1. 有事实依据的肯定
  const p1 =
    delta !== null && delta >= 2
      ? `这次「${examTitle}」看到${name}在共同实考科目上较「${prev.exam_title}」稳步提升${includeData ? `（综合得分率 +${delta} 个百分点）` : ''}，${strong ? `尤其是${strong.subject}发挥扎实` : '基础部分完成很稳'}，这段时间的积累已经开始见到成效。`
      : strong
      ? `这次「${examTitle}」梳理下来，${name}在${strong.subject}上的基础非常扎实${includeData && !hideExactScore ? `（${strong.score}/${strong.fullScore} 分）` : ''}，这块优势保持得很稳。`
      : `这次「${examTitle}」${name}的实考成绩已整理好，下面结合本次答卷说明。`;

  // 2. 客观描述本次表现
  const p2 = includeData
    ? `本次实考表现：${scoreStr}${!hideExactScore ? `，综合得分率 ${cur.compositeRate}%` : ''}${
        delta !== null ? (delta >= 0 ? `，共同实考科目较上次提升 +${delta} 个百分点` : `，共同实考科目较上次变化 ${delta} 个百分点`) : '（当前为首次建档记录）'
      }${absentNote}。${profile.stability.sufficient ? `结合近 ${profile.history.length} 次测评，整体属于「${profile.stability.label}」。` : ''}`
    : `从本次整体作答情况看，${name}在优势板块发挥稳定，部分新学综合内容还有进一步打通的空间${absentNote}。`;

  // 3. 需要关注的具体问题
  let p3 = weak
    ? `接下来最值得我们一起关注的是${weak.subject}${includeData && !hideExactScore ? `（本次 ${weak.score}/${weak.fullScore} 分）` : ''}${
        weakKp ? `，其中「${weakKp.subject}·${weakKp.knowledgePoint}」（${weakKp.questionNo}）失分较为集中` : ''
      }，属于阶段性知识衔接卡点，并不是全盘下滑。`
    : '下一步可以重点打磨综合大题的步骤规范度与审题细心度。';
  if (scenario === 'intervention_feedback' && profile.interventions?.length) {
    p3 = `前期我们针对「${profile.interventions[0].intervention_type}」持续跟进了一段时间，目前来看${delta !== null && delta > 0 ? '已经出现积极回升苗头' : '仍需把薄弱题型的复盘节奏再稳一稳'}，接下来继续聚焦${weak?.subject || '重点薄弱板块'}即可。`;
  }

  // 4. 教师下一步措施
  const p4 = `在学校这边，接下来两周我会围绕${weak ? `${weak.subject}核心基础与中档题` : '共性错题'}安排分层巩固练习，并在课后抽查一次${name}的错题重做过程，及时做好面批反馈。`;

  // 5. 家长在家配合行动
  const p5 = includeHomeAction
    ? scenario === 'after_decline'
      ? `家里这两天麻烦您先多鼓励、少施压，帮孩子平复波动情绪；晚上留出 15 分钟，请${name}挑 2 道错题把解题思路讲给您听即可（您不需要讲题，听孩子能顺畅讲明白就说明过关了）。`
      : `在家里不必额外增加大量教辅，每天固定提醒${name}花 15 分钟遮住答案重做 2–3 道当天错题，做对了给一点具体肯定就好。`
    : '';

  // 阶段目标
  const goalLine = includeGoal
    ? profile.goals?.length
      ? `下一阶段我们一起朝着已定小目标推进：${profile.goals[0].subject} 向 ${profile.goals[0].target_value} 稳步迈进（不急于一步到位）。`
      : `下一次测评我们先定一个稳妥的小目标：把${weak?.subject || '薄弱模块'}的基础与中档题稳稳拿住，一步一个脚印往前走。`
    : '';

  // 6. 积极自然结语
  const p6 = colloquial
    ? `孩子底子不错，咱们学校和家里把节奏对齐、稳步把这几个小卡点理顺就好。您平时方便时随时微信找我沟通！`
    : `感谢您一直以来对班级教学工作的理解与支持，如有任何想法欢迎随时与我联系交流。`;

  if (scenario === 'phone_outline' || style === 'phone_script') {
    return [
      `【一对一电话沟通提纲 · ${name}家长（建议时长 5–8 分钟）】`,
      `1. 开场肯定（1分钟）：${p1}`,
      `2. 客观同步（1.5分钟）：${p2}`,
      `3. 聚焦问题（1.5分钟）：${p3}`,
      `4. 校内措施（1分钟）：${p4}`,
      includeHomeAction ? `5. 家庭轻配合（1分钟）：${p5}` : null,
      goalLine ? `6. 阶段目标对齐：${goalLine}` : null,
      `7. 倾听与收尾：询问孩子近期作息和在校适应感受。${p6}`
    ].filter(Boolean).join('\n\n');
  }

  if (length === 'short' || style === 'concise_wechat') {
    return [
      `${greeting}跟您简要同步下「${examTitle}」情况：`,
      `【亮点】${p1}`,
      `【表现】${p2}`,
      `【关注】${p3}`,
      `【配合】${p4}${p5 ? ' ' + p5 : ''}`,
      goalLine || null,
      p6
    ].filter(Boolean).join('\n');
  }

  if (style === 'objective') {
    return [
      `${greeting}向您客观反馈${name}本次「${examTitle}」的学情梳理：`,
      `1. 事实肯定：${p1}`,
      `2. 客观表现：${p2}`,
      `3. 关注重点：${p3}`,
      `4. 校内教学措施：${p4}`,
      includeHomeAction ? `5. 家庭配合建议：${p5}` : null,
      goalLine ? `6. 阶段性目标：${goalLine}` : null,
      `7. 后续沟通：${p6}`
    ].filter(Boolean).join('\n');
  }

  if (style === 'collaborative' || scenario === 'joint_action_plan') {
    return [
      `${greeting}这段时间辛苦您在家里陪伴孩子，借本次「${examTitle}」我们一起对齐一下接下来的家校协同小计划。`,
      `${p1} ${p2}`,
      `接下来我们共同发力的核心很清晰：${p3}`,
      `【家校轻分工】\n• 学校负责：${p4}${includeHomeAction ? `\n• 家庭配合：${p5}` : ''}`,
      goalLine || null,
      p6
    ].filter(Boolean).join('\n\n');
  }

  if (length === 'long' || style === 'detailed') {
    const kpDetail = profile.knowledgeMastery.length
      ? `\n（附本次小题知识点掌握明细：${profile.knowledgeMastery.map((k) => `${k.subject}·${k.knowledgePoint} ${k.score}/${k.fullScore}分[${k.masteryRate}%]`).join('；')}。）`
      : '';
    return [
      `${greeting}考后我把${name}的各科试卷与历史表现做了细致复盘，整理出来跟您分享：`,
      `${p1}\n${p2}${kpDetail}`,
      p3,
      `【校内跟进计划】${p4}`,
      includeHomeAction ? `【家庭配合建议】${p5}` : null,
      goalLine ? `【阶段小目标】${goalLine}` : null,
      p6
    ].filter(Boolean).join('\n\n');
  }

  return [greeting + p1, p2 + p3, p4 + (p5 ? '\n' + p5 : ''), goalLine || null, p6].filter(Boolean).join('\n\n');
}

function buildLocalClassComm(analysis, scenario, style) {
  const ex = analysis.exam;
  const ov = analysis.overview;
  const scopeName = analysis.selectedClass === 'ALL' ? ex.grade_name + '授权班级' : analysis.selectedClass;
  const strongStr = analysis.strongestSubjects.map((s) => `${s.subject}（均分率 ${s.avgRate}%）`).join('、');
  const weakStr = analysis.weakestSubjects.map((s) => `${s.subject}（均分率 ${s.avgRate}%）`).join('、');
  const topKp = analysis.knowledgePoints.find(k=>k.lossRate>0);

  if (scenario === 'parent_meeting_speech' || style === 'meeting_speech') {
    return [
      `【${scopeName}「${ex.title}」家长会发言稿（不含任何学生个人姓名与排名）】`,
      `各位家长朋友，大家晚上好！感谢大家百忙之中来到学校，我们一起复盘孩子们这一阶段的成长与收获。`,
      `一、值得肯定的整体亮点\n本次「${ex.title}」共有 ${ov.presentCount} 位同学有效参考，全科综合平均得分率 ${ov.avgRate}%${ov.avgRateDelta !== null ? `（较上次 ${ov.avgRateDelta >= 0 ? '+' : ''}${ov.avgRateDelta}%）` : ''}，综合及格率 ${ov.passRate}%、优秀率 ${ov.excellentRate}%。其中${strongStr}整体基础非常扎实。`,
      `二、客观面对共性待加强点\n从全班作答分布看，接下来需要集中巩固的是${weakStr}${topKp ? `，尤其是${topKp.subject}「${topKp.knowledgePoint}」（失分率 ${topKp.lossRate}%）` : ''}。需要特别说明，本次分析严格将缺考与免考单独处理、未计 0 分，也不做个人横向排名公开。`,
      `三、下一阶段校内教学措施\n1. 围绕高频失分知识点开展微专题讲评与随堂复测；\n2. 实施临时动态分组与分层作业（3周后重评，不贴固定标签）；\n3. 持续关注中游稳步进步的同学，及时给予正向肯定。`,
      `四、需要家长在家配合的三件小事\n1. 先找 1 个具体进步点肯定孩子，再平和聊错题；\n2. 保障充足睡眠与每天 15 分钟错题重做，不盲目堆题；\n3. 每位孩子的个性化细节我审核完后会一对一私发，方便大家针对性配合。`,
      `教育是家校同频的温暖同行，感谢每一位家长的信任与托举！`
    ].join('\n\n');
  }

  return [
    `各位家长好！向大家同步一下${scopeName}「${ex.title}」的整体学情概况（本总结仅含全班共性数据，不涉及任何学生个人分数与排名）：`,
    `1. 整体表现：有效参考 ${ov.presentCount} 人，综合平均得分率 ${ov.avgRate}%${ov.avgRateDelta !== null ? `（较上次 ${ov.avgRateDelta >= 0 ? '+' : ''}${ov.avgRateDelta} 个百分点）` : ''}，及格率 ${ov.passRate}%、优秀率 ${ov.excellentRate}%；${strongStr}表现稳健。`,
    `2. 共性短板：${weakStr}仍有提升空间${topKp ? `（${topKp.subject}「${topKp.knowledgePoint}」失分率 ${topKp.lossRate}%）` : ''}。`,
    `3. 校内跟进：下周起各科将围绕共性错题开展专题讲评与分层巩固。`,
    `4. 家庭配合：建议家长先肯定具体进步、督促规律整理错题。每个孩子的专属情况我逐条审核后会单独私聊发给您，感谢支持！`
  ].join('\n\n');
}

async function generateCommunication({
  examId = null,
  className = 'ALL',
  studentUid = null,
  scenario = 'post_exam',
  style = 'warm',
  options = {},
  user = null
}) {
  const store = getAnalyticsStore();
  const resolvedExamId = examId || getLatestExamId();
  if (!resolvedExamId) throw new Error('暂无考试数据，请先导入成绩表');

  const scenarioObj = SCENARIOS.find((s) => s.id === scenario) || SCENARIOS[0];
  const styleObj = STYLES.find((s) => s.id === style) || STYLES[0];

  let content = '';
  let evidence = {};
  let generationMode = 'LOCAL_ENGINE';
  let llmNotice = '当前未启用外部大模型，已由内置确定性教学表达引擎生成（明确标注非外部模型输出）';
  let desensitized = true;
  let targetUid = studentUid;
  let resolvedClass = className;

  if (scenarioObj.scope === 'class') {
    targetUid = null;
    if (user && className !== 'ALL') assertClassAccess(user, className, 'GENERATE_CLASS_COMM');
    const analysis = getClassAnalysis(resolvedExamId, 'ALL', { user, className });
    resolvedClass = analysis.selectedClass;
    evidence = {
      examTitle: analysis.exam.title,
      scope: resolvedClass,
      presentCount: analysis.overview.presentCount,
      avgRate: analysis.overview.avgRate,
      passRate: analysis.overview.passRate,
      excellentRate: analysis.overview.excellentRate,
      strongest: analysis.strongestSubjects.map((s) => `${s.subject}(${s.avgRate}%)`),
      weakest: analysis.weakestSubjects.map((s) => `${s.subject}(${s.avgRate}%)`)
    };

    try {
      const llm = await callExternalLlm({
        systemPrompt: COMM_SYSTEM_PROMPT,
        userPrompt: `请生成【${scenarioObj.label}】，风格为【${styleObj.label}】。严禁包含任何学生姓名与个人排名。`,
        contextData: evidence
      });
      if (llm.usedExternal && llm.text) {
        content = llm.text;
        generationMode = 'EXTERNAL_LLM';
        llmNotice = `外部模型（${llm.model}）已脱敏生成并本地还原`;
        desensitized = llm.desensitized;
      }
    } catch (err) {
      llmNotice = `外部模型调用失败（${err.message}），已自动回退至本地内置引擎`;
    }
    if (!content) content = buildLocalClassComm(analysis, scenarioObj.id, styleObj.id);
  } else {
    const uid = studentUid || listAllStudentsPii().find((s) => !user || canAccessClass(user, s.class_name))?.student_uid;
    if (!uid) throw new Error('当前权限范围内暂无可选学生');
    if (user) assertStudentAccess(user, uid, 'GENERATE_STUDENT_COMM');
    targetUid = uid;
    const profile = getStudentProfile(uid, resolvedExamId, user);
    if (!profile || profile.insufficientData) throw new Error('该学生在本次考试中缺少有效成绩数据');
    resolvedClass = profile.student.class_name;

    evidence = {
      studentName: profile.student.real_name,
      className: profile.student.class_name,
      examTitle: profile.exam.title,
      compositeRate: profile.current.compositeRate,
      compositeDelta: profile.compositeDelta,
      subjects: profile.subjectDetails.map((s) => ({ subject: s.subject, status: s.status, score: s.score, fullScore: s.fullScore, rate: s.rate, deltaScore: s.deltaScore })),
      strongSubjects: profile.strongSubjects.map((s) => s.subject),
      weakSubjects: profile.weakSubjects.map((s) => s.subject),
      knowledgeWeakPoints: profile.knowledgeMastery.filter((k) => k.masteryRate < 70).slice(0, 3),
      stability: profile.stability.label,
      balance: profile.balance.label
    };

    try {
      const llm = await callExternalLlm({
        systemPrompt: COMM_SYSTEM_PROMPT,
        userPrompt: `请为该生生成【${scenarioObj.label}】，风格【${styleObj.label}】，参数：${JSON.stringify(options)}。必须包含6段结构，绝不提及其他学生。`,
        contextData: evidence,
        targetStudentUids: [uid]
      });
      if (llm.usedExternal && llm.text) {
        content = llm.text;
        generationMode = 'EXTERNAL_LLM';
        llmNotice = `外部模型（${llm.model}）已脱敏替换 ${llm.replacedCount} 处身份信息并本地还原`;
        desensitized = llm.desensitized;
      }
    } catch (err) {
      llmNotice = `外部模型调用失败（${err.message}），已自动回退至本地内置引擎`;
    }
    if (!content) content = buildLocalStudentComm(profile, scenarioObj.id, styleObj.id, options);
  }

  const audit = auditCommunicationText(content, { targetStudentUid: targetUid, isParentFacing: true, user, className:resolvedClass });

  const existingIdx = store.communications.findIndex(
    (c) => c.exam_id === resolvedExamId && c.student_uid === targetUid && c.scenario === scenarioObj.id
  );
  const prevVersions = existingIdx >= 0 ? (store.communications[existingIdx].versions || []) : [];
  const nextVersions = [
    {
      version: prevVersions.length + 1,
      style: styleObj.label,
      generationMode,
      content,
      createdAt: new Date().toISOString()
    },
    ...prevVersions
  ].slice(0, 5);

  const record = {
    comm_id: existingIdx >= 0 ? store.communications[existingIdx].comm_id : `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    exam_id: resolvedExamId,
    class_name: resolvedClass,
    student_uid: targetUid,
    student_name: targetUid ? evidence.studentName : `${resolvedClass} 全班家长`,
    scenario: scenarioObj.id,
    scenario_label: scenarioObj.label,
    style: styleObj.id,
    style_label: styleObj.label,
    options,
    content,
    versions: nextVersions,
    evidence,
    audit,
    workflow_status: '待审核',
    approved: false,
    follow_up_date: '',
    generation_mode: generationMode,
    llm_notice: llmNotice,
    desensitized,
    updated_by: user?.display_name || '教师',
    updated_at: new Date().toISOString()
  };

  if (existingIdx >= 0) store.communications[existingIdx] = record;
  else store.communications.unshift(record);

  appendAuditLog({
    user,
    action: 'COMM_GENERATE',
    resource: record.comm_id,
    detail: `生成「${record.student_name}」的${record.scenario_label}（${generationMode}，合规=${audit.passed ? '通过' : '警告'}）`
  });
  persist();
  return record;
}

async function batchGenerateClassComms({ examId = null, className = 'ALL', groupId = null, scenario = 'post_exam', style = 'concise_wechat', options = {}, user = null }) {
  const resolvedExamId = examId || getLatestExamId();
  if (user && className !== 'ALL') assertClassAccess(user, className, 'BATCH_COMM');

  let targetStudents = listAllStudentsPii().filter(
    (s) => (!user || canAccessClass(user, s.class_name)) && (className === 'ALL' || s.class_name === className)
  );

  // Support batch generation by temporary teaching group
  if (groupId) {
    const grpRes = buildTemporaryGroups(resolvedExamId, { user, className });
    const grp = grpRes.groups.find((g) => g.id === groupId);
    if (grp) {
      const uidSet = new Set(grp.students.map((x) => x.student_uid));
      targetStudents = targetStudents.filter((s) => uidSet.has(s.student_uid));
    }
  }

  const results = [];
  for (const s of targetStudents) {
    try {
      const rec = await generateCommunication({
        examId: resolvedExamId,
        className: s.class_name,
        studentUid: s.student_uid,
        scenario,
        style,
        options,
        user
      });
      results.push(rec);
    } catch {
      // skip students without records in this exam
    }
  }
  return results;
}

Object.assign(exports, { generateCommunication, batchGenerateClassComms, SCENARIOS, STYLES, WORKFLOW_STATUSES });
});


__def("server/services/workbenchService.js", function(exports, __req) {
const { appendAuditLog, getAnalyticsStore, getStudentPii, listAllStudentsPii, persist } = __req("server/db/store.js");
const { computeAlerts, getClassAnalysis, getLatestExamId, listAllClasses } = __req("server/services/analyticsEngine.js");
const { auditCommunicationText } = __req("server/services/contentAuditor.js");
const { callExternalLlm } = __req("server/services/llmClient.js");
const { assertClassAccess, assertStudentAccess, assertSubjectAccess, canAccessClass, canAccessSubject } = __req("server/services/rbac.js");
const ATTENDANCE_STATUSES = ['UNRECORDED', 'PRESENT', 'LATE', 'EARLY_LEAVE', 'LEAVE', 'ABSENT', 'PENDING'];
const ATTENDANCE_LABELS = {
  UNRECORDED: '未记录',
  PRESENT: '出勤',
  LATE: '迟到',
  EARLY_LEAVE: '早退',
  LEAVE: '请假',
  ABSENT: '缺勤',
  PENDING: '待核实'
};

const TODO_STATUSES = ['TODO', 'IN_PROGRESS', 'DONE', 'DEFERRED', 'BLOCKED', 'CANCELLED'];

function isoToday() {
  const now=new Date();return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
}

function localWeek(today) {
  const offset=(new Date(today+'T12:00:00').getDay()+6)%7;
  const dateAt=days=>{
    const d=new Date(today+'T00:00:00Z');
    d.setUTCDate(d.getUTCDate()+days-offset);
    return d.toISOString().slice(0,10);
  };
  const start=dateAt(0),end=dateAt(6);
  return {start,end,contains:date=>!!date && start<=date && date<=end};
}
function getWeekdayCn(dateStr) {
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const d = new Date(`${dateStr}T12:00:00`);
  return Number.isNaN(d.getTime()) ? '今日' : days[d.getDay()];
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function canViewClassItem(user, itemClass) {
  if (!itemClass || itemClass === 'ALL') return user.allowed_classes.includes('*');
  return canAccessClass(user, itemClass);
}

function canViewSubjectItem(user, itemSubject) {
  if (!itemSubject || itemSubject === 'ALL' || itemSubject === '班务') return user.allowed_subjects.includes('*')||itemSubject==='班务'&&user.allowed_subjects.includes('班务');
  return canAccessSubject(user, itemSubject);
}

function isHomeroomOrAdmin(user) {
  return ['school_admin', 'homeroom_teacher', 'grade_lead'].includes(user?.role_code);
}
// Personal tasks and unpublished drafts are not shared with same-level peers.

/* ==================== 1. 总工作台汇总 ==================== */
function getWorkbenchSummary({ user, className = 'ALL', examId = null, today = isoToday() }) {
  const store = getAnalyticsStore();
  const resolvedExamId = examId || getLatestExamId();
  const authClasses = listAllClasses(user);
  const scopedClass = className !== 'ALL' ? className : (authClasses.length === 1 ? authClasses[0] : 'ALL');
  if (scopedClass !== 'ALL') assertClassAccess(user, scopedClass, 'READ_WORKBENCH');

  const weekday = getWeekdayCn(today);
  const allSchedules = listSchedules({ user, className: scopedClass });
  const todaySchedules = allSchedules.filter((s) => s.date ? s.date === today : s.weekday === weekday);

  const allTodos = listTodos({ user, className: scopedClass });
  const pendingTodos = allTodos.filter((t) => !['DONE', 'CANCELLED'].includes(t.status));
  const overdueTodos = pendingTodos.filter((t) => t.due_date && t.due_date < today);
  const todayTodos = pendingTodos.filter((t) => t.due_date === today);

  const notifications = listNotifications({ user });
  const unreadNotifications = notifications.filter((n) => !n.read);

  // 考勤今日概况（未点名严格记为未记录，绝不默认出勤）
  const targetAttClass = scopedClass !== 'ALL' ? scopedClass : (authClasses[0] || '');
  const todayAttendance = targetAttClass && isHomeroomOrAdmin(user)
    ? (scopedClass==='ALL'?getAttendance({user,className:'ALL',date:today}):getAttendance({ user, className: targetAttClass, date: today }))
    : null;

  // 教学计划 & 教案草稿
  const plans = listTeachingPlans({ user, className: scopedClass });
  const preps = listLessonPreps({ user, className: scopedClass });
  const pendingPreps = preps.filter((p) => p.status !== 'READY');

  // 教师协作
  const collabs = listCollabs({ user, className: scopedClass });
  const openCollabs = collabs.filter((c) => c.status !== 'CLOSED');

  // 学情与家校汇总（无考试数据时依然完整可用）
  const alertsData = resolvedExamId
    ? computeAlerts(resolvedExamId, { user, className: scopedClass })
    : { alerts: [], summary: { total: 0, active: 0, high: 0, medium: 0, positive: 0 } };
  const activeAlerts = alertsData.alerts.filter((a) => a.actionStatus === 'ACTIVE');

  const comms = (store.communications || []).filter(
    (c) => (!resolvedExamId || c.exam_id === resolvedExamId) && (scopedClass === 'ALL' || c.class_name === scopedClass) && canAccessClass(user, c.class_name)&&(user.allowed_subjects.includes('*')||user.allowed_subjects.includes(c.subject)&&c.created_by===user.user_id)
  );
  const pendingReviewComms = comms.filter((c) => !c.approved);

  const recentReports = (store.reports || []).filter(x=>user.role_code==='school_admin'||x.created_by_id===user.user_id).slice(0, 5);
  const recentImports = (store.dataImports || []).filter(x=>user.role_code==='school_admin'||x.imported_by_id===user.user_id).slice(0, 3);

  // 构建可解释的「下一步建议行动」
  const nextActions = [];
  const unpreppedClass = todaySchedules.find((s) => !['READY', 'DONE'].includes(s.prep_status));
  if (unpreppedClass) {
    nextActions.push({
      id: `act_prep_${unpreppedClass.schedule_id}`,
      priority: 'HIGH',
      reason: `今日 ${unpreppedClass.time_slot} 有「${unpreppedClass.class_name} ${unpreppedClass.subject}」课尚未标为已备课`,
      title: `准备课程：${unpreppedClass.topic}`,
      actionLabel: '去智能备课',
      view: 'teaching',
      subTab: 'prep'
    });
  }
  if (todayAttendance && todayAttendance.summary.unrecorded > 0) {
    nextActions.push({
      id: `act_att_${today}`,
      priority: 'MEDIUM',
      reason: `${todayAttendance.className} 今日尚未完成点名（${todayAttendance.summary.unrecorded}人未记录）`,
      title: `完成 ${todayAttendance.className} 今日考勤点名`,
      actionLabel: '去点名考勤',
      view: 'class-affairs',
      subTab: 'attendance'
    });
  }
  if (activeAlerts.length > 0) {
    const topAlert = activeAlerts[0];
    nextActions.push({
      id: `act_alert_${topAlert.alertKey}`,
      priority: topAlert.severity === 'high' ? 'HIGH' : 'MEDIUM',
      reason: `触发规则「${topAlert.typeLabel}」：${topAlert.evidence}`,
      title: `跟进 ${topAlert.real_name}（${topAlert.typeLabel}）`,
      actionLabel: '查看依据与建待办',
      view: topAlert.student_uid ? 'students' : 'alerts',
      studentUid: topAlert.student_uid || null
    });
  }
  if (pendingReviewComms.length > 0) {
    nextActions.push({
      id: 'act_comms_review',
      priority: 'MEDIUM',
      reason: `有 ${pendingReviewComms.length} 份家校沟通草稿处于待审核状态`,
      title: '审核家校沟通草稿并决定是否复制沟通',
      actionLabel: '去家校沟通',
      view: 'communications'
    });
  }
  if (overdueTodos.length > 0) {
    nextActions.push({
      id: `act_overdue_${overdueTodos[0].todo_id}`,
      priority: 'HIGH',
      reason: `已超过截止日期 ${overdueTodos[0].due_date}`,
      title: `补办待办：${overdueTodos[0].title}`,
      actionLabel: '打开待办中心',
      view: 'schedule'
    });
  }
  if (openCollabs.length > 0) {
    nextActions.push({
      id: `act_collab_${openCollabs[0].collab_id}`,
      priority: 'LOW',
      reason: `来自 ${openCollabs[0].from_name} 的跨角色协作事项`,
      title: openCollabs[0].title,
      actionLabel: '查看教师协作',
      view: 'class-affairs',
      subTab: 'collab'
    });
  }

  return {
    today,
    weekday,
    roleCode: user.role_code,
    roleName: user.role_name,
    activeRoleLabel: user.active_role_label || user.role_name,
    scopeClass: scopedClass,
    todaySchedules,
    allSchedulesCount: allSchedules.length,
    todos: {
      total: allTodos.length,
      pending: pendingTodos.length,
      overdue: overdueTodos.length,
      todayCount: todayTodos.length,
      done: allTodos.filter((t) => t.status === 'DONE').length,
      topPending: pendingTodos.slice(0, 6)
    },
    notifications: {
      unreadCount: unreadNotifications.length,
      recent: notifications.slice(0, 6)
    },
    attendanceToday: todayAttendance ? {
      className: todayAttendance.className,
      date: today,
      summary: todayAttendance.summary
    } : null,
    teaching: {
      planCount: plans.length,
      prepCount: preps.length,
      pendingPrepCount: pendingPreps.length
    },
    collabs: {
      openCount: openCollabs.length,
      recent: openCollabs.slice(0, 4)
    },
    alertsSummary: alertsData.summary,
    commsSummary: {
      total: comms.length,
      pendingReview: pendingReviewComms.length,
      approved: comms.length - pendingReviewComms.length
    },
    recentReports,
    recentImports,
    nextActions: nextActions.slice(0, 5)
  };
}

/* ==================== 2. 课表、待办与通知 ==================== */
function listSchedules({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.schedules || [])
    .filter((s) => canViewClassItem(user, s.class_name) && canViewSubjectItem(user, s.subject))
    .filter((s) => className === 'ALL' || s.class_name === className)
    .sort((a, b) => `${a.date || a.weekday}_${a.time_slot}`.localeCompare(`${b.date || b.weekday}_${b.time_slot}`));
}

function createSchedule(payload, user) {
  const cls = String(payload.class_name || '').trim();
  const sub = String(payload.subject || '').trim();
  if (!cls || !sub || !payload.topic) throw new Error('请填写班级、学科和课题名称');
  assertClassAccess(user, cls, 'CREATE_SCHEDULE');
  if (sub !== '班务') assertSubjectAccess(user, sub, 'CREATE_SCHEDULE');

  const store = getAnalyticsStore();
  const rec = {
    schedule_id: makeId('sch'),
    date: payload.date || isoToday(),
    weekday: getWeekdayCn(payload.date || isoToday()),
    time_slot: String(payload.time_slot || '09:00-09:45').trim(),
    class_name: cls,
    subject: sub,
    topic: String(payload.topic).trim(),
    plan_id: payload.plan_id || null,
    prep_status: ['READY', 'DONE'].includes(payload.prep_status) ? payload.prep_status : 'PENDING',
    feedback: String(payload.feedback || '').trim(),
    created_by: user.user_id,
    created_at: new Date().toISOString()
  };
  store.schedules.push(rec);
  appendAuditLog({ user, action: 'SCHEDULE_CREATE', resource: rec.schedule_id, detail: `新增课程：${cls} ${sub}「${rec.topic}」` });
  persist();
  return rec;
}

function updateSchedule(scheduleId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.schedules || []).find((s) => s.schedule_id === scheduleId);
  if (!item) { const e = new Error('未找到课程记录'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_SCHEDULE');
  if (typeof patch.topic === 'string') item.topic = patch.topic.trim();
  if (typeof patch.time_slot === 'string') item.time_slot = patch.time_slot.trim();
  if (typeof patch.date === 'string') { item.date = patch.date; item.weekday = getWeekdayCn(patch.date); }
  if (['READY', 'PENDING', 'DONE'].includes(patch.prep_status)) item.prep_status = patch.prep_status;
  if (typeof patch.feedback === 'string') item.feedback = patch.feedback.trim();
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

function deleteSchedule(scheduleId, user) {
  const store = getAnalyticsStore();
  const item = (store.schedules || []).find((s) => s.schedule_id === scheduleId);
  if (!item) { const e = new Error('未找到课程记录'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'DELETE_SCHEDULE');
  store.schedules = store.schedules.filter((s) => s.schedule_id !== scheduleId);
  persist();
  return { ok: true };
}

function listTodos({ user, className = 'ALL', scope = 'all' }) {
  const store = getAnalyticsStore();
  const today = isoToday();
  const week = localWeek(today);
  let list = (store.todos || [])
    .filter((t) => canViewClassItem(user, t.class_name) && canViewSubjectItem(user, t.subject))
    .filter((t)=>canViewPersonalItem(user,t))
    .filter((t) => className === 'ALL' || !t.class_name || t.class_name === 'ALL' || t.class_name === className);

  if (scope === 'today') list = list.filter((t) => !['DONE','CANCELLED'].includes(t.status) && (!t.due_date || t.due_date <= today));
  else if (scope === 'week') list = list.filter(t=>!['DONE','CANCELLED'].includes(t.status)&&week.contains(t.due_date));
  else if (scope === 'done') list = list.filter((t) => t.status === 'DONE');

  return list.sort((a, b) => {
    const doneDiff = Number(['DONE','CANCELLED'].includes(a.status)) - Number(['DONE','CANCELLED'].includes(b.status));
    if (doneDiff !== 0) return doneDiff;
    return String(a.due_date || '9999-12-31').localeCompare(String(b.due_date || '9999-12-31'));
  });
}

function createTodo(payload, user) {
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('待办标题不能为空');
  const cls = payload.class_name || (user.allowed_classes.includes('*') ? getAnalyticsStore().classes[0] : user.allowed_classes[0] || 'ALL');
  if (cls !== 'ALL') assertClassAccess(user, cls, 'CREATE_TODO');
  const sub = payload.subject || (user.allowed_subjects.includes('*') ? '班务' : user.allowed_subjects[0] || 'ALL');

  const store = getAnalyticsStore();
  const rec = {
    todo_id: makeId('td'),
    title,
    category: payload.category || '教学任务', // 教学任务 | 班级事务 | 家校沟通 | 学生复查 | 个人日程
    class_name: cls,
    subject: sub,
    due_date: payload.due_date || isoToday(),
    priority: ['HIGH', 'MEDIUM', 'LOW'].includes(payload.priority) ? payload.priority : 'MEDIUM',
    priority_reason: String(payload.priority_reason || '教师手动创建').trim(),
    status: TODO_STATUSES.includes(payload.status) ? payload.status : 'TODO',
    blocked_reason: String(payload.blocked_reason || '').trim(),
    source_view: payload.source_view || 'schedule',
    student_uid: payload.student_uid || null,
    created_by: user.user_id,
    created_at: new Date().toISOString()
  };
  store.todos.unshift(rec);
  appendAuditLog({ user, action: 'TODO_CREATE', resource: rec.todo_id, detail: `创建待办「${title}」（截止 ${rec.due_date}）` });
  persist();
  return rec;
}

function updateTodo(todoId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.todos || []).find((t) => t.todo_id === todoId);
  if (!item) { const e = new Error('未找到该待办事项'); e.statusCode = 404; throw e; }
  if (item.class_name && item.class_name !== 'ALL') assertClassAccess(user, item.class_name, 'UPDATE_TODO');
  if (typeof patch.title === 'string' && patch.title.trim()) item.title = patch.title.trim();
  if (typeof patch.due_date === 'string') item.due_date = patch.due_date;
  if (TODO_STATUSES.includes(patch.status)) item.status = patch.status;
  if (['HIGH', 'MEDIUM', 'LOW'].includes(patch.priority)) item.priority = patch.priority;
  if (typeof patch.blocked_reason === 'string') item.blocked_reason = patch.blocked_reason.trim();
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

function deleteTodo(todoId, user) {
  const store = getAnalyticsStore();
  const item = (store.todos || []).find((t) => t.todo_id === todoId);
  if (!item) { const e = new Error('未找到该待办事项'); e.statusCode = 404; throw e; }
  if (item.class_name && item.class_name !== 'ALL') assertClassAccess(user, item.class_name, 'DELETE_TODO');
  store.todos = store.todos.filter((t) => t.todo_id !== todoId);
  persist();
  return { ok: true };
}

function listNotifications({ user }) {
  const store = getAnalyticsStore();
  return (store.notifications || []).filter(
    (n) => (!n.target_user_id || n.target_user_id === 'ALL' || n.target_user_id === user.user_id) && (n.target_user_id===user.user_id&&!n.class_name||canViewClassItem(user,n.class_name)) && (!n.subject||canViewSubjectItem(user,n.subject))
  ).map(n=>{const {read_by,...record}=n;return {...record,read:(n.target_user_id===user.user_id&&!!n.read)||(Array.isArray(read_by)&&read_by.includes(user.user_id))}});
}

function markNotificationRead(notifId, user) {
  const store = getAnalyticsStore();
  const allowed=new Set(listNotifications({user}).map(n=>n.notif_id));
  if(notifId!=='ALL'&&!allowed.has(notifId))throw Object.assign(Error('通知不存在或当前账号无权读取'),{statusCode:404});
  for(const n of store.notifications||[]){if(allowed.has(n.notif_id)&&(notifId==='ALL'||notifId===n.notif_id)){n.read_by=[...new Set([...(Array.isArray(n.read_by)?n.read_by:[]),user.user_id])]}}

  persist();
  return { ok: true };
}

/* ==================== 3. 教学工作中心（计划 / 智能备课 / 分层作业 / 出题审卷 / 知识库） ==================== */
function listTeachingPlans({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.teachingPlans || [])
    .filter((p) => canViewClassItem(user, p.class_name) && canViewSubjectItem(user, p.subject))
    .filter((p) => className === 'ALL' || p.class_name === className);
}

function createTeachingPlan(payload, user) {
  const cls = String(payload.class_name || '').trim();
  const sub = String(payload.subject || '').trim();
  if (!cls || !sub || !payload.unit_title) throw new Error('请填写班级、学科与单元/课题');
  assertClassAccess(user, cls, 'CREATE_TEACHING_PLAN');
  assertSubjectAccess(user, sub, 'CREATE_TEACHING_PLAN');

  const store = getAnalyticsStore();
  const rec = {
    plan_id: makeId('pln'),
    class_name: cls,
    subject: sub,
    textbook_version: String(payload.textbook_version || '人教版（待教师核对具体版次）').trim(),
    unit_title: String(payload.unit_title).trim(),
    objectives: String(payload.objectives || '').trim(),
    planned_hours: Math.max(1, Number(payload.planned_hours) || 2),
    completed_hours: Math.max(0, Number(payload.completed_hours) || 0),
    key_points: String(payload.key_points || '').trim(),
    homework_plan: String(payload.homework_plan || '').trim(),
    assessment_plan: String(payload.assessment_plan || '').trim(),
    reflection: String(payload.reflection || '').trim(),
    status: Number(payload.completed_hours||0)>=Number(payload.planned_hours||2)?'COMPLETED':'IN_PROGRESS',
    created_by: user.user_id,
    updated_at: new Date().toISOString()
  };
  store.teachingPlans.unshift(rec);
  persist();
  return rec;
}

function updateTeachingPlan(planId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.teachingPlans || []).find((p) => p.plan_id === planId);
  if (!item) { const e = new Error('未找到教学计划'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_TEACHING_PLAN');
  if (typeof patch.planned_hours === 'number' && Number.isFinite(patch.planned_hours)) item.planned_hours = Math.max(1, Math.floor(patch.planned_hours));
  if (typeof patch.completed_hours === 'number' && Number.isFinite(patch.completed_hours)) item.completed_hours = Math.max(0, Math.floor(patch.completed_hours));
  if(item.completed_hours>item.planned_hours)throw Error('完成课时不能超过计划');
  for (const k of ['unit_title','textbook_version','objectives','key_points','homework_plan','assessment_plan']) if (typeof patch[k]==='string') item[k]=patch[k].trim();
  assertSubjectAccess(user,item.subject,'UPDATE_TEACHING_PLAN');
  if (typeof patch.reflection === 'string') item.reflection = patch.reflection.trim();
  item.status=item.completed_hours>=item.planned_hours?'COMPLETED':'IN_PROGRESS';
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

function deleteTeachingPlan(planId,user) {
 const store=getAnalyticsStore(); const item=(store.teachingPlans||[]).find(p=>p.plan_id===planId);
 if(!item) throw Error('教学计划不存在'); assertClassAccess(user,item.class_name,'DELETE_TEACHING_PLAN');assertSubjectAccess(user,item.subject,'DELETE_TEACHING_PLAN');
 store.teachingPlans=store.teachingPlans.filter(p=>p.plan_id!==planId);for(const sch of store.schedules||[])if(sch.plan_id===planId)sch.plan_id=null;persist(); return {ok:true};
}
function listLessonPreps({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.lessonPreps || [])
    .filter((p) => canViewClassItem(user, p.class_name) && canViewSubjectItem(user, p.subject))
    .filter((p)=>p.status!=='DRAFT'||canViewPersonalItem(user,p))
    .filter((p) => className === 'ALL' || p.class_name === className);
}

async function generateLessonPrep(payload, user) {
  const cls = String(payload.class_name || (user.allowed_classes.includes('*') ? getAnalyticsStore().classes[0] : user.allowed_classes[0])).trim();
  const sub = String(payload.subject || (user.allowed_subjects.includes('*') ? '数学' : user.allowed_subjects[0])).trim();
  const topic = String(payload.topic || '').trim();
  if (!topic) throw new Error('请输入本节课课题或章节名称');
  assertClassAccess(user, cls, 'GENERATE_LESSON_PREP');
  assertSubjectAccess(user, sub, 'GENERATE_LESSON_PREP');

  const textbook = String(payload.textbook_version || '未指定教材版本（待教师核实对应页码与课标原文）').trim();
  const duration = Number(payload.duration_min) || 45;
  const sourceMaterial = String(payload.source_material || '').trim();

  // 结合授权班级真实学情（若有）
  const latestExamId = getLatestExamId();
  let classContextNote = '当前无最新考试数据，仅基于课题与教师输入生成通用结构草稿。';
  let weakKps = [];
  if (latestExamId) {
    const analysis = getClassAnalysis(latestExamId, sub, { user, className: cls });
    if (!analysis.empty && analysis.overview) {
      weakKps = (analysis.knowledgePoints || []).filter(k=>k.lossRate>0).slice(0,2);
      classContextNote = `依据最近考试「${analysis.exam.title}」：${cls} ${sub} 均分得分率 ${analysis.overview.avgRate}%，及格率 ${analysis.overview.passRate}%${weakKps.length ? `；高频失分点：${weakKps.map((k) => `${k.knowledgePoint}(失分率${k.lossRate}%)`).join('、')}` : ''}。`;
    }
  }

  let sections = {
    objectives: `1. 掌握「${topic}」的核心概念与基本解题步骤。\n2. 能够独立识别常见易错条件并完成 2–3 道基础与中档变式题。\n[待教师核实：请对照 ${textbook} 课程标准核定本课时能力要求]`,
    key_difficulties: `重点：${topic} 的标准建模与关键步骤拆解。\n难点：多条件综合情境下的转化与检验${weakKps[0] ? `（关联班级薄弱点：${weakKps[0].knowledgePoint}）` : ''}。`,
    warmup: `（5分钟）情境导入：展示 1 道与「${topic}」直接相关的生活或前序回顾题，请 2 名学生口述思路并引出本节课题。`,
    activities: `（22分钟）探究与精讲：\n- 环节一（10分钟）：教师示范典型例题 1，拆解审题关键词与规范书写。\n- 环节二（12分钟）：学生分组完成变式例题 2，投影对比两种解法并现场纠偏。`,
    board_design: `主板书：课题「${topic}」→ 核心公式/结论 → 3步解题流程；副板书：典型错因与检验要点。`,
    questions: `1. 基础问：题目中哪一个条件决定了我们可以用本节方法？\n2. 进阶问：如果把题目中的关键限制条件去掉，结论会怎样变化？\n3. 复盘问：你最容易在哪一步漏写或算错？`,
    in_class_practice: `（12分钟）随堂 3 题分层演练（基础 2 题 + 中档 1 题），下课前 3 分钟同桌互查并收集共性错题。`,
    layered_homework: `- 基础巩固组：教材课后基础题 3 道（预计 15 分钟）[页码待教师核实]\n- 重点提升组：基础 2 道 + 综合变式 2 道（预计 20 分钟）\n- 优势拓展组：综合变式 1 道 + 开放探究 1 道（预计 20 分钟）`,
    reflection_template: `课后反思（待填写）：1. 学生掌握最扎实的环节：___；2. 仍需下节课前 5 分钟复查的易错点：___。`,
    followup_plan:'十、后续跟进：课后根据实际答题记录填写需要再讲的题型、下次复查时间及反馈方式（待教师核实）。'
  };

  let generationMode = 'LOCAL_TEMPLATE';
  let llmNotice = '由本地教学结构引擎基于授权学情生成草稿（未调用外部模型，教材页码与原题已标明待教师核实）';

  if (payload.useLlm) {
    try {
      const llm = await callExternalLlm({
        systemPrompt: '你是中国中小学教研备课助手。严禁捏造教材页码或课标原文，无法核实处必须标注[待教师核实]。返回 JSON 对象，字段：objectives, key_difficulties, warmup, activities, board_design, questions, in_class_practice, layered_homework, reflection_template。',
        userPrompt: `请为${cls} ${sub}《${topic}》（${duration}分钟，教材：${textbook}）生成教案草稿。学情依据：${classContextNote}。教师补充资料：${sourceMaterial || '无'}。`
      });
      if (llm.usedExternal && llm.text) {
        const match = llm.text.match(/\{[\s\S]*\}/);
        if (match) {
          sections = { ...sections, ...JSON.parse(match[0]) };
          generationMode = 'EXTERNAL_LLM';
          llmNotice = `已由外部模型（${llm.model}）辅助润色生成，请教师审核后再使用`;
        }
      }
    } catch (err) {
      llmNotice = `外部模型不可用（${err.message}），已降级为本地结构化备课草稿`;
    }
  }

  const store = getAnalyticsStore();
  const rec = {
    prep_id: makeId('prp'),
    class_name: cls,
    subject: sub,
    topic,
    textbook_version: textbook,
    duration_min: duration,
    source_basis: sourceMaterial ? `教师提供资料（${sourceMaterial.slice(0, 80)}…）+ ${classContextNote}` : `未提供教材原文（已标注待核实）+ ${classContextNote}`,
    sections,
    generation_mode: generationMode,
    llm_notice: llmNotice,
    status: 'DRAFT', // DRAFT | REVIEWED | READY
    created_by: user.user_id,
    updated_at: new Date().toISOString()
  };
  store.lessonPreps.unshift(rec);
  appendAuditLog({ user, action: 'LESSON_PREP_GENERATE', resource: rec.prep_id, detail: `生成备课草稿：${cls} ${sub}《${topic}》` });
  persist();
  return rec;
}

function updateLessonPrep(prepId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.lessonPreps || []).find((p) => p.prep_id === prepId);
  if (!item) { const e = new Error('未找到备课草稿'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_LESSON_PREP');
  let nextTopic = null;
  if (Object.prototype.hasOwnProperty.call(patch, 'topic')) {
    if (typeof patch.topic !== 'string') { const e = new Error('教案课题需为 1 至 200 字'); e.statusCode = 400; throw e; }
    const trimmed = patch.topic.trim();
    if (!trimmed || trimmed.length > 200) { const e = new Error('教案课题需为 1 至 200 字'); e.statusCode = 400; throw e; }
    nextTopic = trimmed;
  }
  const topicChanged = nextTopic !== null && nextTopic !== item.topic;
  let sectionsChanged = false;
  if (patch.sections && typeof patch.sections === 'object' && !Array.isArray(patch.sections)) {
    const curSections = item.sections && typeof item.sections === 'object' ? item.sections : {};
    for (const [k, v] of Object.entries(patch.sections)) {
      if ((curSections[k] ?? '') !== (v ?? '')) {
        sectionsChanged = true;
        break;
      }
    }
  }
  const contentChanged = topicChanged || sectionsChanged;
  if (contentChanged && patch.status === 'READY') {
    const e = new Error('教案课题或正文已修改，请先保存为草稿再重新核查就绪');
    e.statusCode = 400;
    throw e;
  }
  if (topicChanged) item.topic = nextTopic;
  if (sectionsChanged) item.sections = { ...item.sections, ...patch.sections };
  if (contentChanged && item.status === 'READY' && !patch.status) item.status = 'DRAFT';
  if (['DRAFT', 'REVIEWED', 'READY'].includes(patch.status)) item.status = patch.status;
  item.revision = require('node:crypto').randomUUID();
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

function listAssignments({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.assignments || [])
    .filter((a) => canViewClassItem(user, a.class_name) && canViewSubjectItem(user, a.subject))
    .filter((a) => className === 'ALL' || a.class_name === className);
}

function createAssignment(payload, user) {
  const cls = String(payload.class_name || '').trim();
  const sub = String(payload.subject || '').trim();
  const title = String(payload.title || '').trim();
  if (!cls || !sub || !title) throw new Error('请填写班级、学科与作业名称');
  assertClassAccess(user, cls, 'CREATE_ASSIGNMENT');
  assertSubjectAccess(user, sub, 'CREATE_ASSIGNMENT');

  const store = getAnalyticsStore();
  const rec = {
    assignment_id: makeId('asg'),
    class_name: cls,
    subject: sub,
    title,
    tier_type: payload.tier_type || '分层组合任务', // 基础巩固 | 重点提升 | 综合应用 | 拓展练习 | 针对性补练 | 分层组合任务
    learning_goal: String(payload.learning_goal || '').trim(),
    estimated_minutes: Math.max(5, Number(payload.estimated_minutes) || 20),
    difficulty: payload.difficulty || '基础 + 中档',
    tasks_text: String(payload.tasks_text || '').trim(),
    answer_guide: String(payload.answer_guide || '').trim(),
    check_focus: String(payload.check_focus || '').trim(),
    completion_note: String(payload.completion_note || '尚未登记作业完成情况').trim(),
    created_by: user.user_id,
    created_at: new Date().toISOString()
  };
  store.assignments.unshift(rec);
  persist();
  return rec;
}

function updateAssignment(assignmentId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.assignments || []).find((a) => a.assignment_id === assignmentId);
  if (!item) { const e = new Error('未找到作业记录'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_ASSIGNMENT');
  ['title', 'tier_type', 'learning_goal', 'tasks_text', 'answer_guide', 'check_focus', 'completion_note'].forEach((k) => {
    if (typeof patch[k] === 'string') item[k] = patch[k].trim();
  });
  if (typeof patch.estimated_minutes === 'number') item.estimated_minutes = Math.max(5, patch.estimated_minutes);
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

/* ==================== 3.4 智能出题与确定性试卷审核 (§8.5) ==================== */
function parseDecimalToScaled(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num === 0) return { int: 0n, scale: 0 };
  let s = num.toString().trim().toLowerCase();
  let sign = 1n;
  if (s.startsWith('-')) { sign = -1n; s = s.slice(1); }
  else if (s.startsWith('+')) { s = s.slice(1); }
  let exp = 0;
  const eIdx = s.indexOf('e');
  if (eIdx !== -1) {
    exp = parseInt(s.slice(eIdx + 1), 10);
    s = s.slice(0, eIdx);
  }
  const dotIdx = s.indexOf('.');
  let fracLen = 0;
  let digits = s;
  if (dotIdx !== -1) {
    fracLen = s.length - dotIdx - 1;
    digits = s.slice(0, dotIdx) + s.slice(dotIdx + 1);
  }
  let scale = fracLen - exp;
  let intVal = BigInt(digits || '0') * sign;
  if (scale < 0) {
    intVal *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { int: intVal, scale };
}

function scaledToString(intVal, scale) {
  if (intVal === 0n) return '0';
  const neg = intVal < 0n;
  let s = (neg ? -intVal : intVal).toString();
  if (scale > 0) {
    if (s.length <= scale) s = '0'.repeat(scale - s.length + 1) + s;
    const whole = s.slice(0, s.length - scale);
    const frac = s.slice(s.length - scale).replace(/0+$/, '');
    s = frac ? `${whole}.${frac}` : whole;
  }
  return neg ? `-${s}` : s;
}

function sumDecimalValues(values) {
  const parts = values.map(parseDecimalToScaled);
  const maxScale = parts.reduce((m, p) => (p.scale > m ? p.scale : m), 0);
  let total = 0n;
  for (const p of parts) {
    total += p.int * (10n ** BigInt(maxScale - p.scale));
  }
  return Number(scaledToString(total, maxScale));
}

function diffDecimalValues(a, b) {
  const pa = parseDecimalToScaled(a);
  const pb = parseDecimalToScaled(b);
  const scale = Math.max(pa.scale, pb.scale);
  const diffInt = pa.int * (10n ** BigInt(scale - pa.scale)) - pb.int * (10n ** BigInt(scale - pb.scale));
  const str = scaledToString(diffInt, scale);
  return { int: diffInt, num: Number(str), str };
}

function reviewAssessmentDeterministic(assessment) {
  const issues = [];
  const items = Array.isArray(assessment.items) ? assessment.items : [];
  const declaredTotal = Number(assessment.total_score) || 0;

  if (!items.length) {
    issues.push({ level: 'error', code: 'NO_ITEMS', message: '试卷尚未包含任何题目，无法通过审核。' });
  }

  // 1. 各题分值与总分一致性（确定性核算，定点十进制累加，仅容忍浮点机器误差）
  const sumPoints = sumDecimalValues(items.map((it) => Number(it.points) || 0));
  const scoreDiff = diffDecimalValues(sumPoints, declaredTotal);
  const machineEps = 4 * Number.EPSILON * Math.max(1, Math.abs(sumPoints), Math.abs(declaredTotal));
  if (declaredTotal <= 0) {
    issues.push({ level: 'error', code: 'INVALID_TOTAL', message: '试卷总分必须大于 0。' });
  } else if (scoreDiff.int !== 0n && Math.abs(scoreDiff.num) > machineEps) {
    issues.push({
      level: 'error',
      code: 'SCORE_SUM_MISMATCH',
      message: `各题分值之和（${sumPoints} 分）与试卷标称总分（${declaredTotal} 分）不一致，相差 ${scoreDiff.int > 0n ? '+' : ''}${scoreDiff.str} 分。`
    });
  }

  // 2. 题干重复检测
  const seenStems = new Map();
  const allStudents = listAllStudentsPii();

  items.forEach((it, idx) => {
    const no = it.no || `第${idx + 1}题`;
    const stem = String(it.stem || '').trim();
    const answer = String(it.answer || '').trim();
    const analysis = String(it.analysis || '').trim();
    const points = Number(it.points);

    if (!stem || stem.length < 4) {
      issues.push({ level: 'error', code: 'EMPTY_STEM', message: `${no} 题干缺失或条件不完整。` });
    } else {
      const norm = stem.replace(/\s+/g, '');
      if (seenStems.has(norm)) {
        issues.push({ level: 'error', code: 'DUPLICATE_ITEM', message: `${no} 与 ${seenStems.get(norm)} 题干完全重复。` });
      } else {
        seenStems.set(norm, no);
      }
    }

    if (!(points > 0)) {
      issues.push({ level: 'error', code: 'INVALID_ITEM_POINTS', message: `${no} 分值必须大于 0。` });
    }

    if (!answer) {
      issues.push({ level: 'error', code: 'MISSING_ANSWER', message: `${no} 缺少参考答案。` });
    }

    // 选择题选项与答案一致性校验
    if(it.type==='选择题'&&(!Array.isArray(it.options)||it.options.length<2))issues.push({level:'error',code:'CHOICE_OPTIONS_MISSING',message:no+'（选择题）至少需要两个实际选项。'});
    if (it.type === '选择题' && Array.isArray(it.options) && it.options.length > 0) {
      const validKeys = it.options.map((_, oi) => String.fromCharCode(65 + oi));
      const cleanAns = answer.toUpperCase().replace(/[^A-Z]/g, '');
      if (!cleanAns) {
        issues.push({ level: 'error', code: 'CHOICE_NO_KEY', message: `${no}（选择题）未标明有效选项字母。` });
      } else if (cleanAns.length > 1 && !/多选/.test(it.type)) {
        issues.push({ level: 'error', code: 'CHOICE_MULTI_ANSWER', message: `${no}（单选题）参考答案包含多个选项（${cleanAns}），请核查是否存在多解。` });
      } else if (!validKeys.includes(cleanAns[0])) {
        issues.push({ level: 'error', code: 'CHOICE_OUT_OF_RANGE', message: `${no} 参考答案「${cleanAns}」超出可选范围（${validKeys.join('/')}）。` });
      }
    }

    // 简单算术/答案与解析冲突检查（若解析中明确写「选X」或「答案为X」且与参考答案冲突）
    if (answer && analysis) {
      const mChoice = analysis.match(/(?:故选|答案为|正确答案[为是]?)\s*([A-D])\b/i);
      if (mChoice && /^[A-D]$/i.test(answer) && mChoice[1].toUpperCase() !== answer.toUpperCase()) {
        issues.push({
          level: 'error',
          code: 'ANSWER_ANALYSIS_CONFLICT',
          message: `${no} 参考答案（${answer.toUpperCase()}）与解析结论（${mChoice[1].toUpperCase()}）冲突！`
        });
      }
    }

    // 题目来源标注检查
    if (!['教师原题', '授权题库', '改编题目', 'AI原创(待复核)'].includes(it.source_kind)) {
      issues.push({ level: 'warn', code: 'UNLABELED_SOURCE', message: `${no} 未明确标明题目来源类别（原题/授权题库/改编/AI原创）。` });
    }
    if (it.source_kind === 'AI原创(待复核)') {
      issues.push({ level: 'warn', code: 'AI_NEEDS_REVIEW', message: `${no} 为 AI 原创草稿，正式使用前需教师逐题核验严谨性。` });
    }

    // 检测是否混入未授权学生姓名
    const combined = `${stem} ${analysis}`;
    const leaked = allStudents.find((s) => s.real_name && combined.includes(s.real_name));
    if (leaked) {
      issues.push({ level: 'error', code: 'STUDENT_PII_IN_PAPER', message: `${no} 文本中包含学生姓名「${leaked.real_name}」，试卷中严禁出现真实/未授权学生个人信息。` });
    }
  });

  const errorCount = issues.filter((i) => i.level === 'error').length;
  const warnCount = issues.filter((i) => i.level === 'warn').length;
  return {
    passed_deterministic: errorCount === 0,
    can_auto_approve: false, // 强规则：所有试卷正式使用前必须由教师人工审核，绝不自动批准
    sum_points: sumPoints,
    declared_total: declaredTotal,
    item_count: items.length,
    error_count: errorCount,
    warn_count: warnCount,
    issues,
    checked_at: new Date().toISOString()
  };
}

function listAssessments({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.assessments || [])
    .filter((a) => canViewClassItem(user, a.class_name) && canViewSubjectItem(user, a.subject))
    .filter((a) => className === 'ALL' || a.class_name === className)
    .map((a) => ({ ...a, review: reviewAssessmentDeterministic(a) }));
}

function createAssessment(payload, user) {
  const cls = String(payload.class_name || (user.allowed_classes.includes('*') ? getAnalyticsStore().classes[0] : user.allowed_classes[0])).trim();
  const sub = String(payload.subject || (user.allowed_subjects.includes('*') ? '数学' : user.allowed_subjects[0])).trim();
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('请填写试卷或练习名称');
  assertClassAccess(user, cls, 'CREATE_ASSESSMENT');
  assertSubjectAccess(user, sub, 'CREATE_ASSESSMENT');

  const items = Array.isArray(payload.items)?payload.items:[];

  const totalScore = Number(payload.total_score) || sumDecimalValues(items.map((x) => Number(x.points) || 0));
  const store = getAnalyticsStore();
  const rec = {
    assessment_id: makeId('asm'),
    class_name: cls,
    subject: sub,
    title,
    textbook_version: String(payload.textbook_version || '人教版（待教师核对）').trim(),
    scope: String(payload.scope || '单元复习').trim(),
    total_score: totalScore,
    duration_min: Number(payload.duration_min) || 30,
    difficulty_target: payload.difficulty_target || '基础 60% / 中档 30% / 拓展 10%',
    items,
    teacher_approved: false, // 永远不得自动批准
    created_by: user.user_id,
    updated_at: new Date().toISOString()
  };
  const review = reviewAssessmentDeterministic(rec);
  store.assessments.unshift(rec);
  appendAuditLog({ user, action: 'ASSESSMENT_CREATE', resource: rec.assessment_id, detail: `创建试卷草稿「${title}」（审核错误 ${review.error_count} 项）` });
  persist();
  return { ...rec, review };
}

function reviewAndUpdateAssessment(assessmentId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.assessments || []).find((a) => a.assessment_id === assessmentId);
  if (!item) { const e = new Error('未找到试卷草稿'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_ASSESSMENT');

  const changed=(typeof patch.title==='string'&&patch.title.trim()!==item.title)||(typeof patch.total_score==='number'&&patch.total_score!==item.total_score)||(typeof patch.duration_min==='number'&&patch.duration_min!==item.duration_min)||Array.isArray(patch.items);
  if(changed&&patch.teacher_approved===true)throw Error('先保存修改，再重新进行人工审定');
  if(changed){item.teacher_approved=false;item.approved_at=null;item.approved_by=null;}
  if (typeof patch.title === 'string') item.title = patch.title.trim();
  if (typeof patch.total_score === 'number') item.total_score = patch.total_score;
  if (typeof patch.duration_min === 'number') item.duration_min = patch.duration_min;
  if (Array.isArray(patch.items)) {
    item.items = patch.items;
    item.teacher_approved = false; // 修改题目后必须重新人工审核
  }
  const review = reviewAssessmentDeterministic(item);
  if (patch.teacher_approved === true) {
    if (!review.passed_deterministic) {
      throw new Error(`试卷存在 ${review.error_count} 项确定性校验错误，修正后方可由教师审核通过`);
    }
    item.teacher_approved = true;item.approved_by=user.user_id;item.approved_at=new Date().toISOString();
    appendAuditLog({ user, action: 'ASSESSMENT_APPROVE', resource: item.assessment_id, detail: `教师人工审核通过试卷「${item.title}」` });
  } else if (patch.teacher_approved === false) {
    item.teacher_approved = false;
    item.approved_at = null;
    item.approved_by = null;
  }
  item.revision = require('node:crypto').randomUUID();
  item.updated_at = new Date().toISOString();
  persist();
  return { ...item, review };
}

/* ==================== 3.5 教师知识库与受控变量安全复用 (§8.3 & T55) ==================== */
function listResources({ user, q = '', category = 'ALL' }) {
  const store = getAnalyticsStore();
  const kw = String(q || '').trim().toLowerCase();
  return (store.resources || [])
    .filter(r=>user.role_code==='school_admin'||(r.class_name&&r.class_name!=='ALL'&&canAccessClass(user,r.class_name)&&r.subject&&r.subject!=='ALL'&&canAccessSubject(user,r.subject)&&(r.owner_user_id===user.user_id||r.shared===true)))
    .filter((r) => category === 'ALL' || r.category === category)
    .filter((r) => !kw || String(r.title||'').toLowerCase().includes(kw) || String(r.content||'').toLowerCase().includes(kw) || (Array.isArray(r.tags)?r.tags:[]).some(t=>String(t).toLowerCase().includes(kw)));
}

function createResource(payload, user) {
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('请输入知识库文档标题');
  const store = getAnalyticsStore();
  const rec = {
    resource_id: makeId('res'),
    title,
    category: payload.category || '教案', // 教案 | 教学计划 | 家长会发言稿 | 班会材料 | 沟通模板 | 教学反思 | 教研记录
    subject: payload.subject || (user.allowed_subjects.includes('*') ? '通用' : user.allowed_subjects[0]),
    tags: Array.isArray(payload.tags) ? payload.tags : String(payload.tags || '').split(/[,，\s]+/).filter(Boolean),
    content: String(payload.content || '').trim(),
    shared: !!payload.shared,
    starred: !!payload.starred,
    owner_user_id: user.user_id,
    owner_name: user.display_name,
    version: 1,
    updated_at: new Date().toISOString()
  };
  store.resources.unshift(rec);
  persist();
  return rec;
}

function reuseResourceWithBinding(resourceId, { className = '', studentUid = null, examTitle = '' }, user) {
  const store = getAnalyticsStore();
  const res = (store.resources || []).find((r) => r.resource_id === resourceId);
  if (!res) { const e = new Error('未找到知识库文档'); e.statusCode = 404; throw e; }

  let targetStudentName = '【待绑定学生】';
  if (studentUid) {
    const pii = assertStudentAccess(user, studentUid, 'REUSE_RESOURCE');
    targetStudentName = pii.real_name;
    if (!className) className = pii.class_name;
  } else if (className && className !== 'ALL') {
    assertClassAccess(user, className, 'REUSE_RESOURCE');
  }

  // 只扫描原文。先识别占位符，再取当前位置最长的名册姓名，写入的新文本不二次替换。
  const fields = new Map([
    ['{{学生姓名}}', targetStudentName],
    ['{{班级}}', className || '【待绑定班级】'],
    ['{{考试名称}}', examTitle || '【待绑定考试】']
  ]);
  const names = new Map();
  for (const st of listAllStudentsPii()) {
    if (!st.real_name || !canAccessClass(user, st.class_name)) continue;
    let node = names;
    for (let k = 0; k < st.real_name.length; k++) {
      const ch = st.real_name[k];
      if (!node.has(ch)) node.set(ch, new Map());
      node = node.get(ch);
    }
    node.set(null, st.real_name);
  }
  const text = res.content;
  let bound = '', strippedOldNames = 0;
  for (let i = 0; i < text.length;) {
    if (text.startsWith('{{', i)) {
      const key = [...fields.keys()].find(k => text.startsWith(k, i));
      if (key) {
        bound += fields.get(key);
        i += key.length;
        continue;
      }
    }
    let node = names, matched = '';
    for (let j = i; j < text.length && node.has(text[j]); j++) {
      node = node.get(text[j]);
      if (node.has(null)) matched = node.get(null);
    }
    if (matched) {
      if (matched !== targetStudentName) strippedOldNames++;
      bound += targetStudentName;
      i += matched.length;
    } else {
      bound += text[i++];
    }
  }

  return {
    resource_id: res.resource_id,
    title: res.title,
    bound_class: className,
    bound_student: studentUid ? targetStudentName : null,
    stripped_old_names: strippedOldNames,
    content: bound
  };
}

function deleteResource(resourceId, user) {
  const store = getAnalyticsStore();
  const item = (store.resources || []).find((r) => r.resource_id === resourceId);
  if (!item) { const e = new Error('未找到该文档'); e.statusCode = 404; throw e; }
  if (item.owner_user_id !== user.user_id && user.role_code !== 'school_admin') {
    const e = new Error('权限不足：仅文档创建者或管理员可删除'); e.statusCode = 403; throw e;
  }
  store.resources = store.resources.filter((r) => r.resource_id !== resourceId);
  persist();
  return { ok: true };
}

/* ==================== 4. 班级事务（点名考勤 / 请假 / 班会活动 / 值日 / 教师协作 / 成长记录 / 班级周报） ==================== */
function getAttendance({ user, className, date = isoToday(), session = '早自习/全日' }) {
  if(className==='ALL') {
    const groups=listAllClasses(user).map(cls=>getAttendance({user,className:cls,date,session}));
    const summary={total:0,unrecorded:0,present:0,late:0,early_leave:0,leave:0,absent:0,pending:0};
    groups.forEach(g=>Object.keys(summary).forEach(k=>summary[k]+=g.summary[k]||0));
    return {className:'全部授权班级',date,session,summary,records:groups.flatMap(g=>g.records.map(r=>({...r,class_name:g.className}))),history:[],groups};
  }
  const cls = className || (listAllClasses(user)[0] || '');
  if (!cls) return { className: '', date, session, records: [], summary: { total: 0, unrecorded: 0, present: 0, late: 0, leave: 0, absent: 0, other: 0 }, history: [] };
  assertClassAccess(user, cls, 'READ_ATTENDANCE');

  const store = getAnalyticsStore();
  const key = `${cls}|${date}|${session}`;
  const bucket = store.attendance?.[key] || { marks: {}, history: [] };
  const stuList = listAllStudentsPii().filter((s) => s.class_name === cls);

  const records = stuList.map((st) => {
    const m = bucket.marks?.[st.student_uid];
    // 强制原则：未点名默认为 UNRECORDED，绝不自动假设全班出勤！
    const status = m?.status && ATTENDANCE_STATUSES.includes(m.status) ? m.status : 'UNRECORDED';
    return {
      student_uid: st.student_uid,
      student_no: st.student_no,
      real_name: st.real_name,
      status,
      statusLabel: ATTENDANCE_LABELS[status],
      note: m?.note || '',
      updated_at: m?.updated_at || null
    };
  });

  const countOf = (st) => records.filter((r) => r.status === st).length;
  return {
    className: cls,
    date,
    session,
    records,
    summary: {
      total: records.length,
      unrecorded: countOf('UNRECORDED'),
      present: countOf('PRESENT'),
      late: countOf('LATE'),
      early_leave: countOf('EARLY_LEAVE'),
      leave: countOf('LEAVE'),
      absent: countOf('ABSENT'),
      pending: countOf('PENDING')
    },
    history: bucket.history || []
  };
}

function saveAttendance({ user, className, date = isoToday(), session = '早自习/全日', marks = [] }) {
  if (!isHomeroomOrAdmin(user)) {
    const err = new Error('权限不足：班级日常考勤点名仅限班主任、年级组长或学校管理员操作');
    err.statusCode = 403;
    throw err;
  }
  assertClassAccess(user, className, 'SAVE_ATTENDANCE');
  const store = getAnalyticsStore();
  if (!store.attendance) store.attendance = {};
  const key = `${className}|${date}|${session}`;
  if (!store.attendance[key]) store.attendance[key] = { marks: {}, history: [] };

  const validStudentIds = new Set(listAllStudentsPii().filter((s) => s.class_name === className).map((s) => s.student_uid));
  let updatedCount = 0;
  marks.forEach((m) => {
    if (!validStudentIds.has(m.student_uid)) return;
    const status = ATTENDANCE_STATUSES.includes(m.status) ? m.status : 'UNRECORDED';
    const prior=store.attendance[key].marks[m.student_uid];
    if(prior?.leave_id&&status==='LEAVE'){updatedCount++;return;}
    store.attendance[key].marks[m.student_uid] = {
      status,
      note: Object.hasOwn(m, 'note') ? String(m.note || '').trim() : (prior?.note || ''),
      updated_by: user.user_id,
      updated_at: new Date().toISOString()
    };
    updatedCount++;
  });

  store.attendance[key].history.unshift({
    operator: user.display_name,
    count: updatedCount,
    at: new Date().toISOString()
  });
  if (store.attendance[key].history.length > 20) store.attendance[key].history = store.attendance[key].history.slice(0, 20);
  appendAuditLog({ user, action: 'ATTENDANCE_SAVE', resource: key, detail: `登记 ${className} ${date} 考勤 ${updatedCount} 人` });
  persist();
  return getAttendance({ user, className, date, session });
}

function listLeaves({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.leaveRequests || [])
    .filter((l) => canAccessClass(user, l.class_name))
    .filter((l) => className === 'ALL' || l.class_name === className)
    .map((l) => ({
      ...l,proof:isHomeroomOrAdmin(user)?(l.proof||null):null,
      student_name: getStudentPii(l.student_uid)?.real_name || '已归档学生'
    }));
}

function createLeave(payload, user) {
  if (!isHomeroomOrAdmin(user)) {
    const err = new Error('权限不足：请假登记仅限班主任或管理员操作'); err.statusCode = 403; throw err;
  }
  const pii = assertStudentAccess(user, payload.student_uid, 'CREATE_LEAVE');
  const startDate = payload.start_date || isoToday();
  const endDate=payload.end_date||startDate;
  if(endDate<startDate)throw new Error('结束日期不能早于开始日期');
  const proof=payload.proof||null;
  if(proof&&(!proof.name||!String(proof.data||'').startsWith('data:')||proof.data.length>500000))throw new Error('证明材料无效或超出350KB');
  const store=getAnalyticsStore();
  const rec = {
    leave_id: makeId('lv'),
    student_uid: pii.student_uid,
    class_name: pii.class_name,
    leave_type: payload.leave_type || '事假', // 事假 | 病假(仅简述) | 公假
    start_date: startDate,
    end_date: endDate,
    note: String(payload.note || '').trim().slice(0, 120), proof, // 仅限本地必要证明，不收集详细病史
    status: 'APPROVED', // PENDING | APPROVED | RETURNED
    returned: false,
    created_by: user.user_id,
    created_at: new Date().toISOString()
  };
  store.leaveRequests.unshift(rec);

  // 全部授权请假日期联动；若教师已有真实点名结果，拒绝静默覆盖。
  if (!store.attendance) store.attendance = {};
  const dates=[];for(let ms=Date.parse(startDate+'T00:00:00Z');ms<=Date.parse(endDate+'T00:00:00Z');ms+=86400000)dates.push(new Date(ms).toISOString().slice(0,10));
  if(!dates.length||dates.length>366)throw Error('无效的请假日期范围');
  for(const day of dates){
    const attKey=`${pii.class_name}|${day}|早自习/全日`;
    const mark=store.attendance[attKey]?.marks?.[pii.student_uid];
    if(mark&&mark.status!=='UNRECORDED')throw Error(day+' 已有考勤或请假记录，请先核对，系统不会覆盖真实登记');
  }
  for(const day of dates){
    const attKey=`${pii.class_name}|${day}|早自习/全日`;
    if(!store.attendance[attKey])store.attendance[attKey]={marks:{},history:[]};
    store.attendance[attKey].marks[pii.student_uid]={status:'LEAVE',note:`${rec.leave_type}（请假单联动）`,leave_id:rec.leave_id,updated_by:user.user_id,updated_at:new Date().toISOString()};
  }
  appendAuditLog({ user, action: 'LEAVE_CREATE', resource: rec.leave_id, detail: `登记请假并联动 ${dates.length} 天考勤` });
  persist();
  return { ...rec, student_name: pii.real_name };
}

function updateLeave(leaveId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.leaveRequests || []).find((l) => l.leave_id === leaveId);
  if (!item) { const e = new Error('未找到请假记录'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_LEAVE');
  if(!isHomeroomOrAdmin(user))throw new Error('请假返校确认仅限班主任或管理员');
  if (patch.returned !== true || (patch.status && patch.status !== 'RETURNED')) throw new Error('请通过确认返校操作更新');
  if (['start_date','end_date'].some(field => Object.hasOwn(patch, field) && patch[field] !== item[field])) {
    const error = new Error('确认返校时不能同时更改请假日期，请核对原请假单。');
    error.statusCode = 400;
    throw error;
  }
  if (!item.returned) {
    item.returned = true;
    item.status = 'RETURNED';
    item.returned_at = new Date().toISOString();
    const today = isoToday();
    for (const [key,bucket] of Object.entries(store.attendance || {})) {
      const [cls,date] = key.split('|');
      const mark = bucket.marks[item.student_uid];
      if (cls === item.class_name && date >= today && mark?.leave_id === item.leave_id && mark.status === 'LEAVE') delete bucket.marks[item.student_uid];
    }
  }
  item.updated_at = new Date().toISOString();
  persist();
  return { ...item, student_name: getStudentPii(item.student_uid)?.real_name || '已归档学生' };
}

function listActivities({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.classActivities || [])
    .filter((a) => canAccessClass(user, a.class_name))
    .filter((a) => className === 'ALL' || a.class_name === className);
}

function createActivity(payload, user) {
  const cls = payload.class_name || listAllClasses(user)[0];
  assertClassAccess(user, cls, 'CREATE_ACTIVITY');
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('请输入班会或活动名称');
  const store = getAnalyticsStore();
  const rec = {
    activity_id: makeId('act'),
    class_name: cls,
    title,
    kind: payload.kind || '主题班会',
    date: payload.date || isoToday(),
    owner: String(payload.owner || user.display_name).trim(),
    outline: String(payload.outline || '').trim(),
    summary: String(payload.summary || '').trim(),
    status: payload.status || 'PLANNED', // PLANNED | COMPLETED
    created_by: user.user_id,
    created_at: new Date().toISOString()
  };
  store.classActivities.unshift(rec);
  persist();
  return rec;
}

function updateActivity(activityId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.classActivities || []).find((a) => a.activity_id === activityId);
  if (!item) { const e = new Error('未找到活动记录'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_ACTIVITY');
  for (const field of ['title', 'date', 'outline', 'kind', 'owner', 'summary']) {
    if (typeof patch[field] === 'string') item[field] = patch[field].trim();
  }
  if (['PLANNED', 'COMPLETED'].includes(patch.status)) item.status = patch.status;
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

function listDuties({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.dutySchedules || [])
    .filter((d) => canAccessClass(user, d.class_name))
    .filter((d) => className === 'ALL' || d.class_name === className)
    .map((d) => ({
      ...d,
      member_names: (d.student_uids || []).map((uid) => getStudentPii(uid)?.real_name || uid)
    }));
}

function createDuty(payload, user) {
  const cls = payload.class_name || listAllClasses(user)[0];
  assertClassAccess(user, cls, 'CREATE_DUTY');
  const store = getAnalyticsStore();
  const rec = {
    duty_id: makeId('dty'),
    class_name: cls,
    group_name: String(payload.group_name || '值日小组').trim(),
    duty_day: String(payload.duty_day || '周一').trim(),
    rotation_rule: String(payload.rotation_rule || '按周轮换').trim(),
    student_uids: Array.isArray(payload.student_uids) ? payload.student_uids : [],
    completed: payload.completed === true,
    updated_at: new Date().toISOString()
  };
  store.dutySchedules.push(rec);
  persist();
  return { ...rec, member_names: rec.student_uids.map((uid) => getStudentPii(uid)?.real_name || uid) };
}

function updateDuty(dutyId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.dutySchedules || []).find((d) => d.duty_id === dutyId);
  if (!item) { const e = new Error('未找到值日安排'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_DUTY');
  if (typeof patch.completed === 'boolean') item.completed = patch.completed;
  for (const field of ['duty_day', 'group_name', 'rotation_rule']) {
    if (typeof patch[field] === 'string') item[field] = patch[field].trim();
  }
  if (Array.isArray(patch.student_uids)) item.student_uids = [...patch.student_uids];
  item.updated_at = new Date().toISOString();
  persist();
  return { ...item, member_names: (item.student_uids || []).map((uid) => getStudentPii(uid)?.real_name || uid) };
}

/* ==================== 4.5 班主任与任课教师协作 (§9.4 & T34) ==================== */
function listCollabs({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.teacherCollabs || [])
    .filter((c) => {
      if (user.role_code === 'school_admin') return true;
      if (!canAccessClass(user,c.class_name)||!canAccessSubject(user,c.subject)||(!user.allowed_subjects.includes('*')&&!user.allowed_subjects.includes(c.subject))) return false;
      if (user.role_code === 'homeroom_teacher' || user.role_code === 'grade_lead') return true;
      // 任课教师仅能查看自己发起、发给自己或自己授权学科的协作事项
      return c.from_user_id === user.user_id || c.to_user_id === user.user_id;
    })
    .filter((c) => className === 'ALL' || c.class_name === className)
    .map((c) => ({
      ...c,
      student_name: c.student_uid&&getStudentPii(c.student_uid)?.class_name===c.class_name&&canAccessClass(user,c.class_name)?getStudentPii(c.student_uid).real_name:null
    }));
}

function createCollab(payload, user) {
  const cls = payload.class_name || listAllClasses(user)[0];
  assertClassAccess(user, cls, 'CREATE_COLLAB');
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('请填写协作事项标题');
  if (payload.student_uid) assertStudentAccess(user, payload.student_uid, 'CREATE_COLLAB');

  const store = getAnalyticsStore();
  const targetUser = store.users.find((u) => u.user_id === payload.to_user_id) || null;
  const rec = {
    collab_id: makeId('clb'),
    class_name: cls,
    subject: payload.subject || (user.allowed_subjects.includes('*') ? '全科' : user.allowed_subjects[0]),
    title,
    detail: String(payload.detail || '').trim(),
    shared_scope: String(payload.shared_scope || '仅共享与本协作相关的课堂表现与学科跟进项（不含私人备注及家校正文）').trim(),
    student_uid: payload.student_uid || null,
    from_user_id: user.user_id,
    from_name: user.display_name,
    to_user_id: targetUser.user_id,
    to_name: targetUser.display_name,
    due_date: payload.due_date || localDay(5),
    status: 'OPEN', // OPEN | IN_PROGRESS | FEEDBACK | CLOSED
    feedback: '',
    created_at: new Date().toISOString()
  };
  store.teacherCollabs.unshift(rec);
  store.notifications.unshift({
    notif_id: makeId('ntf'),
    target_user_id: rec.to_user_id,
    class_name: cls,
    subject:rec.subject,
    title: `收到教师协作：${title}`,
    detail: `${user.display_name} 发起了「${cls} · ${rec.subject}」协作事项`,
    view: 'class-affairs',
    read: false,
    created_at: new Date().toISOString()
  });
  appendAuditLog({ user, action: 'COLLAB_CREATE', resource: rec.collab_id, detail: `发起教师协作「${title}」→ ${rec.to_name}` });
  persist();
  return { ...rec, student_name: rec.student_uid ? getStudentPii(rec.student_uid)?.real_name : null };
}

function updateCollab(collabId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.teacherCollabs || []).find((c) => c.collab_id === collabId);
  if (!item) { const e = new Error('未找到协作事项'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_COLLAB');
  if (item.status === 'CLOSED') {
    const e = new Error('该协作事项已结案，不可再修改状态或提交反馈');
    e.statusCode = 409;
    throw e;
  }
  const hasFeedback = Object.prototype.hasOwnProperty.call(patch, 'feedback');
  const fb = typeof patch.feedback === 'string' ? patch.feedback.trim() : '';
  if (patch.status === 'FEEDBACK' && !fb) {
    const e = new Error('请填写有效的协作反馈内容');
    e.statusCode = 400;
    throw e;
  }
  if (hasFeedback && !fb && patch.status !== 'CLOSED') {
    const e = new Error('协作反馈内容不能为空');
    e.statusCode = 400;
    throw e;
  }
  if (['OPEN', 'IN_PROGRESS', 'FEEDBACK', 'CLOSED'].includes(patch.status)) item.status = patch.status;
  if (fb) item.feedback = fb;
  item.updated_by = user.display_name;
  item.updated_at = new Date().toISOString();
  persist();
  return { ...item, student_name: item.student_uid ? getStudentPii(item.student_uid)?.real_name : null };
}

/* ==================== 4.6 学生成长记录 (§7.4) ==================== */
function listGrowthNotes({ user, studentUid }) {
  assertStudentAccess(user, studentUid, 'READ_GROWTH_NOTES');
  const store = getAnalyticsStore();
  return sortGrowthNotes((store.studentGrowthNotes || []).filter((n) => n.student_uid === studentUid&&(user.allowed_subjects.includes('*')||n.owner_user_id===user.user_id&&user.allowed_subjects.includes(n.subject))));
}

function createGrowthNote(payload, user) {
  const pii = assertStudentAccess(user, payload.student_uid, 'CREATE_GROWTH_NOTE');
  const content = String(payload.content || '').trim();
  if (!content) throw new Error('请输入客观成长观察记录');
  const forbiddenLabels = ['问题学生', '懒惰', '智力不足', '笨', '家庭教育缺失', '无可救药'];
  const hit = forbiddenLabels.find((w) => content.includes(w));
  if (hit) {
    throw new Error(`成长记录需坚持客观尊重原则，请避免使用标签化词语「${hit}」，改为描述可观察的具体行为与事实`);
  }
  const store = getAnalyticsStore();
  const rec = {
    note_id: makeId('grw'),
    student_uid: pii.student_uid,
    class_name: pii.class_name,
    subject: payload.subject|| (user.allowed_subjects.includes('*')?'ALL':user.allowed_subjects.length===1?user.allowed_subjects[0]:''),owner_user_id:user.user_id,
    category: payload.category || '课堂表现', // 课堂表现 | 任务完成 | 阶段进步 | 活动成果 | 教师支持 | 复查结果
    date: payload.date || isoToday(),
    content,
    next_check_date: payload.next_check_date || '',
    created_by: user.display_name,
    created_at: new Date().toISOString()
  };
  if(!rec.subject||rec.subject!=='ALL'&&!canAccessSubject(user,rec.subject)||rec.subject==='ALL'&&!user.allowed_subjects.includes('*'))throw Object.assign(Error('请为成长记录选择授权学科'),{statusCode:403});
  store.studentGrowthNotes.unshift(rec);
  persist();
  return rec;
}

/* ==================== 4.7 班级周报（内部工作版 vs 班级群公开脱敏版，§9.1 & T33） ==================== */
function buildClassWeeklyReport({ user, className = 'ALL', mode = 'public', examId = null }) {
  const authClasses = listAllClasses(user);
  const cls=className||'ALL';
  assertClassAccess(user,cls,'CLASS_WEEKLY_REPORT');
  const scopeLabel=cls==='ALL'?'全部授权班级（'+authClasses.length+'班）':cls;

  const today = isoToday();
  const att = getAttendance({ user, className: cls, date: today });
  const week=localWeek(today);
  const leaves = listLeaves({ user, className: cls }).filter(l=>l.start_date<=week.end && (l.end_date||l.start_date)>=week.start);
  const activities = listActivities({ user, className: cls })
    .filter(a=>week.contains(a.date)).sort((a,b)=>a.date.localeCompare(b.date));
  const todos = listTodos({ user, className: cls }).filter(t=>t.status!=='CANCELLED' && week.contains(t.due_date));
  const pending=todos.filter(t=>t.status!=='DONE');
  const resolvedExamId = examId || getLatestExamId(cls,user);
  const analysis = resolvedExamId ? getClassAnalysis(resolvedExamId, 'ALL', { user, className: cls }) : null;
  const isPublic = mode === 'public';

  const paragraphs = [];
  paragraphs.push(
    `一、本周班级概况（${scopeLabel} · ${week.start} 至 ${week.end}）：按截止日期统计，已完成 ${todos.length-pending.length} 项，待跟进 ${pending.length} 项。`
  );

  // 考勤严格区分未记录
  const attLine = att.summary.unrecorded === att.summary.total
    ? `二、考勤与请假情况：今日（${today}）尚未完成点名登记（未记录 ${att.summary.unrecorded} 人，系统不自动假定全勤）；本周涉及请假 ${leaves.length} 人次。`
    : `二、考勤与请假情况：今日已登记出勤 ${att.summary.present} 人、迟到 ${att.summary.late} 人、请假 ${att.summary.leave} 人、缺勤 ${att.summary.absent} 人、未记录 ${att.summary.unrecorded} 人；本周涉及请假 ${leaves.length} 人次${!isPublic && leaves.length ? `（内部明细：${leaves.slice(0, 5).map((l) => `${l.student_name} ${l.leave_type} ${l.start_date}`).join('；')}）` : ''}。`;
  paragraphs.push(attLine);

  if (analysis && !analysis.empty&&!analysis.overview.presentCount)paragraphs.push('三、教学与学情概况：本次暂无实考成绩。');else if (analysis && !analysis.empty) {
    const top=analysis.strongestSubjects[0],bottom=analysis.weakestSubjects[0];
    const contrast=top && bottom && top.avgRate>bottom.avgRate
      ? `${top.subject}的平均得分率较高，下周可重点复盘${bottom.subject}的共性错题。`
      : '请结合实际答卷安排后续练习。';
    paragraphs.push(
      `三、教学与学情概况：${examId?'所选测评':'最近一次测评'}「${analysis.exam.title}」（${analysis.exam.exam_date}）全班综合平均得分率 ${analysis.overview.avgRate}%，及格率 ${analysis.overview.passRate}%。${contrast}`
    );
  } else {
    paragraphs.push('三、教学与学情概况：本周暂无新导入的考试数据，日常教学按教学计划稳步推进。');
  }

  paragraphs.push(
    `四、班会与集体活动：${activities.length ? activities.map((a) => `「${a.title}」（${a.date}，${a.status === 'COMPLETED' ? '已完成' : '计划中'}）`).join('；') : '本周暂无登记的专题班会活动。'}`
  );

  paragraphs.push(
    isPublic
      ? '五、下周家校协同建议：请家长关注孩子作息与基础作业订正节奏，鼓励孩子总结本周一处做得好的细节；如需一对一交流学习情况，欢迎随时与任课老师单独联系。（本公开版已自动隐藏学生个人姓名、成绩及敏感信息）'
      : `五、下周内部跟进重点（仅校内教师可见）：优先处理 ${pending.slice(0, 3).map((t) => `「${t.title}」`).join('、') || '常规教学复盘'}，并同步完成任课教师协作反馈。`
  );

  if (isPublic) {
    // Scope sanitization to authorized records, including the paragraphs used by exports.
    const names=listAllStudentsPii().filter(st=>canAccessClass(user,st.class_name)).map(st=>st.real_name).filter(Boolean).sort((a,b)=>b.length-a.length);
    for(let i=0;i<paragraphs.length;i++)for(const name of names)paragraphs[i]=paragraphs[i].split(name).join('某同学');
  }
  const fullText = paragraphs.join('\n\n');

  const privacyCheck = isPublic
    ? auditCommunicationText(fullText, { targetStudentUid: null, isParentFacing: true, user, className:cls })
    : { passed: true, warningCount: 0, warnings: [], checkedAt: new Date().toISOString(), note: '班主任内部工作版（仅授权校内教师查看）' };

  return {
    className: cls,
    mode,
    title: `${scopeLabel} 班级周报（${isPublic ? '班级群公开版' : '班主任内部工作版'}）`,
    generatedAt: new Date().toISOString(),
    paragraphs,
    fullText,
    privacyCheck
  };
}

Object.assign(exports, { getWorkbenchSummary, listSchedules, createSchedule, updateSchedule, deleteSchedule, listTodos, createTodo, updateTodo, deleteTodo, listNotifications, markNotificationRead, listTeachingPlans, createTeachingPlan, updateTeachingPlan, deleteTeachingPlan, listLessonPreps, generateLessonPrep, updateLessonPrep, listAssignments, createAssignment, updateAssignment, reviewAssessmentDeterministic, listAssessments, createAssessment, reviewAndUpdateAssessment, listResources, createResource, reuseResourceWithBinding, deleteResource, getAttendance, saveAttendance, listLeaves, createLeave, updateLeave, listActivities, createActivity, updateActivity, listDuties, createDuty, updateDuty, listCollabs, createCollab, updateCollab, listGrowthNotes, createGrowthNote, buildClassWeeklyReport, ATTENDANCE_STATUSES, ATTENDANCE_LABELS, TODO_STATUSES });
});


__def("server/services/reportExporter.js", function(exports, __req) {

const { appendAuditLog, getAnalyticsStore, listAllStudentsPii, persist } = __req("server/db/store.js");
const { buildTeachingPlan } = __req("server/services/agentService.js");
const { computeAlerts, getClassAnalysis, getLatestExamId, getSortedExams, getStudentProfile, getSubjectStats } = __req("server/services/analyticsEngine.js");
const { generateCommunication } = __req("server/services/commGenerator.js");
const { auditCommunicationText } = __req("server/services/contentAuditor.js");
const { listInterventionsWithEffect } = __req("server/services/interventionService.js");
const { assertClassAccess, assertStudentAccess, assertSubjectAccess, canAccessClass } = __req("server/services/rbac.js");
const { buildClassWeeklyReport } = __req("server/services/workbenchService.js");
const REPORT_TYPES = [
  { id: 'class_quality', title: '班级考试质量分析报告', desc: '5段结构（事实/趋势/现象/建议/限制）+ 各科对比与分布', needsStudent: false, needsSubject: false },
  { id: 'student_report', title: '学生个人成绩分析报告', desc: '个体多科趋势、均衡度、稳定性、知识点与阶段目标', needsStudent: true, needsSubject: false },
  { id: 'subject_quality', title: '学科教学质量分析报告', desc: '单科成绩范围、各分数段人数、常见失分点和讲评建议', needsStudent: false, needsSubject: true },
  { id: 'parent_meeting', title: '家长会汇报材料', desc: '脱敏全班整体概况、共性短板与家校协同发言稿', needsStudent: false, needsSubject: false },
  { id: 'study_plan', title: '个性化学习建议书', desc: '进步情况、需要练习的知识点及每日学习安排', needsStudent: true, needsSubject: false },
  { id: 'comm_log', title: '家校沟通记录表', desc: '当前考试家校沟通草稿、6种审核状态与合规校验明细', needsStudent: false, needsSubject: false },
  { id: 'teaching_plan', title: '下一阶段教学改进计划', desc: '按4周拆解薄弱学科突破、临时分组与复测验收', needsStudent: false, needsSubject: false },
  { id: 'alert_report', title: '学情提醒处理报告', desc: '汇总动态学情提醒触发依据、跟进状态与截止安排', needsStudent: false, needsSubject: false },
  { id: 'intervention_report', title: '教学干预效果报告', desc: '自动对比教学干预前后参与学生的真实得分率变化', needsStudent: false, needsSubject: false },
  { id: 'term_summary', title: '学期成长总结报告', desc: '跨多场考试汇总班级整体成长曲线、进步群体与教研复盘', needsStudent: false, needsSubject: false },
  { id: 'class_weekly_public', title: '班级周报（班级群公开版）', desc: '自动剔除个人姓名与敏感信息，适合直接用于家长群同步', needsStudent: false, needsSubject: false },
  { id: 'class_weekly_internal', title: '班级周报（内部工作版）', desc: '含考勤请假汇总、待办推进与下周内部跟进重点', needsStudent: false, needsSubject: false }
];


async function buildReportPayload({
  type = 'class_quality',
  examId = null,
  className = 'ALL',
  studentUid = null,
  subject = null,
  customTitle = '',
  schoolName = '',
  showSignature = true,
  hideExactScore = false,
  user = null
}) {
  const store = getAnalyticsStore();
  const relevantExams=getSortedExams({user}).filter(e=>className==='ALL'||(e.classes||[e.class_name]).includes(className));
  const resolvedExamId = examId || relevantExams.at(-1)?.exam_id || null,weekly=['class_weekly_public','class_weekly_internal'].includes(type);
  if(!REPORT_TYPES.some(x=>x.id===type))throw Error('未知报告类型');
  if (!resolvedExamId&&!weekly) throw new Error('暂无考试数据，请先在「成绩管理」导入成绩表');
  if (user && className !== 'ALL') assertClassAccess(user, className, 'REPORT_PREVIEW');

  const analysis = resolvedExamId?getClassAnalysis(resolvedExamId, 'ALL', { user, className }):null;
  if(analysis?.empty&&!weekly)throw Error('所选考试未覆盖该班级，请重新选择');
  const orgName = schoolName || store.organization?.name || '学校';
  const scopeLabel = (analysis?.selectedClass||className) === 'ALL' ? '授权班级汇总' : (analysis?.selectedClass||className);
  const nowStr = new Date().toLocaleDateString('zh-CN');

  let payload = null;
  let isIndividualReport = false;
  let targetStudentUid = null;
  let individualHeader=null;

  if (type === 'class_quality') {
    const losses=analysis.knowledgePoints.filter(k=>k.lossRate>0);
    const alerts = computeAlerts(resolvedExamId, { user, className });
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_班级质量分析报告`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」考试质量分析报告`,
      subtitle: `生成日期：${nowStr} · 范围：${scopeLabel} · 统计由确定性程序核算（缺考/免考已剔除）`,
      sections: [
        { heading: '一、五段式质量分析摘要', paragraphs: analysis.narrative },
        {
          heading: '二、各学科核心指标（含四分位与目标达成率）',
          table: {
            headers: ['学科', '满分', '实考/缺考', '均分', '得分率', 'Q1/中位/Q3', '标准差', '及格率', '优秀率', '目标达成率'],
            rows: analysis.subjectStats.map((s) => !s.presentCount?[s.subject,s.rule.fullScore,'0/'+s.absentCount,'暂无实考','—','—','—','—','—','—'] : [
              s.subject, s.rule.fullScore, `${s.presentCount}/${s.absentCount}`, s.avg, `${s.avgRate}%`,
              `${s.q1}/${s.median}/${s.q3}`, s.stdDev, `${s.passRate}%`, `${s.excellentRate}%`, `${s.targetAchievedRate}%`
            ])
          }
        },
        {
          heading: '三、全科综合分数段分布',
          table: {
            headers: ['分数段区间', '人数', '占比'],
            rows: analysis.distribution.map((d) => [d.label, `${d.count}人`, `${d.ratio}%`])
          }
        },
        {
          heading: '四、薄弱知识点与学情提醒概览',
          paragraphs: [
            losses.length
              ? `失分率较高的知识点有${losses.slice(0, 3).map((k) => `${k.subject}·${k.knowledgePoint}(失分率${k.lossRate}%)`).join('；')}。`
              : analysis.knowledgePoints.length?'已登记的小题没有失分。':'未导入小题知识点明细，暂不做具体知识点归因。',
            `活跃学情提醒共 ${alerts.summary.active} 条（高关注 ${alerts.summary.high} / 中等 ${alerts.summary.medium} / 持续进步 ${alerts.summary.positive}）。`
          ]
        }
      ]
    };
  } else if (type === 'student_report' || type === 'study_plan') {
    isIndividualReport = true;
    const uid=studentUid;
    if(!uid)throw Error('请明确选择要生成个人报告的学生');
    if(user)assertStudentAccess(user,uid,'STUDENT_REPORT');
    const selected=listAllStudentsPii().find(s=>s.student_uid===uid);
    if(!selected||(className!=='ALL'&&selected.class_name!==className)||!(analysis.exam.classes||[analysis.exam.class_name]).includes(selected.class_name))throw Error('学生不属于所选班级或考试');
    targetStudentUid=uid;
    const profileUser=user&&subject&&subject!=='ALL'?{...user,allowed_subjects:[subject]}:user;
    const prof=getStudentProfile(uid,resolvedExamId,profileUser);
    if (!prof || prof.insufficientData) throw new Error('该学生缺少有效成绩数据');
    const isPlan = type === 'study_plan';
    // Only generated identity fields are trusted. Check all free text, including custom titles.
    individualHeader=customTitle||JSON.stringify([orgName,prof.exam.title]);
    payload = {
      type,
      fileName: `${prof.student.real_name}_${prof.student.student_no}_${prof.exam.title}_${isPlan ? '个性化学习建议书' : '个人成绩分析报告'}`,
      title: customTitle || `${orgName} ${prof.student.real_name}「${prof.exam.title}」${isPlan ? '个性化学习建议书' : '个人成绩分析报告'}`,
      subtitle: `班级：${prof.student.class_name} · 学号 ${prof.student.student_no} · 生成日期：${nowStr} · 仅含本人纵向数据，不含其他学生信息与排名`,
      sections: [
        {
          heading: '一、本次考试表现',
          paragraphs: [
            hideExactScore
              ? `本次综合表现处于「${prof.tier}」区间，学科均衡度：${prof.balance.label}，跨次稳定性：${prof.stability.label}。`
              : `本次综合得分率 ${prof.current.compositeRate}%（实考总分 ${prof.current.totalScore}/${prof.current.totalFull}），${prof.compositeDelta !== null ? `共同实考科目较上次变化 ${prof.compositeDelta >= 0 ? '+' : ''}${prof.compositeDelta} 个百分点` : '暂无可比的上次成绩'}；均衡度：${prof.balance.label}，稳定性：${prof.stability.label}。`,
            prof.ethicsNotice
          ]
        },
        {
          heading: '二、各科表现与历史变化',
          table: {
            headers: ['学科', hideExactScore ? '等级' : '本次得分', '得分率', '较上次变化'],
            rows: prof.subjectDetails.map((s) => [
              s.subject,
              s.status !== 'PRESENT' ? ({ABSENT:'缺考',EXEMPT:'免考',MISSING:'未录入',NO_SUBMIT:'未交卷'})[s.status]||'待核实' : hideExactScore ? (s.rate >= 85 ? 'A 优秀' : s.rate >= 75 ? 'B 良好' : s.rate >= 60 ? 'C 及格' : 'D 待夯实') : `${s.score}/${s.fullScore}`,
              s.rate !== null ? `${s.rate}%` : '—',
              hideExactScore||s.prevFullScore!==s.fullScore ? (s.deltaRate==null?'—':(s.deltaRate>=0?'+':'')+s.deltaRate+' 个百分点') : s.deltaScore !== null ? `${s.deltaScore >= 0 ? '+' : ''}${s.deltaScore}分` : '—'
            ])
          }
        },
        ...(prof.knowledgeMastery.length
          ? [{
              heading: '三、知识点掌握明细',
              table: {
                headers: ['学科','题号','题型','知识点',...(hideExactScore?[]:['得分/满分']),'掌握率'],
                rows: prof.knowledgeMastery.map(k=>[k.subject,k.questionNo,k.questionType,k.knowledgePoint,...(hideExactScore?[]:[k.score+'/'+k.fullScore]),k.masteryRate+'%'])
              }
            }]
          : []),
        {
          heading: '四、进步肯定、关注重点与阶段建议',
          paragraphs: hideExactScore?['【值得肯定的进步】根据真实得分率与知识点表现，结合原始答卷正向反馈。','【需要关注的问题】根据上述薄弱知识点开展复盘，缺考不作零分。','行动建议 1：教师结合实际错题确认复习内容。','行动建议 2：复测后比较实际得分率与完成情况。']:[
            '【值得肯定的进步】'+prof.highlights.join(' '),
            '【需要关注的问题】'+prof.concerns.join(' '),
            ...prof.suggestions.map((sg,i)=>'行动建议 '+(i+1)+'：'+sg)
          ]
        }
      ]
    };
  } else if (type === 'subject_quality') {
    const targetSub = subject || Object.keys(analysis.exam.subjects)[0];
    if (user) assertSubjectAccess(user, targetSub, 'SUBJECT_REPORT');
    const st = getSubjectStats(resolvedExamId, targetSub, { user, className });
    if (!st) throw new Error(`未找到「${targetSub}」成绩数据`);
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_${targetSub}_学科质量分析报告`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」${targetSub}教学质量分析报告`,
      subtitle: `满分 ${st.rule.fullScore} · 及格 ${st.rule.passScore} · 优秀 ${st.rule.excellentScore} · 生成日期：${nowStr}`,
      sections: !st.presentCount?[{heading:'学科参考情况',paragraphs:['暂无实考成绩，均分、分数段和各项比例暂不统计。']}]:[
        {
          heading: '一、学科成绩概况与成绩范围',
          table: {
            headers: ['实考/缺考', '均分(得分率)', '最小值', 'Q1', '中位数', 'Q3', '最大值', '标准差', '及格率', '优秀率'],
            rows: [[`${st.presentCount}/${st.absentCount}`, `${st.avg}(${st.avgRate}%)`, st.min, st.q1, st.median, st.q3, st.max, st.stdDev, `${st.passRate}%`, `${st.excellentRate}%`]]
          }
        },
        {
          heading: '二、分数段人数与占比',
          table: {
            headers: ['分数段', '人数', '占比'],
            rows: st.distribution.map((d) => [d.label, `${d.count}人`, `${d.ratio}%`])
          }
        },
        ...(st.knowledgePoints.length
          ? [{
              heading: '三、知识点失分排行',
              table: {
                headers: ['题号', '知识点', '平均掌握率', '失分率', '低于70%人数'],
                rows: st.knowledgePoints.map((k) => [k.questionNo, k.knowledgePoint, `${k.masteryRate}%`, `${k.lossRate}%`, `${k.weakStudents}人`])
              }
            }]
          : [])
      ]
    };
  } else if (type === 'parent_meeting') {
    // A deterministic summary of actual authorized statistics. Report previews never invoke a model or create communication drafts.
    const valid = (analysis.subjectStats || []).filter((st) => st.presentCount > 0);
    const lostSubjects = valid.filter((st) => st.avgRate < 100).sort((a, b) => a.avgRate - b.avgRate);
    const focusLost = lostSubjects.slice(0, 2);
    const speech = !valid.length
      ? [
          '各位家长好。本材料依据当前授权班级实际录入的考试数据整理，由教师审核、补充后使用。',
          '本次暂无有效成绩，不能推断学习表现。',
          '暂不依据缺失数据判断学科薄弱点。',
          '待录入有效实考成绩后，再结合实际情况与家长同步反馈；个人成绩与姓名不在公开汇报中展示。'
        ]
      : !lostSubjects.length
      ? [
          '各位家长好。本材料依据当前授权班级实际录入的考试数据整理，由教师审核、补充后使用。',
          '本次测评各科实考情况：' + valid.map((st) => st.subject + ' ' + st.presentCount + '人参考，平均得分率 ' + st.avgRate + '%').join('；') + '。',
          '本次实考各科全员满分、无失分，无需安排补弱强化，可结合教学进度做好巩固与拓展。',
          '建议家校继续保持良好学习节奏，根据学生实际情况开展沟通；个人成绩与姓名不在公开汇报中展示。'
        ]
      : [
          '各位家长好。本材料依据当前授权班级实际录入的考试数据整理，由教师审核、补充后使用。',
          '本次测评各科实考情况：' + valid.map((st) => st.subject + ' ' + st.presentCount + '人参考，平均得分率 ' + st.avgRate + '%').join('；') + '。',
          '下一步重点核对 ' + focusLost.map((st) => st.subject).join('、') + ' 的实际共性错题，请教师结合原卷确认。',
          '建议家校共同关注错题订正及复习计划，根据学生实际情况开展沟通；个人成绩与姓名不在公开汇报中展示。'
        ];
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_家长会汇报材料`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」家长会汇报材料`,
      subtitle: `严格隐去所有学生个人姓名与排名 · 基于实际统计的教师审核稿（非AI回复） · 生成日期：${nowStr}`,
      sections: [
        { heading: '一、依据实际统计的汇报提纲', paragraphs: speech },
        {
          heading: '二、全班各科整体表现汇总',
          table: {
            headers: ['学科', '实考人数', '平均得分率', '及格率', '优秀率'],
            rows: analysis.subjectStats.map((s) => !s.presentCount?[s.subject,'0人','暂无实考','—','—']:[s.subject, `${s.presentCount}人`, `${s.avgRate}%`, `${s.passRate}%`, `${s.excellentRate}%`])
          }
        }
      ]
    };
  } else if (type === 'comm_log') {
    const comms = store.communications.filter(c=>c.exam_id===resolvedExamId&&(className==='ALL'||c.class_name===className)&&(!subject||subject==='ALL'||c.subject===subject)&&(!user||canAccessClass(user,c.class_name)&&(user.allowed_subjects.includes('*')||user.allowed_subjects.includes(c.subject))&&(!['subject_teacher','teacher'].includes(user.role_code)||c.created_by===user.user_id)));
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_家校沟通记录表`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」家校沟通记录表`,
      subtitle: `共 ${comms.length} 条记录 · 已审核及以上 ${comms.filter((c) => ['已审核', '已复制', '已手动发送', '已跟进'].includes(c.workflow_status)).length} 条 · ${nowStr}`,
      sections: [
        {
          heading: '家校沟通审核与跟进明细表',
          paragraphs: comms.length ? ['仅汇总当前授权的沟通记录；未通过隐私核验的正文不会出现在报告中。系统不自动发送。'] : ['当前考试暂未生成家校沟通记录。'],
          table: {
            headers: ['对象', '场景', '风格', '状态', '跟进日期', '生成方式', '沟通正文'],
            rows: comms.map((c) => [c.student_name, c.scenario_label, c.style_label, c.workflow_status, c.follow_up_date || '—', c.generation_mode === 'EXTERNAL_LLM' ? '外部脱敏模型' : c.generation_mode==='TEACHER_CONFIRMED_TEXT'?'教师确认正文':'历史记录（来源待核实）', c.audit?.passed===true&&auditCommunicationText(c.content,{targetStudentUid:c.student_uid,isParentFacing:true,user,className:c.class_name}).passed?c.content:'正文待隐私核验'])
          }
        }
      ]
    };
  } else if (type === 'alert_report') {
    const alertData = computeAlerts(resolvedExamId, { user, className });
    payload = {
      type,
      fileName: `${scopeLabel}_${analysis.exam.title}_学情提醒处理报告`,
      title: customTitle || `${orgName} ${scopeLabel}「${analysis.exam.title}」学情提醒处理报告`,
      subtitle: `总提醒 ${alertData.summary.total} 条 · 活跃 ${alertData.summary.active} 条 · 全部为阶段性动态提醒 · ${nowStr}`,
      sections: [
        {
          heading: '学情提醒明细与处理记录',
          table: {
            headers: ['对象', '学号', '提醒类型', '触发规则', '数据依据', '状态', '有效期至'],
            rows: alertData.alerts.map((a) => [a.real_name, a.student_no, a.typeLabel, a.triggerRule, a.evidence, a.actionStatus, a.expiresAt])
          }
        }
      ]
    };
  } else if (type === 'intervention_report') {
    const list = listInterventionsWithEffect({ user, className });
    payload = {
      type,
      fileName: `${scopeLabel}_教学干预效果报告`,
      title: customTitle || `${orgName} ${scopeLabel} 教学干预效果跟踪报告`,
      subtitle: `共 ${list.length} 项干预记录 · 自动关联前后考试真实得分率对比 · ${nowStr}`,
      sections: [
        {
          heading: '教学干预前后成绩对比汇总',
          table: {
            headers: ['干预日期', '班级', '干预类型', '学科', '参与人数', '前后均分率变化', '评估结论', '教师备注'],
            rows: list.map((it) => [
              it.intervention_date, it.class_name, it.intervention_type, it.subject,
              `${it.student_uids.length}人`,
              it.effectSummary.avgDeltaRate !== null ? `${it.effectSummary.avgDeltaRate > 0 ? '+' : ''}${it.effectSummary.avgDeltaRate} 个百分点` : '待下考验证',
              it.effectSummary.verdict,
              it.teacher_note || '—'
            ])
          }
        }
      ]
    };
  } else if (type === 'term_summary') {
    const exams = relevantExams.filter(e => e.include_in_term_summary !== false);
    const termAnalysis=exams.length?getClassAnalysis(exams.at(-1).exam_id,'ALL',{user,className,termOnly:true}):null;
    const trends=termAnalysis?.examTrends||[], latest=[...trends].reverse().find(t=>t.hasData);
    payload = {
      type,
      fileName: `${scopeLabel}_学期成长总结报告`,
      title: customTitle || `${orgName} ${scopeLabel} ${store.organization?.semester||''}学期成长总结报告`,
      subtitle: `汇总 ${exams.length} 次学期考试趋势 · 生成日期：${nowStr}`,
      sections: [
        {
          heading: '一、学期历次考试趋势汇总',
          table: {
            headers: ['考试名称', '日期', '考试类型', '全科综合得分率', '分化标准差'],
            rows: trends.map(t=>[t.title,t.exam_date,t.exam_type,t.hasData?t.avgRate+'%':'无有效成绩',t.hasData?t.stdDevRate+'%':'—'])
          }
        },
        {
          heading: '二、本学期回顾与下学期安排',
          paragraphs: [
            latest?`本学期共追踪 ${trends.length} 次已纳入考试，其中 ${trends.filter(t=>t.hasData).length} 次有有效成绩。最近一次有效成绩的综合得分率为 ${latest.avgRate}%。`:'当前范围没有纳入学期总结的有效成绩，暂不作成绩趋势判断。',
            '建议在寒假或新学期初聚焦高频失分知识点做衔接微练习，同时保留历次成长档案用于家校正向沟通。'
          ]
        }
      ]
    };
  } else if (type === 'class_weekly_public' || type === 'class_weekly_internal') {
    const mode = type === 'class_weekly_public' ? 'public' : 'internal';
    const wk = buildClassWeeklyReport({ user, className, mode, examId: resolvedExamId });
    payload = {
      type,
      fileName: `${wk.className}_班级周报_${mode === 'public' ? '公开版' : '内部版'}`,
      title: customTitle || `${orgName} ${wk.title}`,
      subtitle: `生成日期：${nowStr} · ${mode === 'public' ? '班级群公开脱敏版（不含个体姓名与成绩）' : '班主任内部工作版'}`,
      sections: [
        { heading: '本周班级运行概况与家校协同', paragraphs: wk.paragraphs }
      ]
    };
  } else {
    // Rule-based, explainable suggestions from actual scoped score records, not a model response.
    const subjects = (analysis.subjectStats || []).filter((x) => x.presentCount > 0).sort((a, b) => a.avgRate - b.avgRate);
    const lostSubjects = subjects.filter((x) => x.avgRate < 100);
    const knowledge = (analysis.knowledgePoints || []).filter((x) => x.lossRate > 0).sort((a, b) => b.lossRate - a.lossRate).slice(0, 3);
    const planSections = !subjects.length
      ? [
          {
            heading: '一、改进基线与数据状态',
            paragraphs: [
              '本次考试暂无有效成绩，暂不生成学科强化项或 4 周教学改进排期。',
              '请先在成绩管理中核对并录入实际参考成绩后，再生成对应教学改进计划。'
            ]
          }
        ]
      : !lostSubjects.length
      ? [
          {
            heading: '一、改进基线与实考表现',
            paragraphs: [
              `本次实考学科（${subjects.map((s) => `${s.subject}(${s.avgRate}%)`).join('、')}）全员满分、无失分，无需安排补弱强化。`,
              '当前实考成绩及已登记小题均无失分，可结合课程进度安排巩固与思维拓展。'
            ]
          },
          {
            heading: '二、4 周教学实施排期表',
            table: {
              headers: ['阶段', '核心目标', '执行动作', '验收标准'],
              rows: [
                ['第1周', '核对满分达成情况与教学节奏', '结合原卷与课堂观察确认学生知识掌握质量', '教师确认核心概念与规范表达达标'],
                ['第2周', '推进新课与适度拓展练习', '由教师按课程标准安排综合应用与思维拓展题', '登记课堂参与及拓展练习完成情况'],
                ['第3周', '阶段巩固与迁移检测', '使用教师确认的综合练习检验知识迁移能力', '记录真实检测结果，保持优势表现'],
                ['第4周', '汇总阶段表现并规划下阶段任务', '依据实测数据复核教学节奏与分层拓展安排', '由教师审核真实数据，动态调整后续计划']
              ]
            }
          }
        ]
      : (() => {
          const weakSubjects = lostSubjects.slice(0, 3);
          const priority = weakSubjects.map((x) => x.subject).join('、');
          const topics = knowledge.map((x) => x.subject + ' ' + x.knowledgePoint).join('、');
          const weeks = [
            { week: '第1周', target: '核对重点学科失分：' + priority, actions: [topics ? '复盘 ' + topics + ' 对应真实试题' : '收集、核对真实错题记录'], check: '教师复核错因及学生原始答卷' },
            { week: '第2周', target: '针对已确认薄弱点安排巩固', actions: ['由教师选择适合实际学情的基础、变式练习'], check: '登记实际练习完成、错题纠正情况' },
            { week: '第3周', target: '复测已完成巩固内容', actions: ['使用教师确认的同类题，保存实际复测结果'], check: '对照原始基线记录真实进步及待改进项' },
            { week: '第4周', target: '汇总效果并修订计划', actions: ['依据实测数据复核干预成效，调整下阶段教学安排'], check: '由教师审核真实数据，不预设改进结论' }
          ];
          return [
            {
              heading: '一、改进基线与优先突破点',
              paragraphs: [
                `优先强化学科：${weakSubjects.map((s) => `${s.subject}(${s.avgRate}%)`).join('、')}。`,
                knowledge.length ? `重点知识点：${knowledge.map((k) => `${k.subject}·${k.knowledgePoint}(失分率${k.lossRate}%)`).join('、')}。` : '结合卷面共性错题开展复盘。'
              ]
            },
            {
              heading: '二、4 周教学实施排期表',
              table: {
                headers: ['阶段', '核心目标', '执行动作', '验收标准'],
                rows: weeks.map((w) => [w.week, w.target, w.actions.join('；'), w.check])
              }
            }
          ];
        })();
    payload = {
      type: 'teaching_plan',
      fileName: `${scopeLabel}_${analysis.exam.title}_下一阶段教学改进计划`,
      title: customTitle || `${orgName} ${scopeLabel} 下一阶段（4周）教学改进计划`,
      subtitle: `依据「${analysis.exam.title}」真实统计的建议 · 教师确认后实施 · 生成日期：${nowStr}`,
      sections: planSections
    };
  }

  if (showSignature) {
    payload.sections.push({
      heading: '教师审核与签字栏',
      paragraphs: [`制表/审核教师：${user?.display_name || '任课教师'}        审核日期：${nowStr}        签字：__________________`]
    });
  }

  // Mandatory Pre-Export Privacy Check!
  const fullTextForAudit = JSON.stringify({title:payload.title,subtitle:payload.subtitle,sections:payload.sections});
  const privacyCheck = isIndividualReport || type === 'parent_meeting' || type === 'class_weekly_public'
    ? auditCommunicationText(fullTextForAudit, { targetStudentUid, isParentFacing: true, nameCheckText:individualHeader===null?null:JSON.stringify([individualHeader,payload.sections]), user, className })
    : { passed: true, warningCount: 0, warnings: [], checkedAt: new Date().toISOString(), note: '校内教师汇总报告（仅限授权角色查看）' };

  payload.privacyCheck = privacyCheck;
  payload.orgName = orgName;payload.generation_mode='DETERMINISTIC_STATS';payload.source_notice='依据实际授权数据生成的确定性报告，不是模型答复；教师需复核。';
  return payload;
}


function saveReportVersion(payload, user = null) {
  const store = getAnalyticsStore();
  const rec = {
    report_id: `rep_${Date.now().toString(36)}`,
    report_type: payload.type,
    title: payload.title,
    privacy_passed: payload.privacyCheck?.passed !== false,
    created_by: user?.display_name || '教师',created_by_id:user?.user_id||null,
    created_at: new Date().toISOString()
  };
  store.reports.unshift(rec);
  if (store.reports.length > 30) store.reports = store.reports.slice(0, 30);
  appendAuditLog({ user, action: 'REPORT_EXPORT', resource: payload.type, detail: `导出报告「${payload.title}」（隐私检查=${rec.privacy_passed ? '通过' : '拦截'}）` });
  persist();
  return rec;
}

Object.assign(exports, { buildReportPayload, saveReportVersion, REPORT_TYPES });
function escHtmlDoc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function renderReportDocHtml(payload, { forWord = false } = {}) {
  const sectionsHtml = (payload.sections || []).map((sec) => {
    const ps = (sec.paragraphs || []).map((p) => '<p style="margin:6px 0;line-height:1.7;color:#1e293b;">' + escHtmlDoc(p) + '</p>').join('');
    let tbl = '';
    if (sec.table?.headers?.length) {
      tbl = '<table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;width:100%;margin:10px 0 14px;font-size:12.5px;border-color:#cbd5e1;">' +
        '<thead><tr style="background:#eaf1f8;">' + sec.table.headers.map((h) => '<th style="text-align:left;padding:6px 8px;border:1px solid #cbd5e1;">' + escHtmlDoc(h) + '</th>').join('') + '</tr></thead>' +
        '<tbody>' + (sec.table.rows || []).map((r) => '<tr>' + r.map((c) => '<td style="padding:6px 8px;border:1px solid #cbd5e1;">' + escHtmlDoc(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
    }
    return '<h2 style="font-size:15px;color:#1e62c8;border-bottom:1px solid #e2e8f0;padding-bottom:4px;margin:18px 0 8px;">' + escHtmlDoc(sec.heading) + '</h2>' + ps + tbl;
  }).join('');
  return (forWord ? '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="zh-CN">' : '<html lang="zh-CN">') +
    '<head><meta charset="utf-8" /><title>' + escHtmlDoc(payload.title) + '</title>' +
    '<style>body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;max-width:860px;margin:28px auto;padding:0 24px;color:#10243b;}@media print{body{margin:10mm;max-width:none;}}</style></head>' +
    '<body><h1 style="font-size:20px;margin:0 0 6px;">' + escHtmlDoc(payload.title) + '</h1>' +
    '<div style="font-size:12px;color:#5f7994;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid #cbd5e1;">' + escHtmlDoc(payload.subtitle) + '</div>' +
    sectionsHtml + '</body></html>';
}
function exportReportToCsv(payload) {
  // CSV opened in a spreadsheet must not turn teacher-entered text into executable formulas.
  const cell=v=>{let t=String(v??'');if(typeof v!=='number'&&/^[\s\uFEFF]*[=+@-]/.test(t))t="'"+t;return '"'+t.replace(/"/g,'""')+'"'};
  const lines=[cell(payload.title),cell(payload.subtitle),''];
  for(const sec of payload.sections||[]){
    lines.push(cell(sec.heading));for(const p of sec.paragraphs||[])lines.push(cell(p));
    if(sec.table?.headers?.length){lines.push(sec.table.headers.map(cell).join(','));for(const r of sec.table.rows||[])lines.push(r.map(cell).join(','))}
    lines.push('');
  }
  return '\uFEFF'+lines.join('\r\n');
}
function exportReportToWord(payload) { return '\uFEFF' + renderReportDocHtml(payload, { forWord: true }); }
function exportReportToExcel(payload) { return '\uFEFF' + renderReportDocHtml(payload, { forWord: false }); }
function exportReportToPdfHtml(payload) { return renderReportDocHtml(payload, { forWord: false }); }
Object.assign(exports, { exportReportToCsv, exportReportToWord, exportReportToExcel, exportReportToPdfHtml });

});


__def("server/services/importParser.js", function(exports, __req) {

const { appendAuditLog, createVersionSnapshot, getAnalyticsStore, getPiiVault, getSubjectRule, persist, upsertStudentPii } = __req("server/db/store.js");
const { assertClassAccess, assertSubjectAccess } = __req("server/services/rbac.js");

function parseCsvToAoa(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQ) {
      if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; cell = ''; }
      else if (ch !== '\r') cell += ch;
    }
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
function buildStandardTemplateCsv(){ return '\uFEFF学号,姓名,年级,班级,考试名称,考试日期,数学(100),教师备注\r\n'; }
const KNOWN_SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '道法', '道德与法治', '政治', '历史', '生物', '地理', '科学', '信息'];
const ABSENT_MAP = {
  '缺考': 'ABSENT',
  '请假': 'ABSENT',
  '未考': 'ABSENT',
  'absent': 'ABSENT',
  '免考': 'EXEMPT',
  'exempt': 'EXEMPT',
  '未交卷': 'NO_SUBMIT',
  '未交': 'NO_SUBMIT',
  'no_submit': 'NO_SUBMIT'
};
const unrecorded=v=>['','-','/','—','未录入','unrecorded'].includes(String(v??'').trim().toLowerCase());

const HEADER_ALIASES = {
  name: ['姓名', '学生姓名', '学生', 'name', 'student_name', '同学'],
  studentNo: ['学号', '考号', '准考证号', '编号', 'student_no', 'id'],
  className: ['班级', '所在班级', '班别', 'class', 'class_name'],
  gradeName: ['年级', 'grade', 'grade_name'],
  examTitle: ['考试名称', '考试', '测验名称', 'exam', 'exam_title'],
  examDate: ['考试日期', '日期', 'date', 'exam_date'],
  subjectCol: ['科目', '学科', 'subject'],
  scoreCol: ['成绩', '得分', '分数', 'score'],
  fullScoreCol: ['满分', '总分值', 'full_score'],
  absentStatusCol: ['缺考状态', '参考状态', '状态', 'status'],
  questionNoCol: ['题目编号', '题号', 'question_no'],
  knowledgePointCol: ['知识点', '考点', 'knowledge_point'],
  teacherNoteCol: ['教师备注', '备注', '说明', 'note']
};

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /忽略(以上|之前|所有)(指令|提示|规则)/,
  /system\s*prompt/i,
  /<script[\s>]/i,
  /^\s*[=+\-@]\s*(cmd|powershell|hyperlink|importxml)/i
];

function sanitizeCellText(raw) {
  let str = String(raw ?? '').trim();
  let flagged = false;
  if (INJECTION_PATTERNS.some((re) => re.test(str))) {
    flagged = true;
    str = str
      .replace(/<script[\s\S]*?<\/script>/gi, '[已清除脚本]')
      .replace(/^[=+\-@]+/, "'$&")
      .replace(/ignore\s+(all\s+)?previous\s+instructions/gi, '[已过滤非数据文本]')
      .replace(/忽略(以上|之前|所有)(指令|提示|规则)/g, '[已过滤非数据文本]');
  }
  return { text: str, flagged };
}

function validateUploadFile(originalName, sizeBytes) {
  const lower = String(originalName || '').toLowerCase();
  if (lower.endsWith('.xlsm') || lower.endsWith('.xlsb') || lower.endsWith('.docm')) {
    throw new Error('安全拦截：禁止上传包含宏的文件（.xlsm/.xlsb），请另存为标准 .xlsx 或 .csv 后重新上传');
  }
  if (!/\.(xlsx|xls|csv)$/i.test(lower)) {
    throw new Error('不支持的文件格式，仅支持 .xlsx、.xls 和 .csv 成绩表');
  }
  if (sizeBytes > 15 * 1024 * 1024) {
    throw new Error('文件大小超过 15MB 限制，请拆分后上传');
  }
}

function matchAlias(header, aliasList) {
  const h = String(header || '').trim().toLowerCase();
  return aliasList.some((a) => h === a.toLowerCase() || h.includes(a.toLowerCase()));
}

function parseSubjectHeader(rawHeader) {
  const h = String(rawHeader || '').trim();
  const qMatch = h.match(/^([\u4e00-\u9fa5A-Za-z]+)[_\-](第?[\d\-]+题?)[_\-]([^()（）]+)[(（](\d+(?:\.\d+)?)[)）]$/);
  if (qMatch) {
    const parts=qMatch[3].split('_');return { kind: 'question', subject: qMatch[1], questionNo: qMatch[2], questionType:parts.length>1?parts.shift().trim():'未标注题型',knowledgePoint: parts.join('_').trim(), fullScore: Number(qMatch[4]) };
  }
  const configured=Object.keys(getAnalyticsStore().settings.subjectRules).sort((a,b)=>b.length-a.length), known=[...new Set([...configured,...KNOWN_SUBJECTS])];
  const sMatch = h.match(/^([^()（）]+?)\s*[(（]\s*(\d+(?:\.\d+)?)\s*分?\s*[)）]$/);
  if(sMatch){const raw=sMatch[1].trim(),base=known.find(k=>raw===k||raw===k+'成绩'||raw===k+'分数');if(base)return {kind:'subject',subject:base==='道德与法治'?'道法':base,fullScore:Number(sMatch[2])};}
  const found = known.find((s) => h === s || h === `${s}成绩` || h === `${s}分数`);
  if (found) {
    const normalized = found === '道德与法治' ? '道法' : found;
    return { kind: 'subject', subject: normalized, fullScore: getSubjectRule(normalized).fullScore };
  }
  return null;
}

function detectHeaderRowIndex(aoa) {
  const limit = Math.min(8, aoa.length);
  for (let i = 0; i < limit; i++) {
    const row = (aoa[i] || []).map((c) => String(c || '').trim());
    const hasName = row.some((c) => matchAlias(c, HEADER_ALIASES.name));
    const hasSubOrScore = row.some((c) => parseSubjectHeader(c) || matchAlias(c, HEADER_ALIASES.scoreCol));
    if (hasName && hasSubOrScore) return i;
  }
  return 0;
}


function parseScoreFilePreview(csvText, originalName = 'scores.csv', requestedSheet = null, customMapping = null) {
  validateUploadFile(originalName, String(csvText || '').length);
  if (/\.(xlsx|xls)$/i.test(String(originalName || ''))) {
    throw new Error('请选择 CSV 成绩表，Excel 文件可在软件或 Excel 中另存为 CSV UTF-8 后上传。');
  }
  const sheetNames = ['CSV导入表'];
  const sheetName = 'CSV导入表';
  const aoa = parseCsvToAoa(String(csvText || ''));
  if (aoa.length < 2) throw new Error('工作表数据行数不足，请确保包含表头与学生成绩行');

  const headerRowIdx = detectHeaderRowIndex(aoa);
  const headers = aoa[headerRowIdx].map((h, i) => String(h || '').trim() || `列${i + 1}`);
  const rawRows = aoa.slice(headerRowIdx + 1).filter((r) => r.some((cell) => String(cell || '').trim() !== '')).map((r) => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = r[i] ?? ''; });
    return obj;
  });
  if (!rawRows.length) throw new Error('表头下方未检测到有效成绩数据行');

  const mapping = {
    nameCol: customMapping?.nameCol || headers.find((h) => matchAlias(h, HEADER_ALIASES.name)) || null,
    studentNoCol: customMapping?.studentNoCol || headers.find((h) => matchAlias(h, HEADER_ALIASES.studentNo)) || null,
    classCol: customMapping?.classCol || headers.find((h) => matchAlias(h, HEADER_ALIASES.className)) || null,
    gradeCol: customMapping?.gradeCol || headers.find((h) => matchAlias(h, HEADER_ALIASES.gradeName)) || null,
    examTitleCol: customMapping?.examTitleCol || headers.find((h) => matchAlias(h, HEADER_ALIASES.examTitle)) || null,
    examDateCol: customMapping?.examDateCol || headers.find((h) => matchAlias(h, HEADER_ALIASES.examDate)) || null,
    subjectCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.subjectCol)) || null,
    scoreCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.scoreCol)) || null,
    fullScoreCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.fullScoreCol)) || null,
    absentStatusCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.absentStatusCol)) || null,
    questionNoCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.questionNoCol)) || null,
    knowledgePointCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.knowledgePointCol)) || null,
    teacherNoteCol: headers.find((h) => matchAlias(h, HEADER_ALIASES.teacherNoteCol)) || null,
    subjects: [],
    questions: []
  };

  const reserved = new Set([
    mapping.nameCol, mapping.studentNoCol, mapping.classCol, mapping.gradeCol,
    mapping.examTitleCol, mapping.examDateCol, mapping.subjectCol, mapping.scoreCol,
    mapping.fullScoreCol, mapping.absentStatusCol, mapping.questionNoCol,
    mapping.knowledgePointCol, mapping.teacherNoteCol
  ].filter(Boolean));

  headers.forEach((h) => {
    if (reserved.has(h)) return;
    const parsed = parseSubjectHeader(h);
    if (!parsed) return;
    if (parsed.kind === 'subject') mapping.subjects.push({ header: h, subject: parsed.subject, fullScore: parsed.fullScore });
    else if (parsed.kind === 'question') mapping.questions.push({ header: h, ...parsed });
  });

  // Support tall-table format (科目 + 成绩 columns)
  const isTallFormat = !mapping.subjects.length && mapping.subjectCol && mapping.scoreCol;
  if (isTallFormat) {
    const subSet = new Map();
    rawRows.forEach((r) => {
      const sub = String(r[mapping.subjectCol] || '').trim();
      const rawFull=mapping.fullScoreCol?String(r[mapping.fullScoreCol]??'').trim():'';
      const full=rawFull?Number(rawFull):getSubjectRule(sub).fullScore;
      if(!Number.isFinite(full)||full<=0||full>1000)throw Error('纵表学科满分无效');
      if (sub && subSet.has(sub)&&subSet.get(sub)!==full)throw Error('纵表同学科满分不一致，请核对原表后重新导入');
      if (sub && !subSet.has(sub)) subSet.set(sub, full);
    });
    subSet.forEach((fullScore, subject) => mapping.subjects.push({ header: mapping.scoreCol, subject, fullScore }));
  }

  if (!mapping.nameCol) throw new Error('未能识别「姓名」列，请检查表头或在映射中选择姓名列');
  if (!mapping.subjects.length) throw new Error('未能识别任何学科成绩列（支持横表多科列或纵表「科目+成绩」列）');

  const vaultStudents = Object.values(getPiiVault().students).filter(st=>!currentAuthUser||currentAuthUser.allowed_classes.includes('*')||currentAuthUser.allowed_classes.includes(st.class_name));
  const seenKey = new Map();
  const issues = [];
  let injectionWarnings = 0;
  let newStudentsCount = 0;
  let transferredCount = 0;

  const normalizedSourceRows = isTallFormat
    ? (() => {
        // Fold tall rows by (examTitle + studentNo/realName)
        const folded = new Map();
        rawRows.forEach((r, idx) => {
          const rn = sanitizeCellText(r[mapping.nameCol]).text;
          const sno = mapping.studentNoCol ? sanitizeCellText(r[mapping.studentNoCol]).text : '';
          const exT = mapping.examTitleCol ? sanitizeCellText(r[mapping.examTitleCol]).text : '';
          const date=mapping.examDateCol?sanitizeCellText(r[mapping.examDateCol]).text:'',cls=mapping.classCol?sanitizeCellText(r[mapping.classCol]).text:'';
          const key=JSON.stringify([exT,date,cls,sno||rn]);
          if (!folded.has(key)) {
            folded.set(key, { ...r, __rowNo: headerRowIdx + 2 + idx, __tallScores: {} });
          }
          const sub = String(r[mapping.subjectCol] || '').trim();
          const stTxt = mapping.absentStatusCol ? String(r[mapping.absentStatusCol] || '').trim() : '';
          if(Object.hasOwn(folded.get(key).__tallScores,sub))throw Error('纵表存在同一学生同次考试同一学科的重复成绩，请核对原表。');
          folded.get(key).__tallScores[sub] = stTxt && ABSENT_MAP[stTxt.toLowerCase()] ? stTxt : r[mapping.scoreCol];
        });
        return [...folded.values()];
      })()
    : rawRows.map((r, idx) => ({ ...r, __rowNo: headerRowIdx + 2 + idx }));

  const rows = normalizedSourceRows.map((raw) => {
    const rowNo = raw.__rowNo;
    const nameSan = sanitizeCellText(raw[mapping.nameCol]);
    const realName = nameSan.text;
    const studentNo = mapping.studentNoCol ? sanitizeCellText(raw[mapping.studentNoCol]).text : '';
    const className = mapping.classCol ? sanitizeCellText(raw[mapping.classCol]).text || '' : '';
    const gradeName = mapping.gradeCol ? sanitizeCellText(raw[mapping.gradeCol]).text : '';
    const examTitle = mapping.examTitleCol ? sanitizeCellText(raw[mapping.examTitleCol]).text : '';
    const examDate = mapping.examDateCol ? sanitizeCellText(raw[mapping.examDateCol]).text : '';
    const noteSan = mapping.teacherNoteCol ? sanitizeCellText(raw[mapping.teacherNoteCol]) : { text: '', flagged: false };

    const rowIssues = [];
    if (nameSan.flagged || noteSan.flagged) {
      injectionWarnings++;
      rowIssues.push({ type: 'security', message: '检测到疑似脚本或提示词指令文本，已自动转义为纯数据' });
    }
    if (!realName) rowIssues.push({ type: 'empty_name', message: `第 ${rowNo} 行姓名为空` });

    // Student matching preview (existing / new / transferred)
    let matchStatus = 'MATCHED';
    if (realName) {
      const existing=studentNo?vaultStudents.find(s=>s.student_no===studentNo):null;
      if(!studentNo){matchStatus='NEEDS_ID';rowIssues.push({type:'missing_id',message:'学号必填，请核实唯一身份后补充'});}
      else if(existing&&(existing.real_name!==realName||className&&existing.class_name!==className)){
        matchStatus='CONFLICT';transferredCount++;rowIssues.push({type:'identity_conflict',message:'学号对应姓名或班级不一致，请管理员核实（不会自动转班）'});
      }else if(!existing){matchStatus='NEW';newStudentsCount++;}

    }

    const dupKey = JSON.stringify([examTitle||'default',examDate||'',studentNo||realName]);
    let isDuplicate = false;
    if (realName && seenKey.has(dupKey)) {
      isDuplicate = true;
      rowIssues.push({ type: 'duplicate', message: `与第 ${seenKey.get(dupKey)} 行重复（${realName}）` });
    } else if (realName) {
      seenKey.set(dupKey, rowNo);
    }

    const subjectCells = {};
    mapping.subjects.forEach((sub) => {
      const rawVal = isTallFormat
        ? String(raw.__tallScores?.[sub.subject] ?? '').trim()
        : String(raw[sub.header] ?? '').trim();
      const statusColVal = !isTallFormat&&mapping.absentStatusCol ? String(raw[mapping.absentStatusCol] ?? '').trim().toLowerCase() : '';
      const lower = rawVal.toLowerCase();

      if (ABSENT_MAP[lower] || (statusColVal && ABSENT_MAP[statusColVal])) {
        const stCode = ABSENT_MAP[lower] || ABSENT_MAP[statusColVal] || 'ABSENT';
        const stLabel = stCode === 'EXEMPT' ? '免考' : stCode === 'NO_SUBMIT' ? '未交卷' : '缺考';
        subjectCells[sub.subject] = { status: stCode, score: null, fullScore: sub.fullScore, raw: rawVal || stLabel };
        rowIssues.push({ type: 'absent', subject: sub.subject, message: `${sub.subject}标记为「${stLabel}」（不按0分处理）` });
      } else if(unrecorded(rawVal)){
        subjectCells[sub.subject]={status:'UNRECORDED',score:null,fullScore:sub.fullScore,raw:rawVal};
      } else {
        const num = Number(rawVal);
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(rawVal)||!Number.isFinite(num)) {
          subjectCells[sub.subject] = { status: 'INVALID', score: null, fullScore: sub.fullScore, raw: sanitizeCellText(rawVal).text };
          rowIssues.push({ type: 'invalid', subject: sub.subject, message: `${sub.subject}包含非法字符「${rawVal}」` });
        } else if (num < 0 || num > sub.fullScore) {
          subjectCells[sub.subject] = { status: 'ANOMALY', score: num, fullScore: sub.fullScore, raw: rawVal };
          rowIssues.push({ type: 'anomaly', subject: sub.subject, message: `${sub.subject}成绩 ${num} 越界 [0, ${sub.fullScore}]` });
        } else {
          subjectCells[sub.subject] = { status: 'PRESENT', score: num, fullScore: sub.fullScore, raw: rawVal };
        }
      }
    });

    const questionCells = mapping.questions.map((q) => {
      const rawVal = String(raw[q.header] ?? '').trim();
      const num = Number(rawVal);
      if(rawVal&&(!Number.isFinite(num)||num<0||num>q.fullScore))rowIssues.push({type:'anomaly',subject:q.subject,message:'小题 '+q.questionNo+' 分值非法或超出满分'});return { subject: q.subject, questionNo: q.questionNo, questionType:q.questionType||'未标注题型', knowledgePoint: q.knowledgePoint, fullScore: q.fullScore, score: !rawVal ? null : Number.isFinite(num)?num:rawVal };
    });

    rowIssues.forEach((it) => issues.push({ rowNo, realName, ...it }));

    return {
      rowNo,
      realName,
      studentNo,
      className,
      gradeName,
      examTitle,
      examDate,
      teacherNote: noteSan.text,
      matchStatus,
      isDuplicate,
      include: !isDuplicate && !!realName&&Object.values(subjectCells).some(c=>c.status!=='UNRECORDED'),
      subjectCells,
      questionCells,
      issues: rowIssues
    };
  });

  const defaultExamTitle = rows.find((r) => r.examTitle)?.examTitle || originalName.replace(/\.(xlsx|xls|csv)$/i, '') || `导入考试_${localDay()}`;
  const qualityReport = {
    totalRows: rows.length,
    readyToImport: rows.filter((r) => r.include).length,
    needsFixCount: issues.filter((i) => ['anomaly', 'invalid', 'empty_name','missing_id','identity_conflict'].includes(i.type)).length,
    missingFields: [
      !mapping.studentNoCol ? '学号（必填，请提供唯一学号）' : null,
      !mapping.classCol ? '班级（必填）' : null
    ].filter(Boolean),
    duplicateRows: issues.filter((i) => i.type === 'duplicate').length,
    anomalyCells: issues.filter((i) => i.type === 'anomaly' || i.type === 'invalid').length,
    absentCells: issues.filter((i) => i.type === 'absent').length,
    unrecordedCells: rows.reduce((n,r)=>n+Object.values(r.subjectCells).filter(c=>c.status==='UNRECORDED').length,0),
    unmatchedOrNewStudents: newStudentsCount,
    transferredStudents: transferredCount,
    injectionWarnings,
    confirmItems: [
      rows.some(r=>Object.values(r.subjectCells).some(c=>c.status==='UNRECORDED'))?'空白或未录入单元格不建立成绩记录，不当作缺考或0分':null,
      issues.some((i) => i.type === 'absent') ? '请确认缺考/免考/未交卷状态准确（均不会计为0分）' : null,
      issues.some((i) => i.type === 'duplicate') ? '已默认取消勾选重复行，请核对' : null,
      issues.some((i) => i.type === 'anomaly' || i.type === 'invalid') ? '存在越界或非法成绩单元格，请修正后再点击确认入库' : null,
      newStudentsCount > 0 ? `包含 ${newStudentsCount} 名新学生，入库后将自动建立档案` : null,
      transferredCount > 0 ? `检测到 ${transferredCount} 条身份冲突，请管理员核实，不会自动修改班级或姓名` : null
    ].filter(Boolean)
  };

  return {
    fileName: originalName,
    sheetNames,
    sheetName,
    headerRowIndex: headerRowIdx + 1,
    headers,
    isTallFormat,
    defaultExamTitle,
    defaultExamDate: rows.find((r) => r.examDate)?.examDate || localDay(),
    mapping,
    rows,
    summary: {
      totalRows: rows.length,
      subjectCount: mapping.subjects.length,
      questionCount: mapping.questions.length,
      absentCells: qualityReport.absentCells,
      duplicateRows: qualityReport.duplicateRows,
      anomalyCells: qualityReport.anomalyCells
    },
    qualityReport,
    issues
  };
}


function commitImportedRows({ fileName = '手工导入', sheetName = 'Sheet1', examTitle, examDate, examType = '月考', className, subjectsMeta, rows, mergeExamId }, user = null) {
  const store = getAnalyticsStore();
  const included = (rows || []).filter((r) => r.include !== false && String(r.realName || '').trim());
  if (!included.length) throw new Error('没有可导入的有效学生记录');

  // RBAC check on classes & subjects before writing
  if (user) {
    const targetClasses = [...new Set(included.map((r) => r.className || className || ''))];
    targetClasses.forEach((c) => assertClassAccess(user, c, 'IMPORT_SCORES'));
    (subjectsMeta || []).forEach((s) => assertSubjectAccess(user, s.subject, 'IMPORT_SCORES'));
  }

  for (const r of included) {
    for (const [subName, cell] of Object.entries(r.subjectCells || {})) {
      if (cell.status === 'PRESENT') {
        const num = Number(cell.score);
        const full = Number(cell.fullScore) || getSubjectRule(subName).fullScore;
        if (Number.isNaN(num) || num < 0 || num > full) {
          throw new Error(`学生「${r.realName}」的${subName}分数（${cell.score}）超出合法范围 [0, ${full}]，请先修正后再导入`);
        }
      }
    }
  }

  // Keep change metadata only. Full backups are managed separately.
  const preVersion = createVersionSnapshot(`导入「${examTitle || fileName}」前数据记录`, user);

  const groups = new Map();
  included.forEach((r) => {
    const title = sanitizeCellText(r.examTitle || examTitle || '新导入考试').text;
    const date = sanitizeCellText(r.examDate || examDate || localDay()).text;
    const key = JSON.stringify([title,date]);
    if (!groups.has(key)) groups.set(key, { title, date, rows: [] });
    groups.get(key).rows.push(r);
  });

  const importedExams = [];
  let totalScoreRecords = 0;
  let totalQuestionRecords = 0;
  let newStudents = 0;
  let transferredStudents = 0;
  let absentCount = 0;

  for (const grp of groups.values()) {
    const examId = mergeExamId || `ex_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const subjectsObj = {};
    (subjectsMeta || []).forEach((s) => {
      subjectsObj[s.subject] = Number(s.fullScore) || getSubjectRule(s.subject).fullScore;
    });
    for(const row of grp.rows)Object.entries(row.subjectCells||{}).forEach(([sub,c])=>{const full=Number(c.fullScore)||subjectsObj[sub]||getSubjectRule(sub).fullScore; if(subjectsObj[sub]&&subjectsObj[sub]!==full)throw Error('同次考试同学科满分不一致');subjectsObj[sub]=full});

    // A subject is part of this imported exam only if at least one official record exists.
    const recorded=new Set(grp.rows.flatMap(row=>Object.entries(row.subjectCells||{}).filter(([,c])=>['PRESENT','ABSENT','EXEMPT','NO_SUBMIT'].includes(c.status)).map(([sub])=>sub)));
    for(const sub of Object.keys(subjectsObj))if(!recorded.has(sub))delete subjectsObj[sub];
    if(!Object.keys(subjectsObj).length)throw Error('没有实际成绩或明确考试状态可以导入');
    const classesInExam = [...new Set(grp.rows.map((r) => r.className || className || ''))];
    const examObj = {
      exam_id: examId,
      title: grp.title,
      exam_date: grp.date,
      grade_name: grp.rows[0]?.gradeName || '',
      class_name: classesInExam[0],
      classes: classesInExam,
      term: store.organization?.semester || '',
      exam_type: examType,
      subjects: subjectsObj,
      include_in_trend: true,
      include_in_term_summary: true,
      allow_cross_exam_compare: true,
      created_by: user?.user_id || 'system',
      created_at: new Date().toISOString()
    };
    let plan = {};
    if(mergeExamId){
      const original=store.exams.find(e=>e.exam_id===mergeExamId);
      if(!original||original.title!==grp.title||original.exam_date!==grp.date)throw Error('考试已经变更，请重新预览');
      plan=examClassSubjects(original);
      Object.assign(original.subjects,subjectsObj);
      original.classes=[...new Set([...(original.classes||[original.class_name]),...classesInExam])];
    }else store.exams.push(examObj);

    const savedExam = mergeExamId ? store.exams.find(e=>e.exam_id===mergeExamId) : examObj;
    const added = new Map();
    grp.rows.forEach((r) => {
      const { record: student, changeType } = upsertStudentPii({
        realName: sanitizeCellText(r.realName).text,
        studentNo: sanitizeCellText(r.studentNo).text,
        className: r.className || classesInExam[0],
        gradeName: sanitizeCellText(r.gradeName || '').text
      });
      if (changeType === 'CREATED') newStudents++;
      if (changeType === 'TRANSFERRED') transferredStudents++;

      Object.entries(r.subjectCells || {}).forEach(([sub, cell]) => {
        if(cell.status==='UNRECORDED')return;
        if(!added.has(student.class_name))added.set(student.class_name,new Set());
        added.get(student.class_name).add(sub);
        const full = Number(cell.fullScore) || subjectsObj[sub] || 100;
        const st = ['ABSENT', 'EXEMPT', 'NO_SUBMIT'].includes(cell.status) || cell.score === null || cell.score === ''
          ? (['EXEMPT', 'NO_SUBMIT'].includes(cell.status) ? cell.status : 'ABSENT')
          : 'PRESENT';
        if (st !== 'PRESENT') absentCount++;
        store.scores.push({
          exam_id: examId,
          student_uid: student.student_uid,
          subject: sub,
          score: st === 'PRESENT' ? Number(cell.score) : null,
          full_score: full,
          status: st,
          teacher_note: sanitizeCellText(r.teacherNote || '').text
        });
        totalScoreRecords++;
      });

      (r.questionCells || []).forEach((q) => {
        if (q.score !== null && q.score !== '' && !Number.isNaN(Number(q.score))) {
          store.questionScores.push({
            exam_id: examId,
            student_uid: student.student_uid,
            subject: q.subject,
            question_no: q.questionNo,
            question_type: q.questionType||'未标注题型',
            knowledge_point: sanitizeCellText(q.knowledgePoint).text,
            score: Number(q.score),
            full_score: Number(q.fullScore)
          });
          totalQuestionRecords++;
        }
      });
    });

    for (const [cls,subjects] of added) plan = addExamSubjects(plan,cls,subjects);
    savedExam.class_subjects = plan;
    importedExams.push(savedExam);
  }

  store.exams.sort((a, b) => String(a.exam_date).localeCompare(String(b.exam_date)));

  const qualityReport = {
    totalRecords: included.length,
    importedScoreRecords: totalScoreRecords,
    importedQuestionRecords: totalQuestionRecords,
    absentOrExemptCount: absentCount,
    newStudents,
    transferredStudents,
    undoVersionId: preVersion.version_id
  };

  store.dataImports.unshift({
    import_id: `imp_${Date.now().toString(36)}`,
    file_name: fileName,
    sheet_name: sheetName,
    exam_titles: importedExams.map((e) => e.title),
    quality_report: qualityReport,
    undo_version_id: preVersion.version_id,
    imported_by: user?.display_name || '教师',imported_by_id:user?.user_id||null,
    created_at: new Date().toISOString()
  });

  appendAuditLog({
    user,
    action: 'IMPORT_COMMIT',
    resource: importedExams.map((e) => e.exam_id).join(','),
    detail: `导入 ${importedExams.length} 次考试，共 ${totalScoreRecords} 条成绩（缺考/免考 ${absentCount} 条，历史快照 ${preVersion.version_id}）`
  });

  persist();

  return {
    importedExams,
    importedStudents: included.length,
    totalScoreRecords,
    totalQuestionRecords,
    undoVersionId: preVersion.version_id,
    qualityReport
  };
}


Object.assign(exports, { sanitizeCellText, validateUploadFile, parseScoreFilePreview, commitImportedRows });
exports.buildStandardTemplateCsv = buildStandardTemplateCsv;

});


__def("server/offlineRouter.js", function(exports, __req) {

const {
  appendAuditLog, clearAllData, exportFullBackup, getAnalyticsStore, initStore,
  listAllStudentsPii, getPiiVault, upsertStudentPii, persist, resetToSeedData, restoreFromBackupPayload, restoreVersionSnapshot
} = __req("server/db/store.js");
const { buildStandardTemplateCsv, commitImportedRows, parseScoreFilePreview } = __req("server/services/importParser.js");
const { compareClasses, computeAlerts, getClassAnalysis, getSelectedExamAnalysis, getLatestExamId, getSortedExams, getStudentProfile, listAllClasses, listStudentsOverview } = __req("server/services/analyticsEngine.js");
const { batchGenerateClassComms, generateCommunication, SCENARIOS, STYLES, WORKFLOW_STATUSES } = __req("server/services/commGenerator.js");
const { auditCommunicationText } = __req("server/services/contentAuditor.js");
const { handleChatQuery } = __req("server/services/agentService.js");
const { testExternalLlmConnection } = __req("server/services/llmClient.js");
const { buildTemporaryGroups, createIntervention, listInterventionsWithEffect, updateIntervention } = __req("server/services/interventionService.js");
const { buildReportPayload, exportReportToCsv, exportReportToExcel, exportReportToPdfHtml, exportReportToWord, REPORT_TYPES, saveReportVersion } = __req("server/services/reportExporter.js");
const { assertAdminAccess, assertClassAccess, assertStudentAccess, assertSubjectAccess, canAccessClass, canAccessSubject, resolveRequestUser, ROLE_DEFINITIONS } = __req("server/services/rbac.js");
const wb = __req("server/services/workbenchService.js");


/* Exam intake: all metadata validated before score writes; existing marks require correction approval. */
function v45IntakeContext(user,examId=''){
 const store=getAnalyticsStore(),exam=examId?store.exams.find(e=>e.exam_id===examId):null;
 if(examId&&!exam)throw new Error('该考试不存在或已删除');
 const allowedClasses=listAllClasses(user);const classes=exam?allowedClasses.filter(c=>(exam.classes?.length?exam.classes:[exam.class_name]).includes(c)):allowedClasses;
 if(exam&&!classes.length)throw new Error('当前账号无权查看该考试');
 const subjects=exam?Object.entries(exam.subjects||{}).filter(([s])=>canAccessSubject(user,s)).map(([name,full])=>({name,full})):Object.entries(store.settings.subjectRules||{}).filter(([s])=>canAccessSubject(user,s)).map(([name,r])=>({name,full:r.fullScore}));
 const roster=listAllStudentsPii().filter(s=>classes.includes(s.class_name)).map(s=>({uid:s.student_uid,no:s.student_no,name:s.real_name,className:s.class_name}));
 const uidSet=new Set(roster.map(r=>r.uid)),subSet=new Set(subjects.map(s=>s.name));
 const scores=exam?store.scores.filter(r=>r.exam_id===examId&&uidSet.has(r.student_uid)&&subSet.has(r.subject)).map(r=>({uid:r.student_uid,subject:r.subject,score:r.score,status:r.status,revision:r.revision||null})):[];return {exam:exam?scopeExam(exam,user):null,classes,subjects,roster,scores,canWrite:!!user.perms.canImport}
}
function v45PaperAccess(user,p){
 return (p.classes||[]).some(c=>canAccessClass(user,c))&&(p.subject==='ALL'||canAccessSubject(user,p.subject))
}
function v45SaveIntake(body,user){
 const numeric=v=>typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&v.trim()!==''&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v.trim())&&Number.isFinite(Number(v));
 if(!user?.perms?.canImport)throw new Error('当前账号没有成绩录入权限');
 const store=getAnalyticsStore(),existing=body.examId?store.exams.find(e=>e.exam_id===body.examId):null;if(body.examId&&!existing)throw new Error('所选考试已删除');
 const allowed=listAllClasses(user),classes=[...new Set(Array.isArray(body.classes)?body.classes:[])];
 if(!classes.length||classes.some(c=>!allowed.includes(c)||!canAccessClass(user,c)))throw new Error('请选择当前授权班级');
 const selected=Array.isArray(body.subjects)?body.subjects:[];
 if(!selected.length||selected.length>32)throw new Error('请选择至少一门学科');
 const subjectMap={};const subjectSet=new Set();
 for(const x of selected){const name=String(x.name||'').trim(),full=Number(x.full);if(!name||subjectSet.has(name)||!canAccessSubject(user,name)||!numeric(x.full)||full<=0||full>1000)throw new Error('学科名称或满分不正确');if(!existing&&!Object.hasOwn(store.settings.subjectRules||{},name))throw new Error('请先在系统设置添加学科');subjectSet.add(name);subjectMap[name]=full}
 let exam=existing;const title=String(body.title||'').trim().slice(0,100),date=String(body.date||''),type=String(body.type||'月考').trim().slice(0,20);
 if(existing){
  const examClasses=existing.classes?.length?existing.classes:[existing.class_name];if(classes.some(c=>!examClasses.includes(c)))throw new Error('补录班级必须属于原考试');for(const name of subjectSet)if(Number(existing.subjects?.[name])!==subjectMap[name])throw new Error('补录不能改变考试学科或满分');
 }else{
  if(!title||!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)throw new Error('请输入考试名称和有效日期');
  if(hasExamConflict(store.exams,title,date,Object.fromEntries(classes.map(c=>[c,subjectSet]))))throw new Error('已有同名、同日、同班级学科考试，请使用补录功能');
  exam={exam_id:'ex_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),title,exam_date:date,exam_type:type||'月考',grade_name:'',class_name:classes[0],classes,term:store.organization?.semester||'',subjects:subjectMap,include_in_trend:true,include_in_term_summary:true,allow_cross_exam_compare:true,created_by:user.user_id,created_at:new Date().toISOString()}
 }
 const roster=listAllStudentsPii(),byUid=new Map(roster.map(s=>[s.student_uid,s])),noSet=new Set(roster.map(s=>String(s.student_no))),fresh=new Map();
 for(const st of (Array.isArray(body.newStudents)?body.newStudents:[])){
  const id=String(st.uid||''),no=String(st.no||'').trim(),name=String(st.name||'').trim(),cl=String(st.className||'');
  if(!id.startsWith('new:')||fresh.has(id)||!no||no.length>40||!name||name.length>60||!classes.includes(cl)||noSet.has(no))throw new Error('新增学生的学号、姓名或班级冲突，请核对后提交');
  noSet.add(no);fresh.set(id,{student_no:no,real_name:name,class_name:cl,student_uid:id});
 }
 const existingKeys=new Set(store.scores.filter(r=>r.exam_id===exam.exam_id).map(r=>r.student_uid+'\u0000'+r.subject)),keys=new Set(),records=[];
 for(const cell of (Array.isArray(body.scores)?body.scores:[])){
  const uid=String(cell.uid||''),st=byUid.get(uid)||fresh.get(uid),subject=String(cell.subject||''),status=String(cell.status||''),key=uid+'\u0000'+subject;
  if(!st||!classes.includes(st.class_name)||!subjectSet.has(subject)||keys.has(key)||existingKeys.has(key))throw new Error('发现重复、越权或已录入的成绩；修改既有成绩须申请修正');
  if(!['PRESENT','ABSENT','EXEMPT','NO_SUBMIT'].includes(status))throw new Error('未知成绩状态');
  const score=status==='PRESENT'?Number(cell.score):null;if(status==='PRESENT'&&(!numeric(cell.score)||score<0||score>subjectMap[subject]))throw new Error('成绩超出该科满分，请核对');
  keys.add(key);records.push({exam_id:exam.exam_id,student_uid:uid,subject,score,full_score:subjectMap[subject],status,teacher_note:''})
 }
 const additions = new Map();
 if (existing && records.length) {
   for (const r of records) {
     const cls = (byUid.get(r.student_uid)||fresh.get(r.student_uid)).class_name;
     if(!additions.has(cls))additions.set(cls,new Set());
     additions.get(cls).add(r.subject);
   }
   if(hasExamConflict(store.exams,exam.title,exam.exam_date,Object.fromEntries(additions),exam.exam_id))throw new Error('同班同日同学科已有另一场同名考试，请核对补录对象');
 }
 const allPapers=store.v45ExamPapers||[],oldPaperIds=new Set(allPapers.map(p=>p.id)),papers=[];
 for(const f of (Array.isArray(body.papers)?body.papers:[])){
  const id=String(f.id||''),name=String(f.name||'').trim(),subject=String(f.subject||''),size=Number(f.size);
  if(!/^p_[a-z0-9_-]{8,100}$/i.test(id)||oldPaperIds.has(id)||!name||name.length>255||!subjectSet.has(subject)||!Number.isFinite(size)||size<=0||size>12*1024*1024)throw new Error('试卷附件信息不正确');
  oldPaperIds.add(id);papers.push({id,examId:exam.exam_id,name,size,type:String(f.type||''),subject,classes:[...classes],createdAt:new Date().toISOString(),owner:user.user_id})
 }
 if(existing&&!records.length&&!papers.length&&!fresh.size)throw new Error('没有新增成绩或试卷需要保存');
 const vault=getPiiVault(),beforeStudents={...vault.students},before={exams:store.exams.map(e=>e===existing?{...e}:e),scores:[...store.scores],v45ExamPapers:[...allPapers],auditLogs:[...store.auditLogs]};
 try{
  const aliases=new Map();for(const [temp,st] of fresh){const x=upsertStudentPii({realName:st.real_name,studentNo:st.student_no,className:st.class_name,gradeName:exam.grade_name||''});aliases.set(temp,x.record.student_uid)}
  if(!existing)store.exams.push(exam);
  if(additions.size){
    let plan=examClassSubjects(exam);
    for(const [cls,subjects] of additions)plan=addExamSubjects(plan,cls,subjects);
    exam.class_subjects=plan;
  }
  store.scores.push(...records.map(r=>({...r,student_uid:aliases.get(r.student_uid)||r.student_uid})));
  store.v45ExamPapers=[...allPapers,...papers];store.exams.sort((x,y)=>String(x.exam_date).localeCompare(String(y.exam_date)));
  appendAuditLog({user,action:existing?'EXAM_SUPPLEMENT':'EXAM_CREATE',resource:exam.exam_id,detail:'保存 '+records.length+' 条成绩、'+papers.length+' 份试卷'});
  persist(true);
 }catch(e){vault.students=beforeStudents;store.exams=before.exams;store.scores=before.scores;store.v45ExamPapers=before.v45ExamPapers;store.auditLogs=before.auditLogs;persist();throw new Error('未完成保存：'+(e.message||'本地存储失败'))}
 return {exam:scopeExam(exam,user),scoreCount:records.length,paperCount:papers.length,newStudentCount:fresh.size}
}


initStore();

function parseQuery(search) {
  const q = {};
  const sp = new URLSearchParams(search || '');
  for (const [k, v] of sp.entries()) q[k] = v;
  return q;
}

function makeJsonRes(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data)
  };
}

async function routeApi(rawUrl, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const [pathname, searchPart] = String(rawUrl).split('?');
  const query = parseQuery(searchPart);
  const headers = {};
  Object.entries(options.headers || {}).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });

  let body = {};
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (typeof options.body === 'string' && options.body) {
    try { body = JSON.parse(options.body); } catch { body = {}; }
  } else if (options.body && typeof options.body === 'object') {
    body = options.body;
  }

  const req = { method, pathname, query, headers, body, params: {} };
  req.user = resolveRequestUser({...req,authenticatedUser:options.authenticatedUser});

  const match = (m, pattern) => {
    if (method !== m) return false;
    const pParts = pattern.split('/').filter(Boolean);
    const uParts = pathname.split('/').filter(Boolean);
    if (pParts.length !== uParts.length) return false;
    const params = {};
    for (let i = 0; i < pParts.length; i++) {
      if (pParts[i].startsWith(':')) params[pParts[i].slice(1)] = decodeURIComponent(uParts[i]);
      else if (pParts[i] !== uParts[i]) return false;
    }
    req.params = params;
    return true;
  };

  try {
    const store = getAnalyticsStore();

    if (match('GET', '/api/bootstrap')) {
      const exams = getSortedExams();
      const classes = listAllClasses(req.user);
      const unreadNotifs = wb.listNotifications({ user: req.user }).filter((n) => !n.read).length;
      const pendingTodos = wb.listTodos({ user: req.user }).filter((t) => !['DONE', 'CANCELLED'].includes(t.status)).length;
      return makeJsonRes({
        currentUser: req.user, users: req.user.role_code==='school_admin'?store.users:[req.user], roles: ROLE_DEFINITIONS, organization: store.organization,
        classes, exams, latestExamId: getLatestExamId(),
        studentCount: listAllStudentsPii().filter((s) => canAccessClass(req.user, s.class_name)).length,
        unreadNotifications: unreadNotifs, pendingTodosCount: pendingTodos,
        attendanceStatuses: wb.ATTENDANCE_STATUSES, attendanceLabels: wb.ATTENDANCE_LABELS,
        scenarios: SCENARIOS, styles: STYLES, workflowStatuses: WORKFLOW_STATUSES,
        reportTypes: REPORT_TYPES, templates: (store.templates||[]).filter(x=>req.user.role_code==='school_admin'||x.owner_user_id===req.user.user_id),
        dataVersions: store.dataVersions || [], dataImports: store.dataImports || [],
        savedQueries: (store.savedQueries || []).filter((q) => q.user_id === req.user.user_id),
        settings: {
          subjectRules: Object.fromEntries(Object.entries(store.settings.subjectRules).filter(([sub])=>req.user.allowed_subjects.includes('*')||req.user.allowed_subjects.includes(sub))),
          analysisRules: store.settings.analysisRules,
          alertThresholds: store.settings.alertThresholds,
          llmConfig: { ...store.settings.llmConfig, hasApiKey: !!store.settings.llmConfig.apiKey, apiKey: store.settings.llmConfig.apiKey ? '••••••••' : '' }
        }
      });
    }

    if (match('GET', '/api/search')) {
      const q = String(query.q || '').trim().toLowerCase();
      if (!q) return makeJsonRes({ students: [], exams: [], alerts: [], todos: [], resources: [], schedules: [] });
      const examId = query.examId || getLatestExamId();
      const students = listStudentsOverview(examId, { user: req.user,className:query.className||'ALL' }).filter((s) => String(s.real_name).toLowerCase().includes(q) || String(s.student_no).toLowerCase().includes(q) || String(s.class_name).toLowerCase().includes(q)).slice(0, 8).map(({guardian_contact_masked,...x})=>x);
      const exams = getSortedExams().filter((e) => e.title.toLowerCase().includes(q)).slice(0, 5);
      const alerts = examId ? computeAlerts(examId, { user: req.user }).alerts.filter((a) => a.real_name.toLowerCase().includes(q) || a.typeLabel.toLowerCase().includes(q) || a.evidence.toLowerCase().includes(q)).slice(0, 6) : [];
      const todos = wb.listTodos({ user: req.user }).filter((t) => t.title.toLowerCase().includes(q)).slice(0, 5);
      const resources = wb.listResources({ user: req.user, q }).slice(0, 5);
      const schedules = wb.listSchedules({ user: req.user }).filter((s) => s.topic.toLowerCase().includes(q) || s.subject.toLowerCase().includes(q)).slice(0, 5);
      return makeJsonRes({ students, exams, alerts, todos, resources, schedules });
    }

    // Workbench APIs
    if (match('GET', '/api/workbench/summary')) return makeJsonRes(wb.getWorkbenchSummary({ user: req.user, className: query.className || 'ALL', examId: query.examId || null, today: query.today || undefined }));
    if (match('GET', '/api/schedules')) return makeJsonRes({ schedules: wb.listSchedules({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/schedules')) return makeJsonRes({ ok: true, schedule: wb.createSchedule(body, req.user) });
    if (match('PUT', '/api/schedules/:id')) return makeJsonRes({ ok: true, schedule: wb.updateSchedule(req.params.id, body, req.user) });
    if (match('DELETE', '/api/schedules/:id')) return makeJsonRes(wb.deleteSchedule(req.params.id, req.user));

    if (match('GET', '/api/todos')) return makeJsonRes({ todos: wb.listTodos({ user: req.user, className: query.className || 'ALL', scope: query.scope || 'all' }) });
    if (match('POST', '/api/todos')) return makeJsonRes({ ok: true, todo: wb.createTodo(body, req.user) });
    if (match('PUT', '/api/todos/:id')) return makeJsonRes({ ok: true, todo: wb.updateTodo(req.params.id, body, req.user) });
    if (match('DELETE', '/api/todos/:id')) return makeJsonRes(wb.deleteTodo(req.params.id, req.user));

    if (match('GET', '/api/notifications')) return makeJsonRes({ notifications: wb.listNotifications({ user: req.user }) });
    if (match('PUT', '/api/notifications/:id/read')) return makeJsonRes(wb.markNotificationRead(req.params.id, req.user));

    if (match('GET', '/api/teaching/plans')) return makeJsonRes({ plans: wb.listTeachingPlans({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/teaching/plans')) return makeJsonRes({ ok: true, plan: wb.createTeachingPlan(body, req.user) });
    if (match('PUT', '/api/teaching/plans/:id')) return makeJsonRes({ ok: true, plan: wb.updateTeachingPlan(req.params.id, body, req.user) });

    if (match('DELETE', '/api/teaching/plans/:id')) return makeJsonRes(wb.deleteTeachingPlan(req.params.id,req.user));
    if (match('GET', '/api/teaching/preps')) return makeJsonRes({ preps: wb.listLessonPreps({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/teaching/preps/generate')) return makeJsonRes({ ok: true, prep: await wb.generateLessonPrep(body, req.user) });
    if (match('PUT', '/api/teaching/preps/:id')) return makeJsonRes({ ok: true, prep: wb.updateLessonPrep(req.params.id, body, req.user) });

    if (match('GET', '/api/teaching/assignments')) return makeJsonRes({ assignments: wb.listAssignments({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/teaching/assignments')) return makeJsonRes({ ok: true, assignment: wb.createAssignment(body, req.user) });
    if (match('PUT', '/api/teaching/assignments/:id')) return makeJsonRes({ ok: true, assignment: wb.updateAssignment(req.params.id, body, req.user) });

    if (match('GET', '/api/teaching/assessments')) return makeJsonRes({ assessments: wb.listAssessments({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/teaching/assessments')) return makeJsonRes({ ok: true, assessment: wb.createAssessment(body, req.user) });
    if (match('PUT', '/api/teaching/assessments/:id')) return makeJsonRes({ ok: true, assessment: wb.reviewAndUpdateAssessment(req.params.id, body, req.user) });

    if (match('GET', '/api/resources')) return makeJsonRes({ resources: wb.listResources({ user: req.user, q: query.q || '', category: query.category || 'ALL' }) });
    if (match('POST', '/api/resources')) return makeJsonRes({ ok: true, resource: wb.createResource(body, req.user) });
    if (match('POST', '/api/resources/:id/reuse')) return makeJsonRes({ ok: true, result: wb.reuseResourceWithBinding(req.params.id, body, req.user) });
    if (match('DELETE', '/api/resources/:id')) return makeJsonRes(wb.deleteResource(req.params.id, req.user));

    if (match('GET', '/api/attendance')) return makeJsonRes(wb.getAttendance({ user: req.user, className: query.className || 'ALL', date: query.date || undefined, session: query.session || '早自习/全日' }));
    if (match('POST', '/api/attendance')) return makeJsonRes({ ok: true, attendance: wb.saveAttendance({ ...body, user: req.user }) });

    if (match('GET', '/api/leaves')) return makeJsonRes({ leaves: wb.listLeaves({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/leaves')) return makeJsonRes({ ok: true, leave: wb.createLeave(body, req.user) });
    if (match('PUT', '/api/leaves/:id')) return makeJsonRes({ ok: true, leave: wb.updateLeave(req.params.id, body, req.user) });

    if (match('GET', '/api/activities')) return makeJsonRes({ activities: wb.listActivities({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/activities')) return makeJsonRes({ ok: true, activity: wb.createActivity(body, req.user) });
    if (match('PUT', '/api/activities/:id')) return makeJsonRes({ ok: true, activity: wb.updateActivity(req.params.id, body, req.user) });

    if (match('GET', '/api/duties')) return makeJsonRes({ duties: wb.listDuties({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/duties')) return makeJsonRes({ ok: true, duty: wb.createDuty(body, req.user) });
    if (match('PUT', '/api/duties/:id')) return makeJsonRes({ ok: true, duty: wb.updateDuty(req.params.id, body, req.user) });

    if (match('GET', '/api/collabs')) return makeJsonRes({ collabs: wb.listCollabs({ user: req.user, className: query.className || 'ALL' }) });
    if (match('POST', '/api/collabs')) return makeJsonRes({ ok: true, collab: wb.createCollab(body, req.user) });
    if (match('PUT', '/api/collabs/:id')) return makeJsonRes({ ok: true, collab: wb.updateCollab(req.params.id, body, req.user) });

    if (match('GET', '/api/students/:uid/growth-notes')) return makeJsonRes({ growthNotes: wb.listGrowthNotes({ user: req.user, studentUid: req.params.uid }) });
    if (match('POST', '/api/students/:uid/growth-notes')) return makeJsonRes({ ok: true, note: wb.createGrowthNote({ ...body, student_uid: req.params.uid }, req.user) });

    if (match('GET', '/api/class-weekly-report')) return makeJsonRes(wb.buildClassWeeklyReport({ user: req.user, className: query.className || 'ALL', mode: query.mode === 'internal' ? 'internal' : 'public', examId: query.examId || null }));

    if (match('POST', '/api/agent/confirm-action')) {
      if (body.type === 'create_todo') {
        const todo = wb.createTodo(body.payload || {}, req.user);
        return makeJsonRes({ ok: true, message: '已创建跟进待办「' + todo.title + '」', todo });
      }
      return makeJsonRes({ error: '不支持的确认动作类型' }, 400);
    }

    // Exam intake and paper metadata (file blobs remain in browser-local storage).
    if(match('GET','/api/v45/intake/context'))return makeJsonRes(v45IntakeContext(req.user,query.examId||''));
    if(match('POST','/api/v45/intake/save'))return makeJsonRes(v45SaveIntake(body,req.user));
    if(match('GET','/api/v45/papers')){
      const exam=store.exams.find(e=>e.exam_id===query.examId);if(!exam)return makeJsonRes({papers:[]});
      const cls=query.className||'ALL';if(cls!=='ALL')assertClassAccess(req.user,cls,'READ_EXAM_PAPERS');
      const papers=(store.v45ExamPapers||[]).filter(p=>p.examId===exam.exam_id&&v45PaperAccess(req.user,p)&&(cls==='ALL'||p.classes.includes(cls))).map(p=>({...p,canRemove:req.user.role_code==='school_admin'||(p.owner===req.user.user_id&&p.classes.every(c=>canAccessClass(req.user,c)))}));
      return makeJsonRes({papers});
    }
    if(match('DELETE','/api/v45/papers/:id')){
      const p=(store.v45ExamPapers||[]).find(v=>v.id===req.params.id);if(!p)return makeJsonRes({error:'试卷不存在'},404);
      if(!v45PaperAccess(req.user,p)||!(req.user.role_code==='school_admin'||p.owner===req.user.user_id&&p.classes.every(c=>canAccessClass(req.user,c))))return makeJsonRes({error:'当前账号不能移除该附件'},403);
      const before=store.v45ExamPapers;store.v45ExamPapers=before.filter(v=>v.id!==p.id);try{persist(true)}catch(e){store.v45ExamPapers=before;throw Error('本地存储失败')}
      return makeJsonRes({ok:true});
    }
    // Import & Exams & Scores
    if (match('POST', '/api/import/preview')) {
      if (!(body instanceof FormData)) return makeJsonRes({ error: '请选择 CSV 成绩表文件' }, 400);
      const file = body.get('file');
      if (!file) return makeJsonRes({ error: '请上传 CSV 成绩表文件' }, 400);
      const customMappingRaw = body.get('customMapping');
      const customMapping = customMappingRaw ? JSON.parse(customMappingRaw) : null;
      const text = await file.text();
      return makeJsonRes(parseScoreFilePreview(text, file.name, body.get('sheetName') || null, customMapping));
    }
    if (match('POST', '/api/import/commit')) return makeJsonRes(commitImportedRows(body, req.user));
    if (match('GET', '/api/versions')) return makeJsonRes({ versions: store.dataVersions || [], imports: store.dataImports || [] });
    if (match('POST', '/api/versions/:versionId/restore')) return makeJsonRes({ ok: true, restored: restoreVersionSnapshot(req.params.versionId, req.user) });

    if (match('PUT', '/api/exams/:examId')) {
      const ex = store.exams.find((e) => e.exam_id === req.params.examId);
      if (!ex) return makeJsonRes({ error: '未找到该考试' }, 404);
      if (typeof body.title === 'string') ex.title = body.title.trim();
      if (typeof body.exam_type === 'string') ex.exam_type = body.exam_type;
      if (typeof body.include_in_trend === 'boolean') ex.include_in_trend = body.include_in_trend;
      if (typeof body.include_in_term_summary === 'boolean') ex.include_in_term_summary = body.include_in_term_summary;
      if (typeof body.allow_cross_exam_compare === 'boolean') ex.allow_cross_exam_compare = body.allow_cross_exam_compare;
      persist();
      return makeJsonRes({ ok: true, exam: ex });
    }
    if (match('DELETE', '/api/exams/:examId')) {
      const { examId } = req.params;
      store.exams = store.exams.filter((e) => e.exam_id !== examId);
      store.scores = store.scores.filter((s) => s.exam_id !== examId);
      store.questionScores = store.questionScores.filter((q) => q.exam_id !== examId);
      store.communications = store.communications.filter((c) => c.exam_id !== examId);
      appendAuditLog({ user: req.user, action: 'EXAM_DELETE', resource: examId, detail: '删除考试 ' + examId });
      persist();
      return makeJsonRes({ ok: true, remainingExams: store.exams.length });
    }
    // Grade correction and direct score writes are handled by the authoritative business gateway.

    // Analysis & Students
    if (match('GET', '/api/analysis/multi')){
      let ids;try{ids=JSON.parse(query.examIds||'[]')}catch{return makeJsonRes({error:'考试选择格式错误'},400)}
      if(!Array.isArray(ids)||ids.some(x=>typeof x!=='string'))return makeJsonRes({error:'考试选择格式错误'},400);
      const subject=query.subject||'ALL',className=query.className||'ALL';
      if(className!=='ALL')assertClassAccess(req.user,className,'READ_MULTI_ANALYSIS');
      if(subject!=='ALL')assertSubjectAccess(req.user,subject,'READ_MULTI_ANALYSIS');
      return makeJsonRes(getSelectedExamAnalysis(ids,subject,{user:req.user,className}));
    }
    if (match('GET', '/api/analysis/class')) {
      const { examId, subject = 'ALL', className = 'ALL', trendFilter = 'ALL' } = query;
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_CLASS_ANALYSIS');
      if (subject !== 'ALL') assertSubjectAccess(req.user, subject, 'READ_SUBJECT_ANALYSIS');
      return makeJsonRes(getClassAnalysis(examId || null, subject, { user: req.user, className, trendFilter }));
    }
    if (match('GET', '/api/analysis/compare-classes')) {
      if (!req.user.perms.canCompareClasses) {
        const err = new Error('权限不足：跨班级成绩对比仅限年级组长或学校管理员查看'); err.statusCode = 403; throw err;
      }
      return makeJsonRes(compareClasses(query.examId || null, query.subject || 'ALL', req.user));
    }
    if (match('GET', '/api/students')) {
      const className = query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'LIST_STUDENTS');
      return makeJsonRes({ students: listStudentsOverview(query.examId || null, { user: req.user, className }) });
    }
    if (match('GET', '/api/students/:uid')) {
      assertStudentAccess(req.user, req.params.uid, 'READ_STUDENT_PROFILE');
      const prof = getStudentProfile(req.params.uid, query.examId || null, req.user);
      if (!prof) return makeJsonRes({ error: '未找到该学生档案' }, 404);
      return makeJsonRes(prof);
    }
    if (match('POST', '/api/students/:uid/goals')) {
      assertStudentAccess(req.user, req.params.uid, 'CREATE_STAGE_GOAL');
      const goal = {
        goal_id: 'goal_' + Date.now().toString(36), student_uid: req.params.uid, subject: body.subject || 'ALL',
        baseline_exam_id: body.baseline_exam_id || getLatestExamId(), baseline_value: Number(body.baseline_value) || 0,
        target_value: Number(body.target_value), deadline_date: body.deadline_date || '', note: String(body.note || '').trim(),
        created_by: req.user.user_id, created_at: new Date().toISOString()
      };
      if (Number.isNaN(goal.target_value)) throw new Error('请输入有效的目标分数或得分率');
      store.stageGoals.unshift(goal);
      persist();
      return makeJsonRes({ ok: true, goal });
    }

    // Alerts, Interventions, Comms
    if (match('GET', '/api/alerts')) {
      const className = query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_ALERTS');
      return makeJsonRes(computeAlerts(query.examId || null, { user: req.user, className }));
    }
    if (match('PUT', '/api/alerts/action')) {
      const { alertKey, alertKeys, status, note, due_date, snooze_until, className='ALL' } = body;
      const keys = Array.isArray(alertKeys) ? alertKeys : (alertKey ? [alertKey] : []);
      if (!keys.length) return makeJsonRes({ error:'缺少提醒标识 alertKey' },400);
      if(className!=='ALL')assertClassAccess(req.user,className,'UPDATE_ALERT');
      const exams=[...new Set(keys.map(k=>String(k).split(':')[0]))];
      const allowed=new Set(exams.flatMap(id=>computeAlerts(id,{user:req.user,className}).alerts.map(a=>a.alertKey)));
      if(keys.some(k=>!allowed.has(k)))return makeJsonRes({error:'提醒已变化或不在当前授权范围，请刷新后再操作'},403);
      const todayLocal=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
      if(status==='SNOOZED'&&(!/^\d{4}-\d{2}-\d{2}$/.test(snooze_until||'')||snooze_until<=todayLocal))return makeJsonRes({error:'请选择今天之后的重新提醒日期'},400);
      const validStatus = ['ACTIVE', 'FOLLOWED', 'SNOOZED', 'DISMISSED'].includes(status) ? status : 'ACTIVE';
      keys.forEach((k) => {
        store.alertActions[k] = {
          status: validStatus, note: String(note ?? store.alertActions[k]?.note ?? ''),
          due_date: due_date ?? store.alertActions[k]?.due_date ?? '',
          snooze_until: snooze_until ?? store.alertActions[k]?.snooze_until ?? '',
          updated_by: req.user.user_id, updated_at: new Date().toISOString()
        };
      });
      persist();
      return makeJsonRes({ ok: true, updatedCount: keys.length });
    }
    if (match('GET', '/api/interventions')) {
      const className = query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_INTERVENTIONS');
      const groupsPayload = buildTemporaryGroups(query.examId || null, { user: req.user, className });
      const interventions = listInterventionsWithEffect({ user: req.user, className });
      return makeJsonRes({ ...groupsPayload, interventions });
    }
    if (match('POST', '/api/interventions')) return makeJsonRes({ ok: true, intervention: createIntervention(body, req.user) });
    if (match('PUT', '/api/interventions/:id')) return makeJsonRes({ ok: true, intervention: updateIntervention(req.params.id, body, req.user) });

    if (match('GET', '/api/comms')) {
      const examId = query.examId || getLatestExamId();
      const items = store.communications.filter((c) => (!examId || c.exam_id === examId) && (!query.className||query.className==='ALL'||query.className===c.class_name) && canAccessClass(req.user, c.class_name) && (req.user.role_code==='school_admin'||req.user.allowed_subjects.includes('*')||req.user.allowed_subjects.includes(c.subject)&&c.created_by===req.user.user_id));
      return makeJsonRes({ communications: items });
    }
    if (match('POST', '/api/comms/generate')) return makeJsonRes(await generateCommunication({ ...body, user: req.user }));
    if (match('POST', '/api/comms/batch')) {
      const items = await batchGenerateClassComms({ ...body, user: req.user });
      return makeJsonRes({ count: items.length, communications: items });
    }
    if (match('PUT', '/api/comms/:commId')) {
      const item = store.communications.find((c) => c.comm_id === req.params.commId);
      if (!item) return makeJsonRes({ error: '未找到该沟通记录' }, 404);
      assertClassAccess(req.user, item.class_name, 'EDIT_COMM');
      if(req.user.role_code!=='school_admin'&&!req.user.allowed_subjects.includes('*')&&item.created_by!==req.user.user_id)throw Object.assign(Error('无权编辑该沟通记录'),{statusCode:403});
      if (typeof body.content === 'string') {
        const contentChanged = body.content !== item.content;
        item.content = body.content;
        item.audit = auditCommunicationText(item.content, { targetStudentUid: item.student_uid, isParentFacing: true, user:req.user, className:item.class_name });
        if (contentChanged) {
          if (!Array.isArray(item.versions)) item.versions = [];
          item.versions.unshift({ version: item.versions.length + 1, style: (item.style_label || '教师编辑') + '（修订）', content: item.content, created_at: new Date().toISOString() });
          item.approved = false; item.workflow_status = '待审核';
        }
      }
      if((body.approved===true||['已审核','已复制','已手动发送','已跟进'].includes(body.workflow_status))&&!item.audit?.passed)throw Error('请先修正沟通内容中的合规提示，再审核');
      if(['已复制','已手动发送','已跟进'].includes(body.workflow_status)&&!item.approved)throw Error('请先完成审核');
      if (typeof body.workflow_status === 'string' && WORKFLOW_STATUSES.includes(body.workflow_status)) {
        item.workflow_status = body.workflow_status;
        item.approved = ['已审核', '已复制', '已手动发送', '已跟进'].includes(item.workflow_status);
      } else if (typeof body.approved === 'boolean') {
        item.approved = body.approved;
        item.workflow_status = body.approved ? '已审核' : '待审核';
      }
      if (typeof body.follow_up_date === 'string') item.follow_up_date = body.follow_up_date;
      item.updated_by = req.user.display_name;
      item.updated_at = new Date().toISOString();
      persist();
      return makeJsonRes(item);
    }

    // AI Agent, Reports, Templates, RBAC, Settings, Data
    if (match('GET', '/api/agent/history')) {
      return makeJsonRes({
        history:(store.chatHistory||[]).filter(c=>c.user_id===req.user.user_id&&(c.role_code?c.role_code===req.user.role_code:!(req.user.role_profiles||[]).length)&&(!query.className||c.class_name===query.className)),
        savedQueries:(store.savedQueries||[]).filter(q=>q.user_id===req.user.user_id&&(q.role_code?q.role_code===req.user.role_code:!(req.user.role_profiles||[]).length))
      });
    }
    if (match('POST', '/api/agent/chat')) return makeJsonRes(await handleChatQuery({ ...body, user: req.user }));
    if (match('POST', '/api/agent/save-query')) {
      const rec = { query_id: 'sq_' + Date.now().toString(36), user_id: req.user.user_id,role_code:req.user.role_code, question: String(body.question || ''), summary: String(body.summary || '').slice(0, 140), created_at: new Date().toISOString() };
      store.savedQueries.unshift(rec);
      persist();
      return makeJsonRes({ ok: true, saved: rec });
    }
    if (match('GET', '/api/reports/preview')) {
      return makeJsonRes(await buildReportPayload({ ...query, showSignature: query.showSignature !== 'false', hideExactScore: query.hideExactScore === 'true', user: req.user }));
    }
    if (match('GET', '/api/templates')) return makeJsonRes({ templates: (store.templates||[]).filter(x=>req.user.role_code==='school_admin'||x.owner_user_id===req.user.user_id) });
    if (match('POST', '/api/templates')) {
      const tpl = { template_id: 'tpl_' + Date.now().toString(36), owner_user_id:req.user.user_id, kind: body.kind || 'comm', name: String(body.name || '未命名模板').trim(), config: body.config || {}, updated_at: new Date().toISOString() };
      store.templates.unshift(tpl);
      persist();
      return makeJsonRes({ ok: true, template: tpl });
    }
    if (match('DELETE', '/api/templates/:id')) {
      store.templates = (store.templates || []).filter((t) => t.template_id !== req.params.id);
      persist();
      return makeJsonRes({ ok: true });
    }
    if (match('GET', '/api/rbac/users')) {
      return makeJsonRes({
        currentUser: req.user, users: req.user.role_code==='school_admin'?store.users:[req.user], roles: ROLE_DEFINITIONS,
        auditLogs: req.user.perms.canManageUsers ? store.auditLogs.slice(0, 80) : store.auditLogs.filter((l) => l.user_id === req.user.user_id).slice(0, 40)
      });
    }
    if (match('PUT', '/api/rbac/users/:userId')) {
      assertAdminAccess(req.user, 'UPDATE_USER_RBAC');
      const target = store.users.find((u) => u.user_id === req.params.userId);
      if (!target) return makeJsonRes({ error: '未找到用户' }, 404);
      if (body.role_code && ROLE_DEFINITIONS[body.role_code]) { target.role_code = body.role_code; target.role_name = ROLE_DEFINITIONS[body.role_code].name; }
      if (Array.isArray(body.allowed_classes)) target.allowed_classes = body.allowed_classes;
      if (Array.isArray(body.allowed_subjects)) target.allowed_subjects = body.allowed_subjects;
      appendAuditLog({ user: req.user, action: 'RBAC_UPDATE', resource: target.user_id, detail: '更新 ' + target.display_name + ' 权限' });
      persist();
      return makeJsonRes({ ok: true, user: target });
    }
    if (match('PUT', '/api/settings')) {
      if (body.subjectRules) store.settings.subjectRules = { ...store.settings.subjectRules, ...body.subjectRules };
      if (body.analysisRules) store.settings.analysisRules = { ...store.settings.analysisRules, ...body.analysisRules };
      if (body.alertThresholds) store.settings.alertThresholds = { ...store.settings.alertThresholds, ...body.alertThresholds };
      if (body.organization) store.organization = { ...store.organization, ...body.organization };
      if (body.llmConfig) {
        const incoming = { ...body.llmConfig };
        incoming.apiKey=''; incoming.enabled=!!incoming.enabled; incoming.desensitizeBeforeCall=true;
        store.settings.llmConfig = { ...store.settings.llmConfig, ...incoming };
      }
      appendAuditLog({ user: req.user, action: 'SETTINGS_UPDATE', resource: 'settings', detail: '更新系统配置' });
      persist();
      return makeJsonRes({ ok: true, settings: store.settings });
    }
    if (match('POST', '/api/settings/test-llm')) {
      const cfg = { ...store.settings.llmConfig, ...body };
      if (cfg.apiKey === '••••••••') cfg.apiKey = store.settings.llmConfig.apiKey;
      return makeJsonRes(await testExternalLlmConnection(cfg));
    }
    if (match('POST', '/api/data/seed')) return makeJsonRes({ ok: true, summary: resetToSeedData() });
    if (match('POST', '/api/data/clear')) { clearAllData(req.user); return makeJsonRes({ ok: true }); }
    if (match('POST', '/api/data/restore')) { return makeJsonRes(restoreFromBackupPayload(body, req.user)); }

    return makeJsonRes({ error: '未知接口：' + method + ' ' + pathname }, 404);
  } catch (err) {
    return makeJsonRes({ error: err?.message || '操作失败' }, err?.statusCode || 400);
  }
}


Object.assign(exports,{routeApi,buildReportPayload,saveReportVersion});
});


function visibleClasses(exam,user) {
  const plan=examClassSubjects(exam);
  return (exam.classes||exam.class_names||[exam.class_name]).filter(cls=>
    (user.allowed_classes.includes('*')||user.allowed_classes.includes(cls)) &&
    (user.allowed_subjects.includes('*')||plan[cls]?.some(s=>user.allowed_subjects.includes(s))));
}
function examVisible(exam,user) {
  return visibleClasses(exam,user).length>0;
}
function scopeExam(exam,user) {
  const classes=visibleClasses(exam,user),plan=examClassSubjects(exam);
  const subjects=Object.fromEntries(Object.entries(exam.subjects||{}).filter(([s])=>
    (user.allowed_subjects.includes('*')||user.allowed_subjects.includes(s)) &&
    classes.some(cls=>plan[cls]?.includes(s))));
  const class_subjects=Object.fromEntries(classes.map(cls=>[cls,(plan[cls]||[]).filter(s=>Object.hasOwn(subjects,s))]));
  const scoped={...exam,classes,class_subjects,subjects,class_name:classes.includes(exam.class_name)?exam.class_name:classes[0]||''};
  if(Array.isArray(exam.class_names))scoped.class_names=classes;
  return scoped;
}
const router=__req('server/offlineRouter.js');
return {store,router,rbac:__req('server/services/rbac.js'),analytics:__req('server/services/analyticsEngine.js'),comms:__req('server/services/commGenerator.js'),auditor:__req('server/services/contentAuditor.js'),exporter:__req('server/services/reportExporter.js'),importer:__req('server/services/importParser.js'),examVisible,scopeExam,examClassSubjects,hasExamConflict,setCurrentUser:(u,readOnly=false)=>{currentAuthUser=u;readIndexed=!!u&&readOnly;readScoreIndex=null;legacyPlans=null}};
};
