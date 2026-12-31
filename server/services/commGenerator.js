import { appendAuditLog, getAnalyticsStore, listAllStudentsPii, persist } from '../db/store.js';
import { getClassAnalysis, getLatestExamId, getStudentProfile } from './analyticsEngine.js';
import { auditCommunicationText } from './contentAuditor.js';
import { buildTemporaryGroups } from './interventionService.js';
import { completeChat } from './llmService.js';
import { assertClassAccess, assertStudentAccess, canAccessClass } from './rbac.js';

export const SCENARIOS = [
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

export const STYLES = [
  { id: 'warm', label: '温和鼓励型', desc: '先肯定再共情，保护孩子信心' },
  { id: 'objective', label: '专业客观型', desc: '数据严谨清晰，不夸大也不回避' },
  { id: 'concise_wechat', label: '简洁微信型', desc: '手机一屏读完，方便家长快速回复' },
  { id: 'detailed', label: '细致分析型', desc: '拆解各科与知识点细节，给足方法' },
  { id: 'collaborative', label: '家校协作型', desc: '明确学校与家庭轻负担分工' },
  { id: 'phone_script', label: '电话沟通型', desc: '分环节口语提纲，适合 5–8 分钟通话' },
  { id: 'meeting_speech', label: '家长会发言型', desc: '得体大方，面向全班家长同步' }
];

export const WORKFLOW_STATUSES = ['草稿', '待审核', '已审核', '已复制', '已手动发送', '已跟进'];

const COMM_SYSTEM_PROMPT = `你是一位有丰富一线经验的中国中小学班主任。
请严格根据提供的【脱敏客观学情数据】与教师指定的场景和风格，撰写自然、真诚、符合教育规范的家校沟通草稿。
针对单个学生的沟通请覆盖：
1. 有事实依据的肯定；
2. 对本次表现的客观描述；
3. 需要关注的具体问题；
4. 教师下一步可采取的措施；
5. 家长在家可配合的轻负担行动；
6. 温和自然的结束语。
严禁：提及其他学生姓名/成绩/排名、将缺考说成零分、制造焦虑或指责家长、贴标签、承诺无法保证的提分幅度、凭分数推断态度/智力/心理或家庭情况。`;

export async function generateCommunication({
  examId = null,
  className = 'ALL',
  studentUid = null,
  scenario = 'post_exam',
  style = 'warm',
  options = {},
  profileId = null,
  user = null
}) {
  const store = getAnalyticsStore();
  const resolvedExamId = examId || getLatestExamId();
  if (!resolvedExamId) throw new Error('暂无考试数据，请先在「成绩管理」录入考试成绩');

  const scenarioObj = SCENARIOS.find((s) => s.id === scenario) || SCENARIOS[0];
  const styleObj = STYLES.find((s) => s.id === style) || STYLES[0];

  let content = '';
  let evidence = {};
  let llmNotice = '';
  let desensitized = true;
  let targetUid = studentUid;
  let resolvedClass = className;

  if (scenarioObj.scope === 'class') {
    targetUid = null;
    if (user && className !== 'ALL') assertClassAccess(user, className, 'GENERATE_CLASS_COMM');
    const analysis = getClassAnalysis(resolvedExamId, 'ALL', { user, className });
    if (!analysis || analysis.empty) throw new Error('当前考试暂无有效实考数据');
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

    const llm = await completeChat({
      profileId,
      systemPrompt: COMM_SYSTEM_PROMPT,
      userPrompt: `请生成【${scenarioObj.label}】，风格为【${styleObj.label}】，字数偏好：${options.length || 'medium'}。严禁包含任何学生姓名与个人排名。`,
      contextData: evidence
    });
    content = llm.text;
    desensitized = llm.desensitized;
    llmNotice = `由模型「${llm.providerName} / ${llm.model}」生成，请教师审核后再使用`;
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
      subjects: profile.subjectDetails.map((s) => ({
        subject: s.subject,
        status: s.status,
        score: options.hideExactScore ? undefined : s.score,
        fullScore: s.fullScore,
        rate: s.rate,
        deltaScore: s.deltaScore
      })),
      strongSubjects: profile.strongSubjects.map((s) => s.subject),
      weakSubjects: profile.weakSubjects.map((s) => s.subject),
      knowledgeWeakPoints: profile.knowledgeMastery.filter((k) => k.masteryRate < 75).slice(0, 3),
      stability: profile.stability.label,
      balance: profile.balance.label
    };

    const llm = await completeChat({
      profileId,
      systemPrompt: COMM_SYSTEM_PROMPT,
      userPrompt: `请为该学生撰写【${scenarioObj.label}】，风格【${styleObj.label}】，参数要求：${JSON.stringify(options)}。绝不提及其他学生姓名或排名。`,
      contextData: evidence,
      targetStudentUids: [uid]
    });
    content = llm.text;
    desensitized = llm.desensitized;
    llmNotice = `由模型「${llm.providerName} / ${llm.model}」脱敏生成${llm.replacedCount ? `（已替换并还原 ${llm.replacedCount} 处学生身份信息）` : ''}`;
  }

  return saveCommRecord({
    store,
    examId: resolvedExamId,
    resolvedClass,
    targetUid,
    studentName: targetUid ? evidence.studentName : `${resolvedClass} 全班家长`,
    scenarioObj,
    styleObj,
    options,
    content,
    evidence,
    generationMode: 'AI_MODEL',
    llmNotice,
    desensitized,
    user
  });
}

export function createManualCommunication({
  examId = null,
  className = 'ALL',
  studentUid = null,
  scenario = 'post_exam',
  style = 'warm',
  content = '',
  user = null
}) {
  const store = getAnalyticsStore();
  const resolvedExamId = examId || getLatestExamId();
  if (!resolvedExamId) throw new Error('请先选择或创建考试');
  const scenarioObj = SCENARIOS.find((s) => s.id === scenario) || SCENARIOS[0];
  const styleObj = STYLES.find((s) => s.id === style) || STYLES[0];

  let targetUid = null;
  let studentName = `${className === 'ALL' ? '授权班级' : className} 全班家长`;
  let resolvedClass = className;

  if (scenarioObj.scope !== 'class') {
    if (!studentUid) throw new Error('请选择沟通学生');
    const pii = assertStudentAccess(user, studentUid, 'CREATE_MANUAL_COMM');
    targetUid = studentUid;
    studentName = pii.real_name;
    resolvedClass = pii.class_name;
  } else if (className !== 'ALL') {
    assertClassAccess(user, className, 'CREATE_MANUAL_COMM');
  }

  const body = String(content || '').trim() || `${studentName}家长您好：\n\n`;
  return saveCommRecord({
    store,
    examId: resolvedExamId,
    resolvedClass,
    targetUid,
    studentName,
    scenarioObj,
    styleObj,
    options: {},
    content: body,
    evidence: { manualDraft: true },
    generationMode: 'MANUAL',
    llmNotice: '教师手动起草（支持随时编辑与合规审核）',
    desensitized: true,
    user
  });
}

function saveCommRecord({ store, examId, resolvedClass, targetUid, studentName, scenarioObj, styleObj, options, content, evidence, generationMode, llmNotice, desensitized, user }) {
  const audit = auditCommunicationText(content, { targetStudentUid: targetUid, isParentFacing: true });
  const existingIdx = store.communications.findIndex(
    (c) => c.exam_id === examId && c.student_uid === targetUid && c.scenario === scenarioObj.id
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
    exam_id: examId,
    class_name: resolvedClass,
    student_uid: targetUid,
    student_name: studentName,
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
    detail: `创建「${record.student_name}」的${record.scenario_label}（${generationMode}，合规=${audit.passed ? '通过' : '告警'}）`
  });
  persist();
  return record;
}

export async function batchGenerateClassComms({ examId = null, className = 'ALL', groupId = null, scenario = 'post_exam', style = 'concise_wechat', options = {}, profileId = null, user = null }) {
  const resolvedExamId = examId || getLatestExamId();
  if (user && className !== 'ALL') assertClassAccess(user, className, 'BATCH_COMM');

  let targetStudents = listAllStudentsPii().filter(
    (s) => (!user || canAccessClass(user, s.class_name)) && (className === 'ALL' || s.class_name === className)
  );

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
    const rec = await generateCommunication({
      examId: resolvedExamId,
      className: s.class_name,
      studentUid: s.student_uid,
      scenario,
      style,
      options,
      profileId,
      user
    });
    results.push(rec);
  }
  return results;
}
