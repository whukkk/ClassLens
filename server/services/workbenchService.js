import { appendAuditLog, getAnalyticsStore, getStudentPii, listAllStudentsPii, persist } from "../db/store.js";
import { computeAlerts, getClassAnalysis, getLatestExamId, listAllClasses } from "./analyticsEngine.js";
import { auditCommunicationText } from "./contentAuditor.js";
import { completeChat } from "./llmService.js";
import { assertClassAccess, assertStudentAccess, assertSubjectAccess, canAccessClass, canAccessSubject } from "./rbac.js";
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
  return new Date().toISOString().slice(0, 10);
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
  if (!itemClass || itemClass === 'ALL') return true;
  return canAccessClass(user, itemClass);
}

function canViewSubjectItem(user, itemSubject) {
  if (!itemSubject || itemSubject === 'ALL' || itemSubject === '班务') return true;
  return canAccessSubject(user, itemSubject);
}

function isHomeroomOrAdmin(user) {
  return ['school_admin', 'homeroom_teacher', 'grade_lead'].includes(user?.role_code);
}

/* ==================== 1. 总工作台汇总 ==================== */
function getWorkbenchSummary({ user, className = 'ALL', examId = null, today = isoToday() }) {
  const store = getAnalyticsStore();
  const resolvedExamId = examId || getLatestExamId();
  const authClasses = listAllClasses(user);
  const scopedClass = className !== 'ALL' ? className : (authClasses.length === 1 ? authClasses[0] : 'ALL');
  if (scopedClass !== 'ALL') assertClassAccess(user, scopedClass, 'READ_WORKBENCH');

  const weekday = getWeekdayCn(today);
  const allSchedules = listSchedules({ user, className: scopedClass });
  const todaySchedules = allSchedules.filter((s) => s.date === today || s.weekday === weekday);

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
    (c) => (!resolvedExamId || c.exam_id === resolvedExamId) && canAccessClass(user, c.class_name)
  );
  const pendingReviewComms = comms.filter((c) => !c.approved);

  const recentReports = (store.reports || []).slice(0, 5);
  const recentImports = (store.dataImports || []).slice(0, 3);

  // 构建可解释的「下一步建议行动」
  const nextActions = [];
  const unpreppedClass = todaySchedules.find((s) => s.prep_status !== 'READY');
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
  if (todayAttendance && todayAttendance.summary.unrecorded === todayAttendance.summary.total && todayAttendance.summary.total > 0) {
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
    weekday: payload.weekday || getWeekdayCn(payload.date || isoToday()),
    time_slot: String(payload.time_slot || '09:00-09:45').trim(),
    class_name: cls,
    subject: sub,
    topic: String(payload.topic).trim(),
    plan_id: payload.plan_id || null,
    prep_status: payload.prep_status === 'READY' ? 'READY' : 'PENDING',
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
  const weekEnd = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  let list = (store.todos || [])
    .filter((t) => canViewClassItem(user, t.class_name) && canViewSubjectItem(user, t.subject))
    .filter((t) => className === 'ALL' || !t.class_name || t.class_name === 'ALL' || t.class_name === className);

  if (scope === 'today') list = list.filter((t) => t.status !== 'DONE' && (!t.due_date || t.due_date <= today));
  else if (scope === 'week') list = list.filter((t) => t.status !== 'DONE' && (!t.due_date || t.due_date <= weekEnd));
  else if (scope === 'done') list = list.filter((t) => t.status === 'DONE');

  return list.sort((a, b) => {
    const doneDiff = (a.status === 'DONE' ? 1 : 0) - (b.status === 'DONE' ? 1 : 0);
    if (doneDiff !== 0) return doneDiff;
    return String(a.due_date || '9999-12-31').localeCompare(String(b.due_date || '9999-12-31'));
  });
}

function createTodo(payload, user) {
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('待办标题不能为空');
  const cls = payload.class_name || (user.allowed_classes.includes('*') ? '初二(3)班' : user.allowed_classes[0] || 'ALL');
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
    (n) => (!n.target_user_id || n.target_user_id === 'ALL' || n.target_user_id === user.user_id) && canViewClassItem(user,n.class_name)
  ).map(n=>({...n,read:!!n.read||(Array.isArray(n.read_by)&&n.read_by.includes(user.user_id))}));
}

function markNotificationRead(notifId, user) {
  const store = getAnalyticsStore();
  const allowed=new Set(listNotifications({user}).map(n=>n.notif_id));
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
    status: payload.status || 'IN_PROGRESS',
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
  item.completed_hours = Math.min(item.planned_hours,item.completed_hours);
  for (const k of ['unit_title','textbook_version','objectives','key_points','homework_plan','assessment_plan']) if (typeof patch[k]==='string') item[k]=patch[k].trim();
  assertSubjectAccess(user,item.subject,'UPDATE_TEACHING_PLAN');
  if (typeof patch.reflection === 'string') item.reflection = patch.reflection.trim();
  if (typeof patch.status === 'string') item.status = patch.status;
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

function deleteTeachingPlan(planId,user) {
 const store=getAnalyticsStore(); const item=(store.teachingPlans||[]).find(p=>p.plan_id===planId);
 if(!item) throw Error('教学计划不存在'); assertClassAccess(user,item.class_name,'DELETE_TEACHING_PLAN');assertSubjectAccess(user,item.subject,'DELETE_TEACHING_PLAN');
 store.teachingPlans=store.teachingPlans.filter(p=>p.plan_id!==planId);persist(); return {ok:true};
}
function listLessonPreps({ user, className = 'ALL' }) {
  const store = getAnalyticsStore();
  return (store.lessonPreps || [])
    .filter((p) => canViewClassItem(user, p.class_name) && canViewSubjectItem(user, p.subject))
    .filter((p) => className === 'ALL' || p.class_name === className);
}

async function generateLessonPrep(payload, user) {
  const cls = String(payload.class_name || (user.allowed_classes.includes('*') ? '初二(3)班' : user.allowed_classes[0])).trim();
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
      weakKps = (analysis.knowledgePoints || []).slice(0, 2);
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
    const llm = await completeChat({
      profileId: payload.profileId || null,
      systemPrompt: '你是中国中小学教研备课助手。严禁捏造教材页码或课标原文，无法核实处请标注[待教师核实]。返回 JSON 对象，字段：objectives, key_difficulties, warmup, activities, board_design, questions, in_class_practice, layered_homework, reflection_template。',
      userPrompt: `请为${cls} ${sub}《${topic}》（${duration}分钟，教材：${textbook}）生成教案草稿。学情依据：${classContextNote}。教师补充资料：${sourceMaterial || '无'}。`
    });
    const match = llm.text.match(/\{[\s\S]*\}/);
    if (match) {
      try { sections = { ...sections, ...JSON.parse(match[0]) }; } catch { sections.activities = llm.text; }
    } else {
      sections.activities = llm.text;
    }
    generationMode = 'AI_MODEL';
    llmNotice = `已由模型「${llm.providerName} / ${llm.model}」辅助生成，请教师审核后再用于授课`;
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
  if (patch.sections && typeof patch.sections === 'object') {
    item.sections = { ...item.sections, ...patch.sections };
    if (item.status === 'READY' && !patch.status) item.status = 'DRAFT';
  }
  if (['DRAFT', 'REVIEWED', 'READY'].includes(patch.status)) item.status = patch.status;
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
    completion_note: String(payload.completion_note || '尚未录入实际完成记录').trim(),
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
  ['title', 'learning_goal', 'tasks_text', 'answer_guide', 'check_focus', 'completion_note'].forEach((k) => {
    if (typeof patch[k] === 'string') item[k] = patch[k].trim();
  });
  if (typeof patch.estimated_minutes === 'number') item.estimated_minutes = Math.max(5, patch.estimated_minutes);
  item.updated_at = new Date().toISOString();
  persist();
  return item;
}

/* ==================== 3.4 智能出题与确定性试卷审核 (§8.5) ==================== */
function reviewAssessmentDeterministic(assessment) {
  const issues = [];
  const items = Array.isArray(assessment.items) ? assessment.items : [];
  const declaredTotal = Number(assessment.total_score) || 0;

  if (!items.length) {
    issues.push({ level: 'error', code: 'NO_ITEMS', message: '试卷尚未包含任何题目，无法通过审核。' });
  }

  // 1. 各题分值与总分一致性（确定性核算）
  const sumPoints = items.reduce((acc, it) => acc + (Number(it.points) || 0), 0);
  if (declaredTotal <= 0) {
    issues.push({ level: 'error', code: 'INVALID_TOTAL', message: '试卷总分必须大于 0。' });
  } else if (Math.abs(sumPoints - declaredTotal) > 0.001) {
    issues.push({
      level: 'error',
      code: 'SCORE_SUM_MISMATCH',
      message: `各题分值之和（${sumPoints} 分）与试卷标称总分（${declaredTotal} 分）不一致，相差 ${sumPoints - declaredTotal > 0 ? '+' : ''}${sumPoints - declaredTotal} 分。`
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
  const cls = String(payload.class_name || (user.allowed_classes.includes('*') ? '初二(3)班' : user.allowed_classes[0])).trim();
  const sub = String(payload.subject || (user.allowed_subjects.includes('*') ? '数学' : user.allowed_subjects[0])).trim();
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('请填写试卷或练习名称');
  assertClassAccess(user, cls, 'CREATE_ASSESSMENT');
  assertSubjectAccess(user, sub, 'CREATE_ASSESSMENT');

  const items = Array.isArray(payload.items) && payload.items.length
    ? payload.items
    : [
        {
          no: '第1题',
          type: '选择题',
          knowledge_point: payload.scope || '核心基础概念',
          points: 20,
          stem: `围绕「${payload.scope || title}」的基础概念辨析题（请教师替换为最终审定题干）。`,
          options: ['A. 符合定义条件', 'B. 缺少限制前提', 'C. 符号方向相反', 'D. 单位未统一'],
          answer: 'A',
          analysis: '根据定义逐条核对限制前提，故选 A。',
          source_kind: 'AI原创(待复核)'
        },
        {
          no: '第2题',
          type: '解答题',
          knowledge_point: payload.scope || '综合应用与步骤规范',
          points: 30,
          stem: `结合「${payload.scope || title}」完成规范解答与验算过程（待教师核实具体数据与难度）。`,
          options: [],
          answer: '按步骤给分：列式 10 分，推导 12 分，检验与结论 8 分。',
          analysis: '考查规范表达与边界条件检验。',
          source_kind: 'AI原创(待复核)'
        }
      ];

  const totalScore = Number(payload.total_score) || items.reduce((s, x) => s + (Number(x.points) || 0), 0);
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

  if (typeof patch.title === 'string') item.title = patch.title.trim();
  if (typeof patch.total_score === 'number') item.total_score = patch.total_score;
  if (Array.isArray(patch.items)) {
    item.items = patch.items;
    item.teacher_approved = false; // 修改题目后必须重新人工审核
  }
  const review = reviewAssessmentDeterministic(item);
  if (patch.teacher_approved === true) {
    if (!review.passed_deterministic) {
      throw new Error(`试卷存在 ${review.error_count} 项确定性校验错误，修正后方可由教师审核通过`);
    }
    item.teacher_approved = true;
    appendAuditLog({ user, action: 'ASSESSMENT_APPROVE', resource: item.assessment_id, detail: `教师人工审核通过试卷「${item.title}」` });
  } else if (patch.teacher_approved === false) {
    item.teacher_approved = false;
  }
  item.updated_at = new Date().toISOString();
  persist();
  return { ...item, review };
}

/* ==================== 3.5 教师知识库与受控变量安全复用 (§8.3 & T55) ==================== */
function listResources({ user, q = '', category = 'ALL' }) {
  const store = getAnalyticsStore();
  const kw = String(q || '').trim().toLowerCase();
  return (store.resources || [])
    .filter((r) => r.owner_user_id === user.user_id || r.shared === true || user.role_code === 'school_admin')
    .filter((r) => category === 'ALL' || r.category === category)
    .filter((r) => !kw || r.title.toLowerCase().includes(kw) || r.content.toLowerCase().includes(kw) || (r.tags || []).some((t) => t.toLowerCase().includes(kw)));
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

  // 安全复用：清除文档中任何残留的其他学生姓名，并重新绑定受控变量（满足 T55）
  let bound = res.content;
  const allStudents = listAllStudentsPii();
  let strippedOldNames = 0;
  allStudents.forEach((st) => {
    if (st.student_uid !== studentUid && st.real_name && bound.includes(st.real_name)) {
      bound = bound.split(st.real_name).join('{{学生姓名}}');
      strippedOldNames++;
    }
  });
  bound = bound
    .replace(/\{\{学生姓名\}\}/g, targetStudentName)
    .replace(/\{\{班级\}\}/g, className || '【待绑定班级】')
    .replace(/\{\{考试名称\}\}/g, examTitle || '【待绑定考试】');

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
    store.attendance[key].marks[m.student_uid] = {
      status,
      note: String(m.note || '').trim(),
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

  // 自动联动对应起始日期考勤为 LEAVE
  const attKey = `${pii.class_name}|${startDate}|早自习/全日`;
  if (!store.attendance) store.attendance = {};
  if (!store.attendance[attKey]) store.attendance[attKey] = { marks: {}, history: [] };
  store.attendance[attKey].marks[pii.student_uid] = {
    status: 'LEAVE',
    note: `${rec.leave_type}（请假单联动）`,
    updated_by: user.user_id,
    updated_at: new Date().toISOString()
  };
  appendAuditLog({ user, action: 'LEAVE_CREATE', resource: rec.leave_id, detail: `登记请假并联动 ${startDate} 考勤` });
  persist();
  return { ...rec, student_name: pii.real_name };
}

function updateLeave(leaveId, patch, user) {
  const store = getAnalyticsStore();
  const item = (store.leaveRequests || []).find((l) => l.leave_id === leaveId);
  if (!item) { const e = new Error('未找到请假记录'); e.statusCode = 404; throw e; }
  assertClassAccess(user, item.class_name, 'UPDATE_LEAVE');
  if(!isHomeroomOrAdmin(user))throw new Error('请假返校确认仅限班主任或管理员');
  if (typeof patch.returned === 'boolean') {
    item.returned = patch.returned;
    if (patch.returned) item.status = 'RETURNED';
  }
  if (['PENDING', 'APPROVED', 'RETURNED'].includes(patch.status)) item.status = patch.status;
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
  if (typeof patch.summary === 'string') item.summary = patch.summary.trim();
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
    completed: false,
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
  if (typeof patch.duty_day === 'string') item.duty_day = patch.duty_day.trim();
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
      if (!canAccessClass(user, c.class_name)) return false;
      if (user.role_code === 'homeroom_teacher' || user.role_code === 'grade_lead') return true;
      // 任课教师仅能查看自己发起、发给自己或自己授权学科的协作事项
      return c.from_user_id === user.user_id || c.to_user_id === user.user_id || canAccessSubject(user, c.subject);
    })
    .filter((c) => className === 'ALL' || c.class_name === className)
    .map((c) => ({
      ...c,
      student_name: c.student_uid ? (getStudentPii(c.student_uid)?.real_name || null) : null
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
    to_user_id: targetUser?.user_id || payload.to_user_id || 'u_homeroom',
    to_name: targetUser?.display_name || payload.to_name || '班主任/任课教师',
    due_date: payload.due_date || new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
    status: 'OPEN', // OPEN | IN_PROGRESS | FEEDBACK | CLOSED
    feedback: '',
    created_at: new Date().toISOString()
  };
  store.teacherCollabs.unshift(rec);
  store.notifications.unshift({
    notif_id: makeId('ntf'),
    target_user_id: rec.to_user_id,
    class_name: cls,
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
  if (['OPEN', 'IN_PROGRESS', 'FEEDBACK', 'CLOSED'].includes(patch.status)) item.status = patch.status;
  if (typeof patch.feedback === 'string') item.feedback = patch.feedback.trim();
  item.updated_by = user.display_name;
  item.updated_at = new Date().toISOString();
  persist();
  return { ...item, student_name: item.student_uid ? getStudentPii(item.student_uid)?.real_name : null };
}

/* ==================== 4.6 学生成长记录 (§7.4) ==================== */
function listGrowthNotes({ user, studentUid }) {
  assertStudentAccess(user, studentUid, 'READ_GROWTH_NOTES');
  const store = getAnalyticsStore();
  return (store.studentGrowthNotes || []).filter((n) => n.student_uid === studentUid);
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
    category: payload.category || '课堂表现', // 课堂表现 | 任务完成 | 阶段进步 | 活动成果 | 教师支持 | 复查结果
    date: payload.date || isoToday(),
    content,
    next_check_date: payload.next_check_date || '',
    created_by: user.display_name,
    created_at: new Date().toISOString()
  };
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
  const leaves = listLeaves({ user, className: cls });
  const activities = listActivities({ user, className: cls });
  const todos = listTodos({ user, className: cls });
  const resolvedExamId = examId || getLatestExamId();
  const analysis = resolvedExamId ? getClassAnalysis(resolvedExamId, 'ALL', { user, className: cls }) : null;
  const isPublic = mode === 'public';

  const paragraphs = [];
  paragraphs.push(
    `一、本周班级概况（${scopeLabel} · ${today}）：本周已完成 ${todos.filter((t) => t.status === 'DONE').length} 项教学与班务事项，另有 ${todos.filter((t) => t.status !== 'DONE').length} 项持续跟进中。`
  );

  // 考勤严格区分未记录
  const attLine = att.summary.unrecorded === att.summary.total
    ? `二、考勤与请假情况：今日（${today}）尚未完成点名登记（未记录 ${att.summary.unrecorded} 人，系统不自动假定全勤）；近期累计登记请假 ${leaves.length} 人次。`
    : `二、考勤与请假情况：今日已登记出勤 ${att.summary.present} 人、迟到 ${att.summary.late} 人、请假 ${att.summary.leave} 人、缺勤 ${att.summary.absent} 人、未记录 ${att.summary.unrecorded} 人；近期请假共 ${leaves.length} 人次${!isPublic && leaves.length ? `（内部明细：${leaves.slice(0, 5).map((l) => `${l.student_name} ${l.leave_type} ${l.start_date}`).join('；')}）` : ''}。`;
  paragraphs.push(attLine);

  if (analysis && !analysis.empty) {
    paragraphs.push(
      `三、教学与学情概况：最近一次测评「${analysis.exam.title}」全班综合平均得分率 ${analysis.overview.avgRate}%，及格率 ${analysis.overview.passRate}%。${analysis.strongestSubjects.length ? `整体表现较稳健学科为 ${analysis.strongestSubjects.map((s) => s.subject).join('、')}，` : ''}${analysis.weakestSubjects.length ? `下周课堂将重点加强 ${analysis.weakestSubjects.map((s) => s.subject).join('、')} 的共性错题复盘。` : ''}`
    );
  } else {
    paragraphs.push('三、教学与学情概况：本周暂无新导入的考试数据，日常教学按教学计划稳步推进。');
  }

  paragraphs.push(
    `四、班会与集体活动：${activities.length ? activities.slice(0, 3).map((a) => `「${a.title}」（${a.date}，${a.status === 'COMPLETED' ? '已完成' : '计划中'}）`).join('；') : '本周暂无登记的专题班会活动。'}`
  );

  paragraphs.push(
    isPublic
      ? '五、下周家校协同建议：请家长关注孩子作息与基础作业订正节奏，鼓励孩子总结本周一处做得好的细节；如需一对一交流学习情况，欢迎随时与任课老师单独联系。（本公开版已自动隐藏学生个人姓名、成绩及敏感信息）'
      : `五、下周内部跟进重点（仅校内教师可见）：优先处理 ${todos.filter((t) => t.status !== 'DONE').slice(0, 3).map((t) => `「${t.title}」`).join('、') || '常规教学复盘'}，并同步完成任课教师协作反馈。`
  );

  let fullText = paragraphs.join('\n\n');
  if (isPublic) {
    // 防御式二次剔除任何可能出现的学生姓名
    listAllStudentsPii().forEach((st) => {
      if (st.real_name && fullText.includes(st.real_name)) {
        fullText = fullText.split(st.real_name).join('某同学');
      }
    });
  }

  const privacyCheck = isPublic
    ? auditCommunicationText(fullText, { targetStudentUid: null, isParentFacing: true })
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

export {  getWorkbenchSummary, listSchedules, createSchedule, updateSchedule, deleteSchedule, listTodos, createTodo, updateTodo, deleteTodo, listNotifications, markNotificationRead, listTeachingPlans, createTeachingPlan, updateTeachingPlan, deleteTeachingPlan, listLessonPreps, generateLessonPrep, updateLessonPrep, listAssignments, createAssignment, updateAssignment, reviewAssessmentDeterministic, listAssessments, createAssessment, reviewAndUpdateAssessment, listResources, createResource, reuseResourceWithBinding, deleteResource, getAttendance, saveAttendance, listLeaves, createLeave, updateLeave, listActivities, createActivity, updateActivity, listDuties, createDuty, updateDuty, listCollabs, createCollab, updateCollab, listGrowthNotes, createGrowthNote, buildClassWeeklyReport, ATTENDANCE_STATUSES, ATTENDANCE_LABELS, TODO_STATUSES  };
