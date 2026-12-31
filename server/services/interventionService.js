import { appendAuditLog, getAnalyticsStore, getStudentPii, persist } from "../db/store.js";
import { computeAlerts, getClassAnalysis, getLatestExamId, getSortedExams, getStudentExamSummary, getSubjectStats, listStudentsOverview, round1 } from "./analyticsEngine.js";
import { assertClassAccess, canAccessClass } from "./rbac.js";
/**
 * 动态生成 7 类临时教学分组（严格附有效期与退出条件，禁止作为永久标签）
 */
function buildTemporaryGroups(examId = null, { user = null, className = 'ALL' } = {}) {
  const resolvedExamId = examId || getLatestExamId();
  const exams = getSortedExams();
  const targetExam = exams.find((e) => e.exam_id === resolvedExamId);
  if (!targetExam) return { exam: null, groups: [], strategies: [] };

  const students = listStudentsOverview(resolvedExamId, { user, className }).filter((s) => s.compositeRate !== null);
  const alertsData = computeAlerts(resolvedExamId, { user, className });
  const analysis = getClassAnalysis(resolvedExamId, 'ALL', { user, className });
  const expiresAt = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10);

  const pickByAlert = (pred) => {
    const uids = [...new Set(alertsData.alerts.filter(pred).map((a) => a.student_uid).filter(Boolean))];
    return students.filter((s) => uids.includes(s.student_uid));
  };

  const weakSub = analysis.weakestSubjects?.[0]?.subject || '数学';
  const weakSubStat = getSubjectStats(resolvedExamId, weakSub, { user, className });
  const weakSubPass = weakSubStat?.rule?.passScore || 72;
  const singleSubStudents = students.filter((s) => {
    const sc = s.subjects?.[weakSub];
    return sc && sc.status === 'PRESENT' && sc.score < weakSubPass + 6;
  });

  const topKp = analysis.knowledgePoints?.[0] || null;
  const kpStudents = topKp
    ? students.filter((s) => (topKp.weakStudentNames || []).includes(s.real_name))
    : [];

  const groups = [
    {
      id: 'grp_foundation',
      name: '基础巩固组',
      rule: '本次综合得分率 < 70%',
      evidence: `基于「${targetExam.title}」综合得分率按实际成绩统计`,
      expiresAt,
      students: students.filter((s) => s.compositeRate < 70).map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: `${s.compositeRate}%` })),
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
      students: students.filter((s) => s.compositeRate >= 70 && s.compositeRate < 85).map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: `${s.compositeRate}%` })),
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
      students: students.filter((s) => s.compositeRate >= 85).map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: `${s.compositeRate}%` })),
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
        .map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: `${s.deltaRate >= 0 ? '+' : ''}${s.deltaRate ?? 0}%` })),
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
        .map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: `${s.compositeRate}%` })),
      goal: '定位波动根源（知识断层或答题节奏），在下一次测验中收窄起伏幅度',
      measures: ['师生共同对照近两份试卷统计“概念错 / 计算错 / 时间不够”比例', '固定“先做稳拿题、末10分钟复核”的考场检查清单'],
      exitCriteria: '连续两次成绩波动幅度收窄至 5% 以内自动退出本组'
    },
    {
      id: 'grp_single_sub',
      name: `单科辅导组（${weakSub}）`,
      rule: `班级相对薄弱科「${weakSub}」得分低于 ${weakSubPass + 6} 分`,
      evidence: `「${weakSub}」当前班级平均得分率 ${weakSubStat?.avgRate ?? '—'}%`,
      expiresAt,
      students: singleSubStudents.map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: `${s.subjects[weakSub].score}分` })),
      goal: `缩小「${weakSub}」与班级均分差距，下月至少提升 6–10 分`,
      measures: [`每周二、四课后开展 15 分钟「${weakSub}」基础例题过关抽查`, '与任课教师共享薄弱生清单，避免多科作业叠加造成负担'],
      exitCriteria: `下次「${weakSub}」得分稳定超过 ${weakSubPass + 8} 分自动结组`
    },
    {
      id: 'grp_kp',
      name: topKp ? `知识点补强组（${topKp.knowledgePoint}）` : '知识点补强组（需导入小题明细）',
      rule: topKp ? `「${topKp.subject}·${topKp.knowledgePoint}」小题掌握率 < 70%` : '尚未导入小题得分数据，导入后自动匹配',
      evidence: topKp ? `该知识点班级失分率达 ${topKp.lossRate}%（${topKp.questionNo}）` : '导入含小题/知识点成绩表后自动生成',
      expiresAt,
      students: kpStudents.map((s) => ({ student_uid: s.student_uid, real_name: s.real_name, metric: '待巩固' })),
      goal: topKp ? `将「${topKp.knowledgePoint}」小组平均掌握率提升至 80% 以上` : '补充小题数据后设定专项知识点目标',
      measures: topKp
        ? [`围绕「${topKp.knowledgePoint}」印发 1 页共 4 题的阶梯微练习（2基础+2变式）`, '5 天后利用课前 8 分钟随堂复测验收']
        : ['在「成绩管理」下载带小题列的标准模板并补充导入'],
      exitCriteria: '随堂复测该知识点正确率 ≥ 80% 即完成补强'
    }
  ];

  // 8 actionable, low-cost teaching strategies
  const strategies = [
    { category: '分层教学建议', text: `课堂前 25 分钟讲清共性基础与核心通法，后 15 分钟按 A/B/C 临时分组布置分层任务单，避免“吃不饱”或“跟不上”。` },
    { category: '小组辅导建议', text: `优先针对「基础巩固组(${groups[0].students.length}人)」和「单科辅导组(${groups[5].students.length}人)」开展每周 2 次、每次不超过 15 分钟的微面批。` },
    { category: '一周教学调整建议', text: `下周压缩 1 节新课进度，专门用于「${targetExam.title}」错因归类讲评与「${weakSub}」基础题回炉。` },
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
  const exams = getSortedExams();

  return (store.interventions || [])
    .filter((it) => (!user || canAccessClass(user, it.class_name)) && (className === 'ALL' || it.class_name === className))
    .map((it) => {
      const baseExam = exams.find((e) => e.exam_id === it.baseline_exam_id);
      const baseIdx = exams.findIndex((e) => e.exam_id === it.baseline_exam_id);
      const afterExam = baseIdx >= 0 && baseIdx < exams.length - 1 ? exams[exams.length - 1] : null;

      const studentEffects = it.student_uids.map((uid) => {
        const pii = getStudentPii(uid);
        const beforeSum = baseExam ? getStudentExamSummary(baseExam, uid, user) : null;
        const afterSum = afterExam ? getStudentExamSummary(afterExam, uid, user) : null;

        const pickVal = (sum) => {
          if (!sum) return null;
          if (it.subject && it.subject !== 'ALL') return sum.subjects?.[it.subject]?.rate ?? null;
          return sum.compositeRate;
        };
        const beforeRate = pickVal(beforeSum);
        const afterRate = pickVal(afterSum);
        const deltaRate = beforeRate !== null && afterRate !== null ? round1(afterRate - beforeRate) : null;
        return {
          student_uid: uid,
          real_name: pii?.real_name || uid,
          beforeRate,
          afterRate,
          deltaRate
        };
      });

      const validDeltas = studentEffects.map((e) => e.deltaRate).filter((d) => d !== null);
      const avgDelta = validDeltas.length ? round1(validDeltas.reduce((a, b) => a + b, 0) / validDeltas.length) : null;

      return {
        ...it,
        baselineExamTitle: baseExam?.title || it.baseline_exam_id,
        afterExamTitle: afterExam?.title || null,
        studentEffects,
        effectSummary: afterExam && avgDelta !== null
          ? {
              hasFollowUpExam: true,
              avgDeltaRate: avgDelta,
              improvedCount: validDeltas.filter((d) => d > 0).length,
              totalEvaluated: validDeltas.length,
              verdict: avgDelta >= 3 ? '效果显著（建议继续巩固）' : avgDelta > 0 ? '稳步向好（可微调延续）' : '暂未明显改善（建议调整辅导方式）'
            }
          : {
              hasFollowUpExam: false,
              avgDeltaRate: null,
              verdict: '尚无干预后的新一次考试数据，待下考导入后自动对比前后变化'
            }
      };
    });
}

function createIntervention(payload, user = null) {
  const store = getAnalyticsStore();
  const className = payload.class_name || '初二(3)班';
  if (user) assertClassAccess(user, className, 'CREATE_INTERVENTION');

  const record = {
    intervention_id: `int_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    class_name: className,
    baseline_exam_id: payload.baseline_exam_id || getLatestExamId(),
    intervention_date: payload.intervention_date || new Date().toISOString().slice(0, 10),
    intervention_type: String(payload.intervention_type || '小组辅导').trim(),
    subject: payload.subject || 'ALL',
    student_uids: Array.isArray(payload.student_uids) ? payload.student_uids : [],
    measures: String(payload.measures || '').trim(),
    expected_goal: String(payload.expected_goal || '').trim(),
    teacher_note: String(payload.teacher_note || '').trim(),
    status: 'ONGOING',
    created_by: user?.user_id || 'u_admin',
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

export {  buildTemporaryGroups, listInterventionsWithEffect, createIntervention, updateIntervention  };
