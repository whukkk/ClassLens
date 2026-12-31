import { getDb, initDatabase, runInTransaction } from './database.js';
import { newId } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';

let piiCache = null;
let analyticsCache = null;

export function defaultSubjectRules() {
  return {
    语文: { fullScore: 120, passScore: 72, excellentScore: 102, lowScore: 54, weight: 1.0 },
    数学: { fullScore: 120, passScore: 72, excellentScore: 102, lowScore: 54, weight: 1.0 },
    英语: { fullScore: 120, passScore: 72, excellentScore: 102, lowScore: 54, weight: 1.0 },
    物理: { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    化学: { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    道法: { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    历史: { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    生物: { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 },
    地理: { fullScore: 100, passScore: 60, excellentScore: 85, lowScore: 45, weight: 1.0 }
  };
}

export function defaultSettings() {
  return {
    subjectRules: defaultSubjectRules(),
    analysisRules: {
      targetScoreRate: 80,
      enableScaleConversion: true,
      retentionDays: 365
    },
    alertThresholds: {
      continuousDropCount: 3,
      continuousDropRate: 2.5,
      singleSubjectDropRate: 10,
      imbalanceSpreadRate: 22,
      volatilityStdRate: 8,
      progressStreakCount: 3,
      kpConcentrationLossRate: 38
    }
  };
}

const COLLECTION_DEFAULTS = {
  alertActions: {},
  interventions: [],
  stageGoals: [],
  communications: [],
  reports: [],
  templates: [],
  dataImports: [],
  savedQueries: [],
  schedules: [],
  todos: [],
  notifications: [],
  teachingPlans: [],
  lessonPreps: [],
  assignments: [],
  assessments: [],
  resources: [],
  attendance: [],
  leaveRequests: [],
  classActivities: [],
  dutySchedules: [],
  teacherCollabs: [],
  studentGrowthNotes: [],
  studentPracticeTopics: {},
  settings: null
};

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function defaultOrg() {
  const year = new Date().getFullYear();
  return {
    org_id: 'org_default',
    name: '未命名学校',
    academic_year: `${year}-${year + 1}学年`,
    semester: `${year}学年`,
    retention_days: 365
  };
}

function loadFromSqlite() {
  const db = getDb();

  // 1. Organization
  let orgRow = db.prepare('SELECT * FROM organizations LIMIT 1').get();
  if (!orgRow) {
    const def = defaultOrg();
    db.prepare(`
      INSERT INTO organizations (org_id, name, academic_year, semester, retention_days, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(def.org_id, def.name, def.academic_year, def.semester, def.retention_days, new Date().toISOString());
    orgRow = def;
  }

  // 2. Users (never expose password_hash into analyticsCache)
  const userRows = db.prepare('SELECT * FROM users ORDER BY created_at ASC').all();
  const users = userRows.map((u) => ({
    user_id: u.user_id,
    org_id: u.org_id,
    username: u.username,
    display_name: u.display_name,
    role_code: u.role_code,
    role_name: u.role_name,
    allowed_grades: safeJsonParse(u.allowed_grades_json, ['*']),
    allowed_classes: safeJsonParse(u.allowed_classes_json, ['*']),
    allowed_subjects: safeJsonParse(u.allowed_subjects_json, ['*']),
    role_profiles: safeJsonParse(u.role_profiles_json, []),
    is_active: !!u.is_active,
    must_change_password: !!u.must_change_password,
    created_at: u.created_at,
    updated_at: u.updated_at
  }));

  // 3. Classes registry
  const classRows = db.prepare('SELECT * FROM classes_registry ORDER BY class_name ASC').all();
  const classesRegistry = classRows.map((c) => ({
    class_name: c.class_name,
    grade_name: c.grade_name,
    homeroom_user_id: c.homeroom_user_id,
    created_at: c.created_at
  }));

  // 4. Student PII
  const stuRows = db.prepare('SELECT * FROM student_pii ORDER BY class_name ASC, student_no ASC').all();
  const studentsMap = {};
  for (const s of stuRows) {
    studentsMap[s.student_uid] = {
      student_uid: s.student_uid,
      alias_code: s.alias_code,
      student_no: s.student_no,
      real_name: s.real_name,
      class_name: s.class_name,
      grade_name: s.grade_name,
      status: s.status,
      previous_class: s.previous_class,
      guardian_contact_masked: s.guardian_contact_masked || '',
      created_at: s.created_at
    };
  }
  piiCache = { students: studentsMap };

  // 5. Exams, scores, question scores
  const examRows = db.prepare('SELECT * FROM exams ORDER BY exam_date ASC, exam_id ASC').all();
  const exams = examRows.map((e) => ({
    exam_id: e.exam_id,
    title: e.title,
    exam_date: e.exam_date,
    grade_name: e.grade_name,
    class_name: e.class_name,
    classes: safeJsonParse(e.classes_json, [e.class_name]),
    term: e.term,
    exam_type: e.exam_type,
    subjects: safeJsonParse(e.subjects_json, {}),
    include_in_trend: !!e.include_in_trend,
    include_in_term_summary: !!e.include_in_term_summary,
    allow_cross_exam_compare: !!e.allow_cross_exam_compare,
    created_by: e.created_by,
    created_at: e.created_at
  }));

  const scoreRows = db.prepare('SELECT exam_id, student_uid, subject, score, full_score, status, teacher_note FROM score_records').all();
  const scores = scoreRows.map((r) => ({
    exam_id: r.exam_id,
    student_uid: r.student_uid,
    subject: r.subject,
    score: r.score === null ? null : Number(r.score),
    full_score: Number(r.full_score),
    status: r.status,
    teacher_note: r.teacher_note || ''
  }));

  const qRows = db.prepare('SELECT exam_id, student_uid, subject, question_no, question_type, knowledge_point, score, full_score FROM question_scores').all();
  const questionScores = qRows.map((q) => ({
    exam_id: q.exam_id,
    student_uid: q.student_uid,
    subject: q.subject,
    question_no: q.question_no,
    question_type: q.question_type,
    knowledge_point: q.knowledge_point,
    score: Number(q.score),
    full_score: Number(q.full_score)
  }));

  // 6. Data versions & audit logs
  const verRows = db.prepare('SELECT version_id, label, created_by, exam_count, score_count, created_at FROM data_versions ORDER BY created_at DESC LIMIT 40').all();
  const auditRows = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 400').all();

  // 7. Domain collections
  const colRows = db.prepare('SELECT collection_name, payload_json FROM domain_collections').all();
  const cols = {};
  for (const row of colRows) {
    cols[row.collection_name] = safeJsonParse(row.payload_json, COLLECTION_DEFAULTS[row.collection_name]);
  }

  const defSettings = defaultSettings();
  const mergedSettings = {
    subjectRules: { ...defSettings.subjectRules, ...(cols.settings?.subjectRules || {}) },
    analysisRules: { ...defSettings.analysisRules, ...(cols.settings?.analysisRules || {}) },
    alertThresholds: { ...defSettings.alertThresholds, ...(cols.settings?.alertThresholds || {}) }
  };

  analyticsCache = {
    organization: {
      org_id: orgRow.org_id,
      name: orgRow.name,
      academic_year: orgRow.academic_year,
      semester: orgRow.semester,
      retention_days: orgRow.retention_days
    },
    users,
    classesRegistry,
    exams,
    scores,
    questionScores,
    alertActions: cols.alertActions || {},
    interventions: Array.isArray(cols.interventions) ? cols.interventions : [],
    stageGoals: Array.isArray(cols.stageGoals) ? cols.stageGoals : [],
    communications: Array.isArray(cols.communications) ? cols.communications : [],
    reports: Array.isArray(cols.reports) ? cols.reports : [],
    templates: Array.isArray(cols.templates) ? cols.templates : [],
    dataImports: Array.isArray(cols.dataImports) ? cols.dataImports : [],
    dataVersions: verRows,
    savedQueries: Array.isArray(cols.savedQueries) ? cols.savedQueries : [],
    schedules: Array.isArray(cols.schedules) ? cols.schedules : [],
    todos: Array.isArray(cols.todos) ? cols.todos : [],
    notifications: Array.isArray(cols.notifications) ? cols.notifications : [],
    teachingPlans: Array.isArray(cols.teachingPlans) ? cols.teachingPlans : [],
    lessonPreps: Array.isArray(cols.lessonPreps) ? cols.lessonPreps : [],
    assignments: Array.isArray(cols.assignments) ? cols.assignments : [],
    assessments: Array.isArray(cols.assessments) ? cols.assessments : [],
    resources: Array.isArray(cols.resources) ? cols.resources : [],
    attendance: Array.isArray(cols.attendance) ? cols.attendance : [],
    leaveRequests: Array.isArray(cols.leaveRequests) ? cols.leaveRequests : [],
    classActivities: Array.isArray(cols.classActivities) ? cols.classActivities : [],
    dutySchedules: Array.isArray(cols.dutySchedules) ? cols.dutySchedules : [],
    teacherCollabs: Array.isArray(cols.teacherCollabs) ? cols.teacherCollabs : [],
    studentGrowthNotes: Array.isArray(cols.studentGrowthNotes) ? cols.studentGrowthNotes : [],
    studentPracticeTopics: cols.studentPracticeTopics && typeof cols.studentPracticeTopics === 'object' ? cols.studentPracticeTopics : {},
    settings: mergedSettings,
    auditLogs: auditRows
  };
}

export function initStore() {
  initDatabase();
  loadFromSqlite();
}

export function reloadStoreFromDb() {
  loadFromSqlite();
}

export function resetMemoryCache() {
  piiCache = null;
  analyticsCache = null;
}

export function getPiiVault() {
  if (!piiCache) initStore();
  return piiCache;
}

export function getAnalyticsStore() {
  if (!analyticsCache) initStore();
  return analyticsCache;
}

export function persist() {
  if (!analyticsCache || !piiCache) return;
  const now = new Date().toISOString();

  runInTransaction((db) => {
    // 1. Organization
    const org = analyticsCache.organization || defaultOrg();
    db.prepare(`
      INSERT INTO organizations (org_id, name, academic_year, semester, retention_days, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(org_id) DO UPDATE SET
        name = excluded.name,
        academic_year = excluded.academic_year,
        semester = excluded.semester,
        retention_days = excluded.retention_days,
        updated_at = excluded.updated_at
    `).run(org.org_id || 'org_default', org.name || '未命名学校', org.academic_year || '', org.semester || '', Number(org.retention_days) || 365, now);

    // 2. Classes registry (sync registered classes + student/exam classes)
    const upsertClass = db.prepare(`
      INSERT INTO classes_registry (class_name, grade_name, homeroom_user_id, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(class_name) DO UPDATE SET
        grade_name = CASE WHEN excluded.grade_name != '' THEN excluded.grade_name ELSE classes_registry.grade_name END
    `);
    for (const c of analyticsCache.classesRegistry || []) {
      if (c.class_name) upsertClass.run(c.class_name, c.grade_name || '', c.homeroom_user_id || '', c.created_at || now);
    }

    // 3. Student PII full sync
    db.exec('DELETE FROM student_pii');
    const insStu = db.prepare(`
      INSERT INTO student_pii (student_uid, alias_code, student_no, real_name, class_name, grade_name, status, previous_class, guardian_contact_masked, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of Object.values(piiCache.students || {})) {
      insStu.run(
        s.student_uid,
        s.alias_code,
        String(s.student_no || ''),
        String(s.real_name || ''),
        String(s.class_name || ''),
        String(s.grade_name || ''),
        s.status || 'ACTIVE',
        s.previous_class || null,
        s.guardian_contact_masked || '',
        s.created_at || now
      );
      if (s.class_name) upsertClass.run(s.class_name, s.grade_name || '', '', now);
    }

    // 4. Exams, Scores, Question Scores full transactional sync
    db.exec('DELETE FROM question_scores');
    db.exec('DELETE FROM score_records');
    db.exec('DELETE FROM exams');

    const insExam = db.prepare(`
      INSERT INTO exams (exam_id, title, exam_date, grade_name, class_name, classes_json, term, exam_type, subjects_json, include_in_trend, include_in_term_summary, allow_cross_exam_compare, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const validExamIds = new Set();
    for (const ex of analyticsCache.exams || []) {
      validExamIds.add(ex.exam_id);
      const classesList = Array.isArray(ex.classes) && ex.classes.length ? ex.classes : [ex.class_name];
      insExam.run(
        ex.exam_id,
        ex.title,
        ex.exam_date,
        ex.grade_name || '',
        ex.class_name || classesList[0] || '',
        JSON.stringify(classesList),
        ex.term || '',
        ex.exam_type || '月考',
        JSON.stringify(ex.subjects || {}),
        ex.include_in_trend === false ? 0 : 1,
        ex.include_in_term_summary === false ? 0 : 1,
        ex.allow_cross_exam_compare === false ? 0 : 1,
        ex.created_by || '',
        ex.created_at || now
      );
      for (const cn of classesList) {
        if (cn) upsertClass.run(cn, ex.grade_name || '', '', now);
      }
    }

    const insScore = db.prepare(`
      INSERT OR REPLACE INTO score_records (exam_id, student_uid, subject, score, full_score, status, teacher_note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const sc of analyticsCache.scores || []) {
      if (!validExamIds.has(sc.exam_id)) continue;
      insScore.run(
        sc.exam_id,
        sc.student_uid,
        sc.subject,
        sc.status === 'PRESENT' && sc.score !== null && sc.score !== undefined ? Number(sc.score) : null,
        Number(sc.full_score) || 100,
        ['PRESENT', 'ABSENT', 'EXEMPT', 'NO_SUBMIT'].includes(sc.status) ? sc.status : 'PRESENT',
        String(sc.teacher_note || '')
      );
    }

    const insQ = db.prepare(`
      INSERT INTO question_scores (exam_id, student_uid, subject, question_no, question_type, knowledge_point, score, full_score)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const q of analyticsCache.questionScores || []) {
      if (!validExamIds.has(q.exam_id)) continue;
      insQ.run(
        q.exam_id,
        q.student_uid,
        q.subject,
        String(q.question_no || ''),
        String(q.question_type || '解答题'),
        String(q.knowledge_point || ''),
        Number(q.score) || 0,
        Number(q.full_score) || 1
      );
    }

    // 5. Domain collections
    const upsertCol = db.prepare(`
      INSERT INTO domain_collections (collection_name, payload_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(collection_name) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
    `);
    for (const key of Object.keys(COLLECTION_DEFAULTS)) {
      const val = analyticsCache[key] ?? COLLECTION_DEFAULTS[key];
      upsertCol.run(key, JSON.stringify(val), now);
    }
  });
}

export function getSubjectRule(subject, fallbackFullScore = 100) {
  const store = getAnalyticsStore();
  const r = store.settings?.subjectRules?.[subject];
  if (r) return r;
  return {
    fullScore: fallbackFullScore,
    passScore: Math.round(fallbackFullScore * 0.6),
    excellentScore: Math.round(fallbackFullScore * 0.85),
    lowScore: Math.round(fallbackFullScore * 0.45),
    weight: 1.0
  };
}

export function appendAuditLog({ user, action, resource, detail, result = 'ALLOW' }) {
  const store = getAnalyticsStore();
  const entry = {
    log_id: newId('log'),
    user_id: user?.user_id || 'system',
    user_name: user?.display_name || '系统',
    role_code: user?.role_code || 'system',
    action: String(action || 'ACTION'),
    resource: String(resource || ''),
    detail: String(detail || ''),
    result: result === 'DENY' ? 'DENY' : 'ALLOW',
    created_at: new Date().toISOString()
  };

  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO audit_logs (log_id, user_id, user_name, role_code, action, resource, detail, result, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(entry.log_id, entry.user_id, entry.user_name, entry.role_code, entry.action, entry.resource, entry.detail, entry.result, entry.created_at);
  } catch (err) {
    logger.warn('写入审计日志失败', { error: err.message });
  }

  store.auditLogs.unshift(entry);
  if (store.auditLogs.length > 400) store.auditLogs.length = 400;
  return entry;
}

export function createVersionSnapshot(label, user = null) {
  const store = getAnalyticsStore();
  const pii = getPiiVault();
  const versionId = newId('ver');
  const createdAt = new Date().toISOString();
  const snapshot = {
    pii,
    exams: store.exams,
    scores: store.scores,
    questionScores: store.questionScores,
    alertActions: store.alertActions,
    interventions: store.interventions,
    stageGoals: store.stageGoals,
    communications: store.communications
  };
  const meta = {
    version_id: versionId,
    label: String(label || '数据快照'),
    created_by: user?.display_name || '系统',
    exam_count: store.exams.length,
    score_count: store.scores.length,
    created_at: createdAt
  };

  const db = getDb();
  db.prepare(`
    INSERT INTO data_versions (version_id, label, created_by, exam_count, score_count, snapshot_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(versionId, meta.label, meta.created_by, meta.exam_count, meta.score_count, JSON.stringify(snapshot), createdAt);

  store.dataVersions.unshift(meta);
  if (store.dataVersions.length > 40) store.dataVersions.length = 40;
  return meta;
}

export function restoreVersionSnapshot(versionId, user = null) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM data_versions WHERE version_id = ?').get(versionId);
  if (!row) throw new Error('未找到对应的历史版本快照');
  const snap = safeJsonParse(row.snapshot_json, null);
  if (!snap) throw new Error('快照数据已损坏，无法恢复');

  const store = getAnalyticsStore();
  piiCache = snap.pii || { students: {} };
  store.exams = snap.exams || [];
  store.scores = snap.scores || [];
  store.questionScores = snap.questionScores || [];
  store.alertActions = snap.alertActions || {};
  store.interventions = snap.interventions || [];
  store.stageGoals = snap.stageGoals || [];
  store.communications = snap.communications || [];
  appendAuditLog({ user, action: 'VERSION_RESTORE', resource: versionId, detail: `恢复数据版本「${row.label}」` });
  persist();
  return { version_id: row.version_id, label: row.label, created_at: row.created_at };
}

export function registerClass({ className, gradeName = '', homeroomUserId = '' }) {
  const store = getAnalyticsStore();
  const name = String(className || '').trim();
  if (!name) throw new Error('请填写班级名称');
  if (!store.classesRegistry.some((c) => c.class_name === name)) {
    store.classesRegistry.push({
      class_name: name,
      grade_name: String(gradeName || '').trim(),
      homeroom_user_id: String(homeroomUserId || '').trim(),
      created_at: new Date().toISOString()
    });
    persist();
  }
  return store.classesRegistry.find((c) => c.class_name === name);
}

export function upsertStudentPii({ realName, studentNo, className, gradeName = '' }) {
  const vault = getPiiVault();
  const cleanName = String(realName || '').trim();
  const cleanNo = String(studentNo || '').trim();
  const cleanClass = String(className || '').trim();
  if (!cleanName) throw new Error('学生姓名不能为空');
  if (!cleanClass) throw new Error('学生所在班级不能为空');

  const all = Object.values(vault.students);
  let matched = null;
  if (cleanNo) matched = all.find((s) => s.student_no === cleanNo);
  if (!matched) matched = all.find((s) => s.real_name === cleanName && s.class_name === cleanClass);

  if (matched) {
    let transferred = false;
    if (cleanClass && matched.class_name !== cleanClass) {
      matched.previous_class = matched.class_name;
      matched.class_name = cleanClass;
      matched.status = 'TRANSFERRED';
      transferred = true;
    }
    if (cleanName) matched.real_name = cleanName;
    if (gradeName) matched.grade_name = gradeName;
    return { record: matched, created: false, transferred };
  }

  // Generate unique uid and alias_code cleanly
  const existingAliases = new Set(all.map((s) => s.alias_code));
  let seq = all.length + 1;
  while (existingAliases.has(`学生_${String(seq).padStart(3, '0')}`)) seq++;
  const uid = newId('st');
  const alias = `学生_${String(seq).padStart(3, '0')}`;
  const rec = {
    student_uid: uid,
    alias_code: alias,
    student_no: cleanNo || `S${Date.now().toString().slice(-6)}${String(seq).padStart(2, '0')}`,
    real_name: cleanName,
    class_name: cleanClass,
    grade_name: gradeName || '',
    status: 'ACTIVE',
    previous_class: null,
    guardian_contact_masked: '',
    created_at: new Date().toISOString()
  };
  vault.students[uid] = rec;
  return { record: rec, created: true, transferred: false };
}

export function deleteStudentPii(studentUid, user = null) {
  const vault = getPiiVault();
  const store = getAnalyticsStore();
  const stu = vault.students[studentUid];
  if (!stu) throw new Error('未找到该学生档案');
  delete vault.students[studentUid];
  store.scores = store.scores.filter((s) => s.student_uid !== studentUid);
  store.questionScores = store.questionScores.filter((q) => q.student_uid !== studentUid);
  store.stageGoals = store.stageGoals.filter((g) => g.student_uid !== studentUid);
  store.studentGrowthNotes = (store.studentGrowthNotes || []).filter((n) => n.student_uid !== studentUid);
  if (store.studentPracticeTopics) delete store.studentPracticeTopics[studentUid];
  appendAuditLog({ user, action: 'STUDENT_DELETE', resource: studentUid, detail: `删除学生档案「${stu.real_name}」` });
  persist();
  return { ok: true };
}

export function getStudentPii(studentUid) {
  return getPiiVault().students[studentUid] || null;
}

export function listAllStudentsPii() {
  return Object.values(getPiiVault().students);
}

export function clearAllData(user = null) {
  const store = getAnalyticsStore();
  piiCache = { students: {} };
  store.classesRegistry = [];
  store.exams = [];
  store.scores = [];
  store.questionScores = [];
  store.alertActions = {};
  store.interventions = [];
  store.stageGoals = [];
  store.communications = [];
  store.reports = [];
  store.dataImports = [];
  store.savedQueries = [];
  store.schedules = [];
  store.todos = [];
  store.notifications = [];
  store.teachingPlans = [];
  store.lessonPreps = [];
  store.assignments = [];
  store.assessments = [];
  store.resources = [];
  store.attendance = [];
  store.leaveRequests = [];
  store.classActivities = [];
  store.dutySchedules = [];
  store.teacherCollabs = [];
  store.studentGrowthNotes = [];
  store.studentPracticeTopics = {};
  appendAuditLog({ user, action: 'DATA_CLEAR', resource: 'all', detail: '清空全部业务数据（保留账号与模型配置）' });
  persist();
}

export function exportFullBackup() {
  const store = getAnalyticsStore();
  const { users: _omitUsers, auditLogs: _omitAudit, ...safeAnalytics } = store;
  return {
    format: 'classlens-backup-v5',
    exportedAt: new Date().toISOString(),
    pii: getPiiVault(),
    analytics: safeAnalytics
  };
}

export function restoreFromBackupPayload(backup, user = null) {
  if (!backup?.pii?.students || !backup?.analytics?.exams) {
    throw new Error('备份文件格式不正确，请上传班镜导出的标准 JSON 备份文件');
  }
  const store = getAnalyticsStore();
  piiCache = backup.pii;
  const src = backup.analytics;
  if (src.organization) store.organization = { ...store.organization, ...src.organization };
  store.classesRegistry = Array.isArray(src.classesRegistry) ? src.classesRegistry : [];
  store.exams = Array.isArray(src.exams) ? src.exams : [];
  store.scores = Array.isArray(src.scores) ? src.scores : [];
  store.questionScores = Array.isArray(src.questionScores) ? src.questionScores : [];
  for (const key of Object.keys(COLLECTION_DEFAULTS)) {
    if (key === 'settings') {
      if (src.settings) {
        const def = defaultSettings();
        store.settings = {
          subjectRules: { ...def.subjectRules, ...(src.settings.subjectRules || {}) },
          analysisRules: { ...def.analysisRules, ...(src.settings.analysisRules || {}) },
          alertThresholds: { ...def.alertThresholds, ...(src.settings.alertThresholds || {}) }
        };
      }
    } else if (src[key] !== undefined) {
      store[key] = src[key];
    }
  }
  appendAuditLog({ user, action: 'DATA_RESTORE', resource: 'backup.json', detail: `从备份恢复 ${store.exams.length} 场考试与 ${Object.keys(piiCache.students).length} 名学生` });
  persist();
}
