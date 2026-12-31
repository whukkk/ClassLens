import * as XLSX from 'xlsx';
import {
  appendAuditLog,
  createVersionSnapshot,
  getAnalyticsStore,
  getPiiVault,
  getSubjectRule,
  persist,
  upsertStudentPii
} from '../db/store.js';
import { assertClassAccess, assertSubjectAccess } from './rbac.js';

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
  'no_submit': 'NO_SUBMIT',
  '-': 'ABSENT',
  '/': 'ABSENT',
  '—': 'ABSENT',
  '': 'ABSENT'
};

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

export function sanitizeCellText(raw) {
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

export function validateUploadFile(originalName, sizeBytes) {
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
  const qMatch = h.match(/^([\u4e00-\u9fa5]+)[_\-](第?[\d\-]+题?)[_\-]([^()（）]+)[(（](\d+(?:\.\d+)?)[)）]$/);
  if (qMatch) {
    return { kind: 'question', subject: qMatch[1], questionNo: qMatch[2], knowledgePoint: qMatch[3].trim(), fullScore: Number(qMatch[4]) };
  }
  const sMatch = h.match(/^([\u4e00-\u9fa5A-Za-z]+)\s*[(（]\s*(\d+(?:\.\d+)?)\s*分?\s*[)）]$/);
  if (sMatch && KNOWN_SUBJECTS.some((s) => sMatch[1].includes(s))) {
    const base = KNOWN_SUBJECTS.find((s) => sMatch[1].includes(s)) || sMatch[1];
    return { kind: 'subject', subject: base === '道德与法治' ? '道法' : base, fullScore: Number(sMatch[2]) };
  }
  const found = KNOWN_SUBJECTS.find((s) => h === s || h === `${s}成绩` || h === `${s}分数`);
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

export function parseScoreFilePreview(buffer, originalName = 'scores.xlsx', requestedSheet = null, customMapping = null) {
  validateUploadFile(originalName, buffer.length);

  const workbook = XLSX.read(buffer, { type: 'buffer', codepage: 65001, bookVBA: false });
  const sheetNames = workbook.SheetNames || [];
  if (!sheetNames.length) throw new Error('文件中未检测到有效工作表');

  const sheetName = requestedSheet && sheetNames.includes(requestedSheet) ? requestedSheet : sheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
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
      const full = mapping.fullScoreCol ? Number(r[mapping.fullScoreCol]) || getSubjectRule(sub).fullScore : getSubjectRule(sub).fullScore;
      if (sub && !subSet.has(sub)) subSet.set(sub, full);
    });
    subSet.forEach((fullScore, subject) => mapping.subjects.push({ header: mapping.scoreCol, subject, fullScore }));
  }

  if (!mapping.nameCol) throw new Error('未能识别「姓名」列，请检查表头或在映射中选择姓名列');
  if (!mapping.subjects.length) throw new Error('未能识别任何学科成绩列（支持横表多科列或纵表「科目+成绩」列）');

  const vaultStudents = Object.values(getPiiVault().students);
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
          const key = `${exT}::${sno || rn}`;
          if (!folded.has(key)) {
            folded.set(key, { ...r, __rowNo: headerRowIdx + 2 + idx, __tallScores: {} });
          }
          const sub = String(r[mapping.subjectCol] || '').trim();
          const stTxt = mapping.absentStatusCol ? String(r[mapping.absentStatusCol] || '').trim() : '';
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
    const className = mapping.classCol ? sanitizeCellText(raw[mapping.classCol]).text || '初二(3)班' : '初二(3)班';
    const gradeName = mapping.gradeCol ? sanitizeCellText(raw[mapping.gradeCol]).text || '初二' : '初二';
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
      const exact = vaultStudents.find((s) => (studentNo && s.student_no === studentNo) || (s.real_name === realName && s.class_name === className));
      if (!exact) {
        const cross = vaultStudents.find((s) => s.real_name === realName);
        if (cross) {
          matchStatus = 'TRANSFERRED';
          transferredCount++;
          rowIssues.push({ type: 'transfer', message: `识别为转班学生（原 ${cross.class_name} → ${className}）` });
        } else {
          matchStatus = 'NEW';
          newStudentsCount++;
        }
      }
    }

    const dupKey = `${examTitle || 'default'}::${className}::${studentNo || realName}`;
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
      const statusColVal = mapping.absentStatusCol ? String(raw[mapping.absentStatusCol] ?? '').trim().toLowerCase() : '';
      const lower = rawVal.toLowerCase();

      if (ABSENT_MAP[lower] || (statusColVal && ABSENT_MAP[statusColVal])) {
        const stCode = ABSENT_MAP[lower] || ABSENT_MAP[statusColVal] || 'ABSENT';
        const stLabel = stCode === 'EXEMPT' ? '免考' : stCode === 'NO_SUBMIT' ? '未交卷' : '缺考';
        subjectCells[sub.subject] = { status: stCode, score: null, fullScore: sub.fullScore, raw: rawVal || stLabel };
        rowIssues.push({ type: 'absent', subject: sub.subject, message: `${sub.subject}标记为「${stLabel}」（不按0分处理）` });
      } else {
        const num = Number(rawVal);
        if (Number.isNaN(num)) {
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
      return { subject: q.subject, questionNo: q.questionNo, knowledgePoint: q.knowledgePoint, fullScore: q.fullScore, score: !rawVal || Number.isNaN(num) ? null : num };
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
      include: !isDuplicate && !!realName,
      subjectCells,
      questionCells,
      issues: rowIssues
    };
  });

  const defaultExamTitle = rows.find((r) => r.examTitle)?.examTitle || originalName.replace(/\.(xlsx|xls|csv)$/i, '') || `导入考试_${new Date().toISOString().slice(0, 10)}`;
  const qualityReport = {
    totalRows: rows.length,
    readyToImport: rows.filter((r) => r.include).length,
    needsFixCount: issues.filter((i) => ['anomaly', 'invalid', 'empty_name'].includes(i.type)).length,
    missingFields: [
      !mapping.studentNoCol ? '学号（将自动生成）' : null,
      !mapping.classCol ? '班级（默认初二(3)班）' : null
    ].filter(Boolean),
    duplicateRows: issues.filter((i) => i.type === 'duplicate').length,
    anomalyCells: issues.filter((i) => i.type === 'anomaly' || i.type === 'invalid').length,
    absentCells: issues.filter((i) => i.type === 'absent').length,
    unmatchedOrNewStudents: newStudentsCount,
    transferredStudents: transferredCount,
    injectionWarnings,
    confirmItems: [
      issues.some((i) => i.type === 'absent') ? '请确认缺考/免考/未交卷状态准确（均不会计为0分）' : null,
      issues.some((i) => i.type === 'duplicate') ? '已默认取消勾选重复行，请核对' : null,
      issues.some((i) => i.type === 'anomaly' || i.type === 'invalid') ? '存在越界或非法成绩单元格，请修正后再点击确认入库' : null,
      newStudentsCount > 0 ? `包含 ${newStudentsCount} 名新学生，入库后将自动建立档案` : null,
      transferredCount > 0 ? `检测到 ${transferredCount} 名转班学生，入库后将更新其现班级并保留历史轨迹` : null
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
    defaultExamDate: rows.find((r) => r.examDate)?.examDate || new Date().toISOString().slice(0, 10),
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

export function commitImportedRows({ fileName = '手工导入', sheetName = 'Sheet1', examTitle, examDate, examType = '月考', className, subjectsMeta, rows }, user = null) {
  const store = getAnalyticsStore();
  const included = (rows || []).filter((r) => r.include !== false && String(r.realName || '').trim());
  if (!included.length) throw new Error('没有可导入的有效学生记录');

  // RBAC check on classes & subjects before writing
  if (user) {
    const targetClasses = [...new Set(included.map((r) => r.className || className || '初二(3)班'))];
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

  // Create pre-import version snapshot so teacher can undo at any time!
  const preVersion = createVersionSnapshot(`导入「${examTitle || fileName}」前自动快照`, user);

  const groups = new Map();
  included.forEach((r) => {
    const title = sanitizeCellText(r.examTitle || examTitle || '新导入考试').text;
    const date = sanitizeCellText(r.examDate || examDate || new Date().toISOString().slice(0, 10)).text;
    const key = `${title}@@${date}`;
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
    const examId = `ex_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const subjectsObj = {};
    (subjectsMeta || []).forEach((s) => {
      subjectsObj[s.subject] = Number(s.fullScore) || getSubjectRule(s.subject).fullScore;
    });
    if (!Object.keys(subjectsObj).length && grp.rows[0]?.subjectCells) {
      Object.entries(grp.rows[0].subjectCells).forEach(([sub, c]) => {
        subjectsObj[sub] = Number(c.fullScore) || getSubjectRule(sub).fullScore;
      });
    }

    const classesInExam = [...new Set(grp.rows.map((r) => r.className || className || '初二(3)班'))];
    const examObj = {
      exam_id: examId,
      title: grp.title,
      exam_date: grp.date,
      grade_name: grp.rows[0]?.gradeName || '初二',
      class_name: classesInExam[0],
      classes: classesInExam,
      term: '2026秋',
      exam_type: examType,
      subjects: subjectsObj,
      include_in_trend: true,
      include_in_term_summary: true,
      allow_cross_exam_compare: true,
      created_by: user?.user_id || 'u_admin',
      created_at: new Date().toISOString()
    };
    store.exams.push(examObj);

    grp.rows.forEach((r) => {
      const { record: student, changeType } = upsertStudentPii({
        realName: sanitizeCellText(r.realName).text,
        studentNo: sanitizeCellText(r.studentNo).text,
        className: sanitizeCellText(r.className || classesInExam[0]).text,
        gradeName: sanitizeCellText(r.gradeName || '初二').text
      });
      if (changeType === 'CREATED') newStudents++;
      if (changeType === 'TRANSFERRED') transferredStudents++;

      Object.entries(r.subjectCells || {}).forEach(([sub, cell]) => {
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
            question_type: '解答题',
            knowledge_point: sanitizeCellText(q.knowledgePoint).text,
            score: Number(q.score),
            full_score: Number(q.fullScore)
          });
          totalQuestionRecords++;
        }
      });
    });

    importedExams.push(examObj);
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
    imported_by: user?.display_name || '教师',
    created_at: new Date().toISOString()
  });

  appendAuditLog({
    user,
    action: 'IMPORT_COMMIT',
    resource: importedExams.map((e) => e.exam_id).join(','),
    detail: `导入 ${importedExams.length} 次考试，共 ${totalScoreRecords} 条成绩（缺考/免考 ${absentCount} 条，可一键撤销至版本 ${preVersion.version_id}）`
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

export function buildStandardTemplateBuffer() {
  const wb = XLSX.utils.book_new();
  const wideRows = [
    {
      学号: '20260301', 姓名: '张明', 年级: '初二', 班级: '初二(3)班',
      考试名称: '期中质量检测', 考试日期: '2026-12-30',
      '语文(120)': 108, '数学(120)': 112, '英语(120)': 114, '物理(100)': 94, '道法(100)': 91,
      '数学_第16题_几何动点分类讨论(22)': 20, '数学_第17题_二次函数综合应用(24)': 22,
      教师备注: '基础扎实'
    },
    {
      学号: '20260321', 姓名: '李华', 年级: '初二', 班级: '初二(3)班',
      考试名称: '期中质量检测', 考试日期: '2026-12-30',
      '语文(120)': 92, '数学(120)': 78, '英语(120)': 95, '物理(100)': 74, '道法(100)': 82,
      '数学_第16题_几何动点分类讨论(22)': 11, '数学_第17题_二次函数综合应用(24)': 9,
      教师备注: '大题时间偏紧'
    },
    {
      学号: '20260330', 姓名: '王磊', 年级: '初二', 班级: '初二(3)班',
      考试名称: '期中质量检测', 考试日期: '2026-12-30',
      '语文(120)': 88, '数学(120)': 84, '英语(120)': 86, '物理(100)': '缺考', '道法(100)': '免考',
      '数学_第16题_几何动点分类讨论(22)': 14, '数学_第17题_二次函数综合应用(24)': 13,
      教师备注: '物理病假缺考，道法免考'
    }
  ];
  const ws = XLSX.utils.json_to_sheet(wideRows);
  ws['!cols'] = [
    { wch: 11 }, { wch: 9 }, { wch: 7 }, { wch: 11 }, { wch: 18 }, { wch: 12 },
    { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 28 }, { wch: 28 }, { wch: 20 }
  ];
  XLSX.utils.book_append_sheet(wb, ws, '横表多科模板');

  const tallRows = [
    { 学号: '20260301', 姓名: '张明', 年级: '初二', 班级: '初二(3)班', 考试名称: '单科测验示例', 考试日期: '2026-12-30', 科目: '数学', 成绩: 112, 满分: 120, 缺考状态: '', 题目编号: '', 知识点: '', 教师备注: '' },
    { 学号: '20260330', 姓名: '王磊', 年级: '初二', 班级: '初二(3)班', 考试名称: '单科测验示例', 考试日期: '2026-12-30', 科目: '数学', 成绩: '', 满分: 120, 缺考状态: '未交卷', 题目编号: '', 知识点: '', 教师备注: '考中不适未交卷' }
  ];
  const wsTall = XLSX.utils.json_to_sheet(tallRows);
  XLSX.utils.book_append_sheet(wb, wsTall, '纵表单科模板');

  const guide = [
    { 规范项: '1. 支持格式', 说明: '仅支持 .xlsx / .xls / .csv；出于安全要求自动拦截带宏的 .xlsm 文件' },
    { 规范项: '2. 多工作表选择', 说明: '上传包含多个 Sheet 的工作簿时，可在预览页自由切换要导入的工作表' },
    { 规范项: '3. 缺考/免考/未交卷', 说明: '填写「缺考」「免考」「未交卷」或留空，系统单独记录，严禁按 0 分拉低均分' },
    { 规范项: '4. 小题知识点列', 说明: '横表按「学科_题号_知识点(满分)」命名，如「数学_第17题_二次函数综合应用(24)」' },
    { 规范项: '5. 撤销与版本恢复', 说明: '每次导入前自动生成数据快照，可随时一键撤销导入或恢复历史版本' }
  ];
  const wsGuide = XLSX.utils.json_to_sheet(guide);
  wsGuide['!cols'] = [{ wch: 22 }, { wch: 68 }];
  XLSX.utils.book_append_sheet(wb, wsGuide, '填写说明');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
