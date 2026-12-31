import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/database.js';
import { appendAuditLog, getAnalyticsStore, getPiiVault, listAllStudentsPii, persist, upsertStudentPii } from '../db/store.js';
import { newId } from '../utils/crypto.js';
import { getUploadsDir } from '../utils/logger.js';
import { getClassAnalysis, listAllClasses } from './analyticsEngine.js';
import { assertClassAccess, assertStudentAccess, assertSubjectAccess, canAccessClass, canAccessSubject } from './rbac.js';

function sanitizeFilename(name) {
  return String(name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || 'file';
}

export function getIntakeContext(user, examId = '') {
  const store = getAnalyticsStore();
  const exam = examId ? store.exams.find((e) => e.exam_id === examId) : null;
  if (examId && !exam) throw new Error('该考试不存在或已删除');

  const allowedClasses = listAllClasses(user);
  const classes = exam
    ? allowedClasses.filter((c) => (exam.classes?.length ? exam.classes : [exam.class_name]).includes(c))
    : allowedClasses;
  if (exam && !classes.length) throw new Error('当前账号无权查看该考试');

  const subjects = exam
    ? Object.entries(exam.subjects || {}).filter(([s]) => canAccessSubject(user, s)).map(([name, full]) => ({ name, full }))
    : Object.entries(store.settings.subjectRules || {}).filter(([s]) => canAccessSubject(user, s)).map(([name, r]) => ({ name, full: r.fullScore }));

  const roster = listAllStudentsPii()
    .filter((s) => classes.includes(s.class_name))
    .map((s) => ({ uid: s.student_uid, no: s.student_no, name: s.real_name, className: s.class_name }));

  const uidSet = new Set(roster.map((r) => r.uid));
  const subSet = new Set(subjects.map((s) => s.name));
  const scores = exam
    ? store.scores
        .filter((r) => r.exam_id === examId && uidSet.has(r.student_uid) && subSet.has(r.subject))
        .map((r) => ({ uid: r.student_uid, subject: r.subject, score: r.score, status: r.status }))
    : [];

  return { exam, classes, subjects, roster, scores, canWrite: !!user?.perms?.canImport };
}

export function saveExamIntake(body, user) {
  if (!user?.perms?.canImport) {
    const err = new Error('当前账号没有成绩录入权限');
    err.statusCode = 403;
    throw err;
  }

  const store = getAnalyticsStore();
  const existing = body.examId ? store.exams.find((e) => e.exam_id === body.examId) : null;
  if (body.examId && !existing) throw new Error('所选考试已删除');

  const allowed = listAllClasses(user);
  const classes = [...new Set(Array.isArray(body.classes) ? body.classes.map((c) => String(c || '').trim()).filter(Boolean) : [])];
  if (!classes.length) throw new Error('请至少选择一个班级');
  if (classes.some((c) => !canAccessClass(user, c))) {
    const err = new Error('包含超出当前账号授权范围的班级');
    err.statusCode = 403;
    throw err;
  }
  // Allow school_admin to introduce a new class directly in intake if needed
  if (classes.some((c) => !allowed.includes(c) && user.role_code !== 'school_admin')) {
    throw new Error('请选择当前授权班级');
  }

  const selected = Array.isArray(body.subjects) ? body.subjects : [];
  if (!selected.length || selected.length > 32) throw new Error('请至少选择一门学科');

  const subjectMap = {};
  const subjectSet = new Set();
  for (const x of selected) {
    const name = String(x.name || '').trim();
    const full = Number(x.full);
    if (!name || subjectSet.has(name) || !canAccessSubject(user, name) || !Number.isFinite(full) || full <= 0 || full > 1000) {
      throw new Error('学科名称或满分设置不正确');
    }
    if (!existing && !Object.hasOwn(store.settings.subjectRules || {}, name)) {
      throw new Error(`请先在系统设置中添加学科「${name}」`);
    }
    subjectSet.add(name);
    subjectMap[name] = full;
  }

  let exam = existing;
  const title = String(body.title || '').trim().slice(0, 100);
  const date = String(body.date || '');
  const type = String(body.type || '月考').trim().slice(0, 20);

  if (existing) {
    const examClasses = existing.classes?.length ? existing.classes : [existing.class_name];
    if (classes.some((c) => !examClasses.includes(c))) throw new Error('补录班级必须属于原考试');
    for (const name of subjectSet) {
      if (Number(existing.subjects?.[name]) !== subjectMap[name]) {
        throw new Error('补录不能修改原考试的学科满分');
      }
    }
  } else {
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
      throw new Error('请填写考试名称和有效考试日期');
    }
    if (
      store.exams.some(
        (e) =>
          e.title === title &&
          e.exam_date === date &&
          (e.classes?.length ? e.classes : [e.class_name]).some((c) => classes.includes(c)) &&
          Object.keys(e.subjects || {}).some((k) => subjectSet.has(k))
      )
    ) {
      throw new Error('已有同名、同日期、同班级的考试记录，请使用补录功能');
    }
    exam = {
      exam_id: newId('ex'),
      title,
      exam_date: date,
      exam_type: type || '月考',
      grade_name: String(body.gradeName || '').trim(),
      class_name: classes[0],
      classes,
      term: store.organization?.semester || '',
      subjects: subjectMap,
      include_in_trend: true,
      include_in_term_summary: true,
      allow_cross_exam_compare: true,
      created_by: user.user_id,
      created_at: new Date().toISOString()
    };
  }

  const roster = listAllStudentsPii();
  const byUid = new Map(roster.map((s) => [s.student_uid, s]));
  const noSet = new Set(roster.map((s) => String(s.student_no)));
  const fresh = new Map();

  for (const st of Array.isArray(body.newStudents) ? body.newStudents : []) {
    const id = String(st.uid || '');
    const no = String(st.no || '').trim();
    const name = String(st.name || '').trim();
    const cl = String(st.className || '').trim();
    if (!id.startsWith('new:') || fresh.has(id) || !no || no.length > 40 || !name || name.length > 60 || !classes.includes(cl) || noSet.has(no)) {
      throw new Error('新增学生的学号、姓名或班级存在冲突，请核对后提交');
    }
    noSet.add(no);
    fresh.set(id, { student_no: no, real_name: name, class_name: cl, student_uid: id });
  }

  const existingKeys = new Set(store.scores.filter((r) => r.exam_id === exam.exam_id).map((r) => `${r.student_uid}\u0000${r.subject}`));
  const keys = new Set();
  const records = [];

  for (const cell of Array.isArray(body.scores) ? body.scores : []) {
    const uid = String(cell.uid || '');
    const st = byUid.get(uid) || fresh.get(uid);
    const subject = String(cell.subject || '');
    const status = String(cell.status || '');
    const key = `${uid}\u0000${subject}`;
    if (!st || !classes.includes(st.class_name) || !subjectSet.has(subject) || keys.has(key) || existingKeys.has(key)) {
      throw new Error('存在重复、越权或已录入的成绩；修改已有成绩须通过成绩修正审核');
    }
    if (!['PRESENT', 'ABSENT', 'EXEMPT', 'NO_SUBMIT'].includes(status)) throw new Error('无效成绩状态');
    const score = status === 'PRESENT' ? Number(cell.score) : null;
    if (status === 'PRESENT' && (cell.score == null || cell.score === '' || !Number.isFinite(score) || score < 0 || score > subjectMap[subject])) {
      throw new Error('成绩超出该科满分范围，请核对');
    }
    keys.add(key);
    records.push({
      exam_id: exam.exam_id,
      student_uid: uid,
      subject,
      score,
      full_score: subjectMap[subject],
      status,
      teacher_note: ''
    });
  }

  if (existing && !records.length && !fresh.size) {
    throw new Error('没有新增成绩或学生需要保存');
  }

  const vault = getPiiVault();
  const beforeStudents = { ...vault.students };
  const beforeExams = [...store.exams];
  const beforeScores = [...store.scores];

  try {
    const aliases = new Map();
    for (const [temp, st] of fresh) {
      const created = upsertStudentPii({
        realName: st.real_name,
        studentNo: st.student_no,
        className: st.class_name,
        gradeName: exam.grade_name || ''
      });
      aliases.set(temp, created.record.student_uid);
    }
    if (!existing) store.exams.push(exam);
    store.scores.push(...records.map((r) => ({ ...r, student_uid: aliases.get(r.student_uid) || r.student_uid })));
    store.exams.sort((a, b) => String(a.exam_date).localeCompare(String(b.exam_date)));
    appendAuditLog({
      user,
      action: existing ? 'EXAM_SUPPLEMENT' : 'EXAM_CREATE',
      resource: exam.exam_id,
      detail: `保存「${exam.title}」：${records.length} 条成绩，${fresh.size} 名新增学生`
    });
    persist();
  } catch (err) {
    vault.students = beforeStudents;
    store.exams = beforeExams;
    store.scores = beforeScores;
    throw new Error(`保存失败：${err.message}`);
  }

  return { exam, scoreCount: records.length, paperCount: 0, newStudentCount: fresh.size };
}

/* ==================== 服务端试卷附件存储 ==================== */
function canAccessPaper(user, row) {
  const classes = JSON.parse(row.classes_json || '[]');
  const classOk = !classes.length || classes.some((c) => canAccessClass(user, c));
  const subOk = !row.subject || row.subject === 'ALL' || canAccessSubject(user, row.subject);
  return classOk && subOk;
}

export function uploadExamPaper({ file, examId, studentUid = null, subject = 'ALL', classes = [] }, user) {
  if (!file?.buffer) throw new Error('请选择要上传的试卷文件');
  const store = getAnalyticsStore();
  const exam = store.exams.find((e) => e.exam_id === examId);
  if (!exam) throw new Error('未找到对应的考试记录');

  const safeClasses = Array.isArray(classes) && classes.length
    ? classes
    : (exam.classes?.length ? exam.classes : [exam.class_name]);
  safeClasses.forEach((c) => assertClassAccess(user, c, 'UPLOAD_EXAM_PAPER'));
  if (subject && subject !== 'ALL') assertSubjectAccess(user, subject, 'UPLOAD_EXAM_PAPER');
  if (studentUid) assertStudentAccess(user, studentUid, 'UPLOAD_STUDENT_PAPER');

  const paperId = newId('pap');
  const origName = sanitizeFilename(file.originalname || 'paper');
  const ext = path.extname(origName).toLowerCase().slice(0, 12);
  const storedFileName = `${paperId}${ext}`;
  const papersDir = getUploadsDir('papers');
  const fullPath = path.join(papersDir, storedFileName);
  fs.writeFileSync(fullPath, file.buffer);

  const now = new Date().toISOString();
  const db = getDb();
  db.prepare(`
    INSERT INTO exam_papers (paper_id, exam_id, student_uid, file_name, stored_path, mime_type, file_size, subject, classes_json, owner_user_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    paperId,
    examId,
    studentUid || null,
    origName,
    storedFileName,
    file.mimetype || 'application/octet-stream',
    file.size || file.buffer.length,
    subject || 'ALL',
    JSON.stringify(safeClasses),
    user.user_id,
    now
  );

  appendAuditLog({ user, action: 'PAPER_UPLOAD', resource: paperId, detail: `上传试卷附件「${origName}」` });
  return {
    id: paperId,
    examId,
    studentUid: studentUid || null,
    name: origName,
    size: file.size || file.buffer.length,
    type: file.mimetype || 'application/octet-stream',
    subject: subject || 'ALL',
    classes: safeClasses,
    createdAt: now,
    canRemove: true
  };
}

export function listExamPapers({ examId, className = 'ALL', studentUid = null }, user) {
  if (!examId) return [];
  if (className !== 'ALL') assertClassAccess(user, className, 'READ_EXAM_PAPERS');
  if (studentUid) assertStudentAccess(user, studentUid, 'READ_STUDENT_PAPERS');

  const db = getDb();
  const rows = studentUid
    ? db.prepare('SELECT * FROM exam_papers WHERE exam_id = ? AND student_uid = ? ORDER BY created_at DESC').all(examId, studentUid)
    : db.prepare('SELECT * FROM exam_papers WHERE exam_id = ? AND student_uid IS NULL ORDER BY created_at DESC').all(examId);

  return rows
    .filter((r) => {
      if (!canAccessPaper(user, r)) return false;
      if (className === 'ALL') return true;
      const classes = JSON.parse(r.classes_json || '[]');
      return classes.includes(className);
    })
    .map((r) => {
      const classes = JSON.parse(r.classes_json || '[]');
      return {
        id: r.paper_id,
        examId: r.exam_id,
        studentUid: r.student_uid,
        name: r.file_name,
        size: r.file_size,
        type: r.mime_type,
        subject: r.subject,
        classes,
        createdAt: r.created_at,
        canRemove: user.role_code === 'school_admin' || (r.owner_user_id === user.user_id && classes.every((c) => canAccessClass(user, c)))
      };
    });
}

export function getExamPaperFile(paperId, user) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM exam_papers WHERE paper_id = ?').get(paperId);
  if (!row) {
    const err = new Error('试卷附件不存在');
    err.statusCode = 404;
    throw err;
  }
  if (!canAccessPaper(user, row)) {
    const err = new Error('当前账号无权下载该试卷附件');
    err.statusCode = 403;
    throw err;
  }
  const fullPath = path.join(getUploadsDir('papers'), path.basename(row.stored_path));
  if (!fs.existsSync(fullPath)) {
    const err = new Error('试卷文件已缺失，请重新上传');
    err.statusCode = 404;
    throw err;
  }
  return { fileName: row.file_name, mimeType: row.mime_type, fullPath };
}

export function deleteExamPaper(paperId, user) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM exam_papers WHERE paper_id = ?').get(paperId);
  if (!row) {
    const err = new Error('试卷附件不存在');
    err.statusCode = 404;
    throw err;
  }
  const classes = JSON.parse(row.classes_json || '[]');
  const canDelete = user.role_code === 'school_admin' || (row.owner_user_id === user.user_id && classes.every((c) => canAccessClass(user, c)));
  if (!canAccessPaper(user, row) || !canDelete) {
    const err = new Error('当前账号无权移除该试卷附件');
    err.statusCode = 403;
    throw err;
  }
  db.prepare('DELETE FROM exam_papers WHERE paper_id = ?').run(paperId);
  const fullPath = path.join(getUploadsDir('papers'), path.basename(row.stored_path));
  if (fs.existsSync(fullPath)) {
    try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
  }
  appendAuditLog({ user, action: 'PAPER_DELETE', resource: paperId, detail: `移除试卷附件「${row.file_name}」` });
  return { ok: true };
}

/* ==================== 成绩修正审核（含服务端证明文件存储） ==================== */
export function listScoreCorrections(user) {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM score_corrections ORDER BY created_at DESC LIMIT 200').all();
  const students = new Map(listAllStudentsPii().map((s) => [s.student_uid, s]));

  return rows
    .filter((r) => user.role_code === 'school_admin' || r.requester_user_id === user.user_id)
    .map((r) => {
      const stu = students.get(r.student_uid);
      return {
        id: r.correction_id,
        examId: r.exam_id,
        studentUid: r.student_uid,
        studentName: stu?.real_name || r.student_uid,
        className: stu?.class_name || '',
        subject: r.subject,
        oldScore: r.old_score,
        oldStatus: r.old_status,
        score: r.new_score,
        status: r.new_status,
        reason: r.reason,
        proof: r.proof_file_name ? { name: r.proof_file_name, size: r.proof_size, type: r.proof_mime } : null,
        requester: r.requester_user_id,
        decision: r.decision,
        reviewer: r.reviewer_user_id,
        reviewedAt: r.reviewed_at,
        createdAt: r.created_at
      };
    })
    .filter((x) => user.role_code === 'school_admin' || (canAccessClass(user, x.className) && canAccessSubject(user, x.subject)));
}

export function createScoreCorrection(body, user) {
  const { examId, studentUid, subject, score, status, reason, proof } = body || {};
  assertStudentAccess(user, studentUid, 'REQUEST_SCORE_CORRECTION');
  assertSubjectAccess(user, subject, 'REQUEST_SCORE_CORRECTION');

  const store = getAnalyticsStore();
  const rec = store.scores.find((s) => s.exam_id === examId && s.student_uid === studentUid && s.subject === subject);
  if (!rec) throw new Error('未找到对应的原始成绩记录');
  if (!String(reason || '').trim()) throw new Error('请填写成绩修正原因');
  if (!['PRESENT', 'ABSENT', 'EXEMPT', 'NO_SUBMIT'].includes(status)) throw new Error('无效成绩状态');
  if (status === 'PRESENT' && (!Number.isFinite(Number(score)) || Number(score) < 0 || Number(score) > rec.full_score)) {
    throw new Error(`成绩需在 0 至 ${rec.full_score} 分之间`);
  }
  if (!proof?.data || !proof?.name) throw new Error('请上传证明材料');

  const match = String(proof.data).match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('证明文件编码格式无效');
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 5 * 1024 * 1024) throw new Error('证明文件不能超过 5 MB');

  const correctionId = newId('fix');
  const cleanName = sanitizeFilename(proof.name);
  const ext = path.extname(cleanName).toLowerCase().slice(0, 12);
  const storedName = `${correctionId}${ext}`;
  fs.writeFileSync(path.join(getUploadsDir('proofs'), storedName), buf);

  const now = new Date().toISOString();
  const db = getDb();
  db.prepare(`
    INSERT INTO score_corrections (
      correction_id, exam_id, student_uid, subject, old_score, old_status,
      new_score, new_status, reason, proof_file_name, proof_stored_path, proof_mime, proof_size,
      requester_user_id, decision, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
  `).run(
    correctionId,
    examId,
    studentUid,
    subject,
    rec.score,
    rec.status,
    status === 'PRESENT' ? Number(score) : null,
    status,
    String(reason).trim().slice(0, 1000),
    cleanName,
    storedName,
    match[1],
    buf.length,
    user.user_id,
    now
  );

  appendAuditLog({ user, action: 'SCORE_CORRECTION_REQUEST', resource: correctionId, detail: `提交 ${subject} 成绩修正申请（待审核）` });
  return { ok: true, id: correctionId };
}

export function reviewScoreCorrection(correctionId, decision, user) {
  if (user.role_code !== 'school_admin') {
    const err = new Error('仅学校管理员有权审核成绩修正申请');
    err.statusCode = 403;
    throw err;
  }
  if (!['APPROVED', 'REJECTED'].includes(decision)) throw new Error('审核结果无效');

  const db = getDb();
  const item = db.prepare('SELECT * FROM score_corrections WHERE correction_id = ?').get(correctionId);
  if (!item || item.decision !== 'PENDING') throw new Error('修正申请不存在或已完成处理');

  const store = getAnalyticsStore();
  if (decision === 'APPROVED') {
    const rec = store.scores.find((s) => s.exam_id === item.exam_id && s.student_uid === item.student_uid && s.subject === item.subject);
    if (!rec || rec.score !== item.old_score || rec.status !== item.old_status) {
      const err = new Error('原成绩记录已发生变化，请重新提交修正申请');
      err.statusCode = 409;
      throw err;
    }
    rec.score = item.new_status === 'PRESENT' ? item.new_score : null;
    rec.status = item.new_status;
    persist();
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE score_corrections SET decision = ?, reviewer_user_id = ?, reviewed_at = ? WHERE correction_id = ?')
    .run(decision, user.user_id, now, correctionId);

  appendAuditLog({ user, action: `SCORE_CORRECTION_${decision}`, resource: correctionId, detail: `审核成绩修正申请：${decision === 'APPROVED' ? '已批准并生效' : '已驳回'}` });
  return { ok: true, decision };
}

export function getCorrectionProofFile(correctionId, user) {
  const db = getDb();
  const item = db.prepare('SELECT * FROM score_corrections WHERE correction_id = ?').get(correctionId);
  if (!item || !item.proof_stored_path) {
    const err = new Error('未找到对应的证明文件');
    err.statusCode = 404;
    throw err;
  }
  if (user.role_code !== 'school_admin' && item.requester_user_id !== user.user_id) {
    const err = new Error('无权查看该证明文件');
    err.statusCode = 403;
    throw err;
  }
  const fullPath = path.join(getUploadsDir('proofs'), path.basename(item.proof_stored_path));
  if (!fs.existsSync(fullPath)) {
    const err = new Error('证明文件已缺失');
    err.statusCode = 404;
    throw err;
  }
  return { fileName: item.proof_file_name, mimeType: item.proof_mime || 'application/octet-stream', fullPath };
}

export function buildDeterministicTeachingPlan(examId, { user, className = 'ALL' } = {}) {
  const analysis = getClassAnalysis(examId, 'ALL', { user, className });
  if (!analysis || analysis.empty) {
    return { summary: '暂无考试数据，请先录入成绩后生成教学改进计划。', weeks: [] };
  }
  const weakSubs = analysis.weakestSubjects.map((s) => `${s.subject}（得分率 ${s.avgRate}%）`).join('、') || '核心基础学科';
  const topKp = analysis.knowledgePoints[0];
  return {
    summary: `围绕「${analysis.exam.title}」的学情诊断，重点补强 ${weakSubs}${topKp ? `，优先突破「${topKp.subject}·${topKp.knowledgePoint}」（失分率 ${topKp.lossRate}%）` : ''}。`,
    weeks: [
      { week: '第 1 周', focus: '共性错题归因与基础巩固', actions: `针对 ${weakSubs} 开展 15 分钟微专题讲评，整理高频错题清单一并落实课堂复练。` },
      { week: '第 2 周', focus: '分层任务与小组面批', actions: '按当前阶段临时学习小组布置差异化任务，教师重点面批基础巩固组核心题型。' },
      { week: '第 3 周', focus: '同类变式训练与随堂微测', actions: '使用同题型变式卷开展 15 分钟随堂检测，检验薄弱环节掌握情况。' },
      { week: '第 4 周', focus: '阶段复盘与动态调整', actions: '结合最新检测成绩复核临时分组达标情况，及时调整下一阶段教学重点与家校沟通节奏。' }
    ]
  };
}
