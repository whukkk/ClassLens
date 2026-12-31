import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { checkDatabaseHealth, closeDatabase, initDatabase } from './db/database.js';
import {
  appendAuditLog,
  clearAllData,
  deleteStudentPii,
  exportFullBackup,
  getAnalyticsStore,
  initStore,
  listAllStudentsPii,
  persist,
  registerClass,
  restoreFromBackupPayload,
  restoreVersionSnapshot,
  upsertStudentPii
} from './db/store.js';
import {
  clearSessionCookie,
  extractToken,
  requestLogger,
  requireAuth,
  securityHeaders,
  setSessionCookie
} from './middleware/auth.js';
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  stopConversationStream,
  streamConversationMessage,
  updateConversation
} from './services/aiChatService.js';
import {
  compareClasses,
  computeAlerts,
  getClassAnalysis,
  getLatestExamId,
  getSelectedExamAnalysis,
  getSortedExams,
  getStudentProfile,
  listAllClasses,
  listStudentsOverview
} from './services/analyticsEngine.js';
import {
  authenticateToken,
  changeOwnPassword,
  createUserAccount,
  isInitialized,
  loginWithCredentials,
  resetUserPassword,
  revokeSession,
  setupInitialAdmin,
  switchSessionActiveRole,
  updateUserAccount
} from './services/authService.js';
import {
  batchGenerateClassComms,
  createManualCommunication,
  generateCommunication,
  SCENARIOS,
  STYLES,
  WORKFLOW_STATUSES
} from './services/commGenerator.js';
import { auditCommunicationText } from './services/contentAuditor.js';
import {
  createScoreCorrection,
  deleteExamPaper,
  getCorrectionProofFile,
  getExamPaperFile,
  getIntakeContext,
  listExamPapers,
  listScoreCorrections,
  reviewScoreCorrection,
  saveExamIntake,
  uploadExamPaper
} from './services/examIntakeService.js';
import {
  buildStandardTemplateBuffer,
  commitImportedRows,
  parseScoreFilePreview
} from './services/importParser.js';
import {
  buildTemporaryGroups,
  createIntervention,
  listInterventionsWithEffect,
  updateIntervention
} from './services/interventionService.js';
import {
  deleteModelProfile,
  discoverModels,
  listModelProfiles,
  PROVIDER_TYPES,
  saveModelProfile,
  setDefaultModelProfile,
  testModelConnection
} from './services/llmService.js';
import {
  assertAdminAccess,
  assertClassAccess,
  assertStudentAccess,
  assertSubjectAccess,
  canAccessClass,
  ROLE_DEFINITIONS
} from './services/rbac.js';
import {
  buildReportPayload,
  exportReportToCsv,
  exportReportToExcel,
  exportReportToPdf,
  exportReportToWord,
  REPORT_TYPES,
  saveReportVersion
} from './services/reportExporter.js';
import {
  ATTENDANCE_LABELS,
  ATTENDANCE_STATUSES,
  buildClassWeeklyReport,
  createActivity,
  createAssessment,
  createAssignment,
  createCollab,
  createDuty,
  createGrowthNote,
  createLeave,
  createResource,
  createSchedule,
  createTeachingPlan,
  createTodo,
  deleteResource,
  deleteSchedule,
  deleteTeachingPlan,
  deleteTodo,
  generateLessonPrep,
  getAttendance,
  getWorkbenchSummary,
  listActivities,
  listAssessments,
  listAssignments,
  listCollabs,
  listDuties,
  listGrowthNotes,
  listLeaves,
  listLessonPreps,
  listNotifications,
  listResources,
  listSchedules,
  listTeachingPlans,
  listTodos,
  markNotificationRead,
  reuseResourceWithBinding,
  reviewAndUpdateAssessment,
  saveAttendance,
  updateActivity,
  updateAssignment,
  updateCollab,
  updateDuty,
  updateLeave,
  updateLessonPrep,
  updateSchedule,
  updateTeachingPlan,
  updateTodo
} from './services/workbenchService.js';
import { logger } from './utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

// Load .env if present (without external dotenv dependency)
function loadDotEnv() {
  const envPath = path.join(PROJECT_ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

function handleErr(res, err) {
  const code = Number(err?.statusCode) || 400;
  if (code >= 500) {
    logger.error('服务端接口异常', { error: err?.message, stack: err?.stack });
  }
  res.status(code).json({
    error: err?.message || '操作失败，请稍后重试',
    ...(err?.code ? { code: err.code } : {})
  });
}

export function createApp() {
  initDatabase();
  initStore();

  const app = express();
  const uploadScore = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
  const uploadPaper = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '15mb' }));
  app.use(requestLogger);
  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  // ==================== 1. 系统健康与认证接口（公开） ====================
  app.get('/api/health', (_req, res) => {
    try {
      const dbHealth = checkDatabaseHealth();
      const mem = process.memoryUsage();
      res.json({
        status: 'ok',
        service: 'ClassLens',
        version: '5.0.0',
        initialized: isInitialized(),
        uptimeSec: Math.round(process.uptime()),
        memoryMb: {
          rss: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
          heapUsed: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10
        },
        database: dbHealth
      });
    } catch (err) {
      res.status(503).json({ status: 'error', error: err.message });
    }
  });

  app.get('/api/auth/status', (req, res) => {
    try {
      const initialized = isInitialized();
      const token = extractToken(req);
      const auth = initialized ? authenticateToken(token) : null;
      const store = getAnalyticsStore();
      res.json({
        initialized,
        authenticated: !!auth,
        organizationName: store.organization?.name || '',
        user: auth?.user || null
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/auth/setup', (req, res) => {
    try {
      const session = setupInitialAdmin(req.body || {}, {
        ip: req.ip,
        userAgent: req.headers['user-agent'] || ''
      });
      setSessionCookie(res, session.token);
      res.status(201).json({ ok: true, user: session.user, token: session.token });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const session = loginWithCredentials(req.body || {}, {
        ip: req.ip,
        userAgent: req.headers['user-agent'] || ''
      });
      setSessionCookie(res, session.token);
      res.json({ ok: true, user: session.user, token: session.token });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    try {
      const token = extractToken(req);
      const auth = authenticateToken(token);
      revokeSession(token, auth?.user || null);
      clearSessionCookie(res);
      res.json({ ok: true });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/internal/shutdown', (req, res) => {
    const expected = process.env.CLASSLENS_SHUTDOWN_TOKEN || '';
    const provided = String(req.headers['x-shutdown-token'] || '');
    if (!expected || provided !== expected) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    res.json({ ok: true });
    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 80);
  });

  // ==================== 以下所有业务 API 均需通过服务端登录鉴权 ====================
  app.use('/api', requireAuth);

  app.get('/api/auth/me', (req, res) => {
    res.json({ user: req.user });
  });

  app.put('/api/auth/password', (req, res) => {
    try {
      res.json(changeOwnPassword(req.user, req.body || {}));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.put('/api/auth/active-role', (req, res) => {
    try {
      const updated = switchSessionActiveRole(req.sessionId, req.user, req.body?.roleCode || '');
      res.json({ ok: true, user: updated });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // ==================== 2. 工作台初始化与全局搜索 ====================
  app.get('/api/bootstrap', (req, res) => {
    try {
      const store = getAnalyticsStore();
      const exams = getSortedExams();
      const classes = listAllClasses(req.user);
      const unreadNotifs = listNotifications({ user: req.user }).filter((n) => !n.read).length;
      const pendingTodos = listTodos({ user: req.user }).filter((t) => !['DONE', 'CANCELLED'].includes(t.status)).length;
      const llmProfiles = listModelProfiles();
      const activeProfile = llmProfiles.find((p) => p.is_default && p.is_enabled) || llmProfiles.find((p) => p.is_enabled) || null;

      res.json({
        currentUser: req.user,
        users: req.user.perms.canManageUsers ? store.users : store.users.map((u) => ({ user_id: u.user_id, display_name: u.display_name, role_name: u.role_name })),
        roles: ROLE_DEFINITIONS,
        organization: store.organization,
        classes,
        exams,
        latestExamId: getLatestExamId(),
        studentCount: listAllStudentsPii().filter((s) => canAccessClass(req.user, s.class_name)).length,
        unreadNotifications: unreadNotifs,
        pendingTodosCount: pendingTodos,
        attendanceStatuses: ATTENDANCE_STATUSES,
        attendanceLabels: ATTENDANCE_LABELS,
        scenarios: SCENARIOS,
        styles: STYLES,
        workflowStatuses: WORKFLOW_STATUSES,
        reportTypes: REPORT_TYPES,
        providerTypes: PROVIDER_TYPES,
        templates: store.templates || [],
        dataVersions: store.dataVersions || [],
        dataImports: store.dataImports || [],
        savedQueries: (store.savedQueries || []).filter((q) => q.user_id === req.user.user_id),
        llmProfiles,
        activeLlmProfile: activeProfile,
        settings: {
          subjectRules: store.settings.subjectRules,
          analysisRules: store.settings.analysisRules,
          alertThresholds: store.settings.alertThresholds
        }
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/search', (req, res) => {
    try {
      const q = String(req.query.q || '').trim().toLowerCase();
      if (!q) return res.json({ students: [], exams: [], alerts: [], todos: [], resources: [], schedules: [] });
      const examId = req.query.examId || getLatestExamId();
      const students = examId
        ? listStudentsOverview(examId, { user: req.user })
            .filter((s) => s.real_name.toLowerCase().includes(q) || s.student_no.toLowerCase().includes(q) || s.class_name.toLowerCase().includes(q))
            .slice(0, 8)
        : listAllStudentsPii()
            .filter((s) => canAccessClass(req.user, s.class_name) && (s.real_name.toLowerCase().includes(q) || s.student_no.toLowerCase().includes(q)))
            .slice(0, 8);
      const exams = getSortedExams().filter((e) => e.title.toLowerCase().includes(q)).slice(0, 5);
      const alerts = examId
        ? computeAlerts(examId, { user: req.user }).alerts
            .filter((a) => a.real_name.toLowerCase().includes(q) || a.typeLabel.toLowerCase().includes(q) || a.evidence.toLowerCase().includes(q))
            .slice(0, 6)
        : [];
      const todos = listTodos({ user: req.user }).filter((t) => t.title.toLowerCase().includes(q)).slice(0, 5);
      const resources = listResources({ user: req.user, q }).slice(0, 5);
      const schedules = listSchedules({ user: req.user }).filter((s) => (s.topic || '').toLowerCase().includes(q) || (s.subject || '').toLowerCase().includes(q)).slice(0, 5);
      res.json({ students, exams, alerts, todos, resources, schedules });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // ==================== 3. 班级与学生档案基础管理 ====================
  app.post('/api/classes', (req, res) => {
    try {
      const className = String(req.body?.className || '').trim();
      const gradeName = String(req.body?.gradeName || '').trim();
      if (!className) throw new Error('请输入班级名称，例如：初二(1)班');
      if (!req.user.perms.canEditSettings && !req.user.perms.canManageUsers) {
        const err = new Error('当前角色无权新增班级');
        err.statusCode = 403;
        throw err;
      }
      const cls = registerClass({ className, gradeName, homeroomUserId: req.user.user_id });
      appendAuditLog({ user: req.user, action: 'CLASS_CREATE', resource: className, detail: `创建班级「${className}」` });
      res.status(201).json({ ok: true, class: cls });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/students', (req, res) => {
    try {
      const realName = String(req.body?.realName || '').trim();
      const studentNo = String(req.body?.studentNo || '').trim();
      const className = String(req.body?.className || '').trim();
      const gradeName = String(req.body?.gradeName || '').trim();
      if (!realName || !className) throw new Error('请填写学生姓名和所在班级');
      assertClassAccess(req.user, className, 'CREATE_STUDENT');
      registerClass({ className, gradeName });
      const created = upsertStudentPii({ realName, studentNo, className, gradeName });
      appendAuditLog({ user: req.user, action: 'STUDENT_CREATE', resource: created.record.student_uid, detail: `新增/更新学生「${realName}」（${className}）` });
      persist();
      res.status(201).json({ ok: true, student: created.record });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/students/:uid', (req, res) => {
    try {
      assertStudentAccess(req.user, req.params.uid, 'DELETE_STUDENT');
      if (!req.user.perms.canEditSettings && !req.user.perms.canManageUsers) {
        const err = new Error('当前角色无权删除学生档案');
        err.statusCode = 403;
        throw err;
      }
      res.json(deleteStudentPii(req.params.uid, req.user));
    } catch (err) {
      handleErr(res, err);
    }
  });

  // ==================== 4. 真实多模型配置（服务端加密）与流式 AI 对话 ====================
  app.get('/api/settings/llm/profiles', (_req, res) => {
    try {
      res.json({ profiles: listModelProfiles(), providerTypes: PROVIDER_TYPES });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/settings/llm/profiles', (req, res) => {
    try {
      if (!req.user.perms.canEditSettings && !req.user.perms.canManageUsers) {
        const err = new Error('权限不足：仅管理员、年级组长或班主任可修改模型配置');
        err.statusCode = 403;
        throw err;
      }
      const profile = saveModelProfile(req.body || {}, req.user);
      res.json({ ok: true, profile, profiles: listModelProfiles() });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/settings/llm/profiles/:id/default', (req, res) => {
    try {
      const profile = setDefaultModelProfile(req.params.id, req.user);
      res.json({ ok: true, profile, profiles: listModelProfiles() });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/settings/llm/profiles/:id', (req, res) => {
    try {
      if (!req.user.perms.canEditSettings && !req.user.perms.canManageUsers) {
        const err = new Error('权限不足：无权删除模型配置');
        err.statusCode = 403;
        throw err;
      }
      deleteModelProfile(req.params.id, req.user);
      res.json({ ok: true, profiles: listModelProfiles() });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/settings/llm/test', async (req, res) => {
    try {
      const result = await testModelConnection(req.body || {});
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/settings/llm/models', async (req, res) => {
    try {
      const result = await discoverModels(req.body || {});
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/ai/conversations', (req, res) => {
    try {
      res.json({ conversations: listConversations(req.user), profiles: listModelProfiles() });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/ai/conversations', (req, res) => {
    try {
      const conv = createConversation(req.user, req.body || {});
      res.status(201).json({ ok: true, conversation: conv });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.get('/api/ai/conversations/:id', (req, res) => {
    try {
      res.json({ conversation: getConversation(req.user, req.params.id) });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.put('/api/ai/conversations/:id', (req, res) => {
    try {
      res.json({ ok: true, conversation: updateConversation(req.user, req.params.id, req.body || {}) });
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.delete('/api/ai/conversations/:id', (req, res) => {
    try {
      res.json(deleteConversation(req.user, req.params.id));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post('/api/ai/conversations/:id/messages/stream', async (req, res) => {
    await streamConversationMessage({
      user: req.user,
      conversationId: req.params.id,
      content: req.body?.content,
      profileId: req.body?.profileId || '',
      className: req.body?.className || 'ALL',
      examId: req.body?.examId || '',
      attachContext: req.body?.attachContext !== false,
      res,
      req
    });
  });

  app.post('/api/ai/conversations/:id/stop', (req, res) => {
    try {
      res.json(stopConversationStream(req.params.id, req.user.user_id));
    } catch (err) {
      handleErr(res, err);
    }
  });

  // ==================== 5. 日常工作台、教学中心与班级事务 ====================
  app.get('/api/workbench/summary', (req, res) => {
    try {
      res.json(getWorkbenchSummary({ user: req.user, className: req.query.className || 'ALL', examId: req.query.examId || null, today: req.query.today || undefined }));
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/schedules', (req, res) => {
    try { res.json({ schedules: listSchedules({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/schedules', (req, res) => {
    try { res.json({ ok: true, schedule: createSchedule(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/schedules/:id', (req, res) => {
    try { res.json({ ok: true, schedule: updateSchedule(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.delete('/api/schedules/:id', (req, res) => {
    try { res.json(deleteSchedule(req.params.id, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/todos', (req, res) => {
    try { res.json({ todos: listTodos({ user: req.user, className: req.query.className || 'ALL', scope: req.query.scope || 'all' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/todos', (req, res) => {
    try { res.json({ ok: true, todo: createTodo(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/todos/:id', (req, res) => {
    try { res.json({ ok: true, todo: updateTodo(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.delete('/api/todos/:id', (req, res) => {
    try { res.json(deleteTodo(req.params.id, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/notifications', (req, res) => {
    try { res.json({ notifications: listNotifications({ user: req.user }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/notifications/:id/read', (req, res) => {
    try { res.json(markNotificationRead(req.params.id, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/teaching/plans', (req, res) => {
    try { res.json({ plans: listTeachingPlans({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/teaching/plans', (req, res) => {
    try { res.json({ ok: true, plan: createTeachingPlan(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/teaching/plans/:id', (req, res) => {
    try { res.json({ ok: true, plan: updateTeachingPlan(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.delete('/api/teaching/plans/:id', (req, res) => {
    try { res.json(deleteTeachingPlan(req.params.id, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/teaching/preps', (req, res) => {
    try { res.json({ preps: listLessonPreps({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/teaching/preps/generate', async (req, res) => {
    try { res.json({ ok: true, prep: await generateLessonPrep(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/teaching/preps/:id', (req, res) => {
    try { res.json({ ok: true, prep: updateLessonPrep(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/teaching/assignments', (req, res) => {
    try { res.json({ assignments: listAssignments({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/teaching/assignments', (req, res) => {
    try { res.json({ ok: true, assignment: createAssignment(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/teaching/assignments/:id', (req, res) => {
    try { res.json({ ok: true, assignment: updateAssignment(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/teaching/assessments', (req, res) => {
    try { res.json({ assessments: listAssessments({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/teaching/assessments', (req, res) => {
    try { res.json({ ok: true, assessment: createAssessment(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/teaching/assessments/:id', (req, res) => {
    try { res.json({ ok: true, assessment: reviewAndUpdateAssessment(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/resources', (req, res) => {
    try { res.json({ resources: listResources({ user: req.user, q: req.query.q || '', category: req.query.category || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/resources', (req, res) => {
    try { res.json({ ok: true, resource: createResource(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/resources/:id/reuse', (req, res) => {
    try { res.json({ ok: true, result: reuseResourceWithBinding(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.delete('/api/resources/:id', (req, res) => {
    try { res.json(deleteResource(req.params.id, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/attendance', (req, res) => {
    try { res.json(getAttendance({ user: req.user, className: req.query.className || 'ALL', date: req.query.date || undefined, session: req.query.session || '早自习/全日' })); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/attendance', (req, res) => {
    try { res.json({ ok: true, attendance: saveAttendance({ ...(req.body || {}), user: req.user }) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/leaves', (req, res) => {
    try { res.json({ leaves: listLeaves({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/leaves', (req, res) => {
    try { res.json({ ok: true, leave: createLeave(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/leaves/:id', (req, res) => {
    try { res.json({ ok: true, leave: updateLeave(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/activities', (req, res) => {
    try { res.json({ activities: listActivities({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/activities', (req, res) => {
    try { res.json({ ok: true, activity: createActivity(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/activities/:id', (req, res) => {
    try { res.json({ ok: true, activity: updateActivity(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/duties', (req, res) => {
    try { res.json({ duties: listDuties({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/duties', (req, res) => {
    try { res.json({ ok: true, duty: createDuty(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/duties/:id', (req, res) => {
    try { res.json({ ok: true, duty: updateDuty(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/collabs', (req, res) => {
    try { res.json({ collabs: listCollabs({ user: req.user, className: req.query.className || 'ALL' }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/collabs', (req, res) => {
    try { res.json({ ok: true, collab: createCollab(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/collabs/:id', (req, res) => {
    try { res.json({ ok: true, collab: updateCollab(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/students/:uid/growth-notes', (req, res) => {
    try { res.json({ growthNotes: listGrowthNotes({ user: req.user, studentUid: req.params.uid }) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/students/:uid/growth-notes', (req, res) => {
    try { res.json({ ok: true, note: createGrowthNote({ ...(req.body || {}), student_uid: req.params.uid }, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.get('/api/students/:uid/practice-topics', (req, res) => {
    try {
      assertStudentAccess(req.user, req.params.uid, 'READ_PRACTICE_TOPICS');
      const store = getAnalyticsStore();
      const topics = store.studentPracticeTopics?.[req.params.uid] || [];
      res.json({ topics });
    } catch (err) { handleErr(res, err); }
  });
  app.post('/api/students/:uid/practice-topics', (req, res) => {
    try {
      assertStudentAccess(req.user, req.params.uid, 'ADD_PRACTICE_TOPIC');
      const topic = String(req.body?.topic || '').trim().slice(0, 120);
      if (!topic) throw new Error('请输入要巩固的题型或知识点');
      const store = getAnalyticsStore();
      if (!store.studentPracticeTopics || typeof store.studentPracticeTopics !== 'object') store.studentPracticeTopics = {};
      const cur = Array.isArray(store.studentPracticeTopics[req.params.uid]) ? store.studentPracticeTopics[req.params.uid] : [];
      if (!cur.includes(topic)) cur.push(topic);
      store.studentPracticeTopics[req.params.uid] = cur;
      persist();
      res.json({ ok: true, topics: cur });
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/class-weekly-report', (req, res) => {
    try {
      res.json(buildClassWeeklyReport({
        user: req.user,
        className: req.query.className || 'ALL',
        mode: req.query.mode === 'internal' ? 'internal' : 'public',
        examId: req.query.examId || null
      }));
    } catch (err) { handleErr(res, err); }
  });

  // ==================== 6. 考试建档、服务端试卷存储、成绩导入与修正审核 ====================
  app.get('/api/v45/intake/context', (req, res) => {
    try { res.json(getIntakeContext(req.user, req.query.examId || '')); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/v45/intake/save', (req, res) => {
    try { res.json(saveExamIntake(req.body || {}, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/v45/papers', (req, res) => {
    try {
      res.json({
        papers: listExamPapers(
          { examId: req.query.examId || '', className: req.query.className || 'ALL', studentUid: req.query.studentUid || null },
          req.user
        )
      });
    } catch (err) { handleErr(res, err); }
  });
  app.post('/api/v45/papers', uploadPaper.single('file'), (req, res) => {
    try {
      const classes = req.body?.classes ? JSON.parse(req.body.classes) : [];
      const paper = uploadExamPaper(
        {
          file: req.file,
          examId: req.body?.examId || '',
          studentUid: req.body?.studentUid || null,
          subject: req.body?.subject || 'ALL',
          classes
        },
        req.user
      );
      res.status(201).json({ ok: true, paper });
    } catch (err) { handleErr(res, err); }
  });
  app.get('/api/v45/papers/:id/download', (req, res) => {
    try {
      const info = getExamPaperFile(req.params.id, req.user);
      res.setHeader('Content-Type', info.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(info.fileName)}`);
      res.sendFile(info.fullPath);
    } catch (err) { handleErr(res, err); }
  });
  app.delete('/api/v45/papers/:id', (req, res) => {
    try { res.json(deleteExamPaper(req.params.id, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/v4/corrections', (req, res) => {
    try { res.json({ items: listScoreCorrections(req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/v4/corrections', (req, res) => {
    try { res.status(201).json(createScoreCorrection(req.body || {}, req.user)); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/v4/corrections/:id', (req, res) => {
    try { res.json(reviewScoreCorrection(req.params.id, req.body?.decision, req.user)); }
    catch (err) { handleErr(res, err); }
  });
  app.get('/api/v4/corrections/:id/proof', (req, res) => {
    try {
      const info = getCorrectionProofFile(req.params.id, req.user);
      res.setHeader('Content-Type', info.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(info.fileName)}`);
      res.sendFile(info.fullPath);
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/import/template', (_req, res) => {
    try {
      const buf = buildStandardTemplateBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('班镜标准成绩导入模板.xlsx')}`);
      res.send(buf);
    } catch (err) { handleErr(res, err); }
  });
  app.post('/api/import/preview', uploadScore.single('file'), (req, res) => {
    try {
      if (!req.file?.buffer) throw new Error('请上传 .xlsx、.xls 或 .csv 成绩表文件');
      const customMapping = req.body?.customMapping ? JSON.parse(req.body.customMapping) : null;
      const preview = parseScoreFilePreview(req.file.buffer, req.file.originalname, req.body?.sheetName || null, customMapping);
      res.json(preview);
    } catch (err) { handleErr(res, err); }
  });
  app.post('/api/import/commit', (req, res) => {
    try { res.json(commitImportedRows(req.body || {}, req.user)); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/versions', (_req, res) => {
    const store = getAnalyticsStore();
    res.json({ versions: store.dataVersions || [], imports: store.dataImports || [] });
  });
  app.post('/api/versions/:versionId/restore', (req, res) => {
    try { res.json({ ok: true, restored: restoreVersionSnapshot(req.params.versionId, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.put('/api/exams/:examId', (req, res) => {
    try {
      const store = getAnalyticsStore();
      const ex = store.exams.find((e) => e.exam_id === req.params.examId);
      if (!ex) { const err = new Error('未找到该考试'); err.statusCode = 404; throw err; }
      if (typeof req.body?.title === 'string') ex.title = req.body.title.trim();
      if (typeof req.body?.exam_type === 'string') ex.exam_type = req.body.exam_type;
      if (typeof req.body?.include_in_trend === 'boolean') ex.include_in_trend = req.body.include_in_trend;
      if (typeof req.body?.include_in_term_summary === 'boolean') ex.include_in_term_summary = req.body.include_in_term_summary;
      if (typeof req.body?.allow_cross_exam_compare === 'boolean') ex.allow_cross_exam_compare = req.body.allow_cross_exam_compare;
      persist();
      res.json({ ok: true, exam: ex });
    } catch (err) { handleErr(res, err); }
  });
  app.delete('/api/exams/:examId', (req, res) => {
    try {
      const store = getAnalyticsStore();
      const { examId } = req.params;
      store.exams = store.exams.filter((e) => e.exam_id !== examId);
      store.scores = store.scores.filter((s) => s.exam_id !== examId);
      store.questionScores = store.questionScores.filter((q) => q.exam_id !== examId);
      store.communications = store.communications.filter((c) => c.exam_id !== examId);
      appendAuditLog({ user: req.user, action: 'EXAM_DELETE', resource: examId, detail: `删除考试 ${examId}` });
      persist();
      res.json({ ok: true, remainingExams: store.exams.length });
    } catch (err) { handleErr(res, err); }
  });

  // ==================== 7. 学情分析、学生档案、提醒、干预、家校沟通、报告 ====================
  app.get('/api/analysis/class', (req, res) => {
    try {
      const { examId, subject = 'ALL', className = 'ALL', trendFilter = 'ALL' } = req.query;
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_CLASS_ANALYSIS');
      if (subject !== 'ALL') assertSubjectAccess(req.user, subject, 'READ_SUBJECT_ANALYSIS');
      res.json(getClassAnalysis(examId || null, subject, { user: req.user, className, trendFilter }));
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/analysis/multi', (req, res) => {
    try {
      let ids;
      try { ids = JSON.parse(req.query.examIds || '[]'); } catch { throw new Error('考试选择参数格式错误'); }
      if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new Error('考试选择参数格式错误');
      const subject = req.query.subject || 'ALL';
      const className = req.query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_MULTI_ANALYSIS');
      if (subject !== 'ALL') assertSubjectAccess(req.user, subject, 'READ_MULTI_ANALYSIS');
      res.json(getSelectedExamAnalysis(ids, subject, { user: req.user, className }));
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/analysis/compare-classes', (req, res) => {
    try {
      if (!req.user.perms.canCompareClasses) {
        const err = new Error('权限不足：跨班级成绩对比仅限年级组长或学校管理员查看');
        err.statusCode = 403;
        throw err;
      }
      res.json(compareClasses(req.query.examId || null, req.query.subject || 'ALL', req.user));
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/students', (req, res) => {
    try {
      const className = req.query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'LIST_STUDENTS');
      const examId = req.query.examId || getLatestExamId();
      if (examId) {
        return res.json({ students: listStudentsOverview(examId, { user: req.user, className }) });
      }
      const basic = listAllStudentsPii()
        .filter((s) => canAccessClass(req.user, s.class_name) && (className === 'ALL' || s.class_name === className))
        .map((s) => ({ ...s, compositeRate: null, deltaRate: null, alertBadges: [] }));
      res.json({ students: basic });
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/students/:uid', (req, res) => {
    try {
      assertStudentAccess(req.user, req.params.uid, 'READ_STUDENT_PROFILE');
      const prof = getStudentProfile(req.params.uid, req.query.examId || null, req.user);
      if (!prof) { const err = new Error('未找到该学生档案'); err.statusCode = 404; throw err; }
      res.json(prof);
    } catch (err) { handleErr(res, err); }
  });

  app.post('/api/students/:uid/goals', (req, res) => {
    try {
      assertStudentAccess(req.user, req.params.uid, 'CREATE_STAGE_GOAL');
      const store = getAnalyticsStore();
      const targetVal = Number(req.body?.target_value);
      if (!Number.isFinite(targetVal) || targetVal <= 0) throw new Error('请输入有效的目标数值');
      const goal = {
        goal_id: `goal_${Date.now().toString(36)}`,
        student_uid: req.params.uid,
        subject: req.body?.subject || 'ALL',
        baseline_exam_id: req.body?.baseline_exam_id || getLatestExamId() || '',
        baseline_value: Number(req.body?.baseline_value) || 0,
        target_value: targetVal,
        deadline_date: req.body?.deadline_date || '',
        note: String(req.body?.note || '').trim(),
        created_by: req.user.user_id,
        created_at: new Date().toISOString()
      };
      store.stageGoals.unshift(goal);
      persist();
      res.json({ ok: true, goal });
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/alerts', (req, res) => {
    try {
      const className = req.query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_ALERTS');
      res.json(computeAlerts(req.query.examId || null, { user: req.user, className }));
    } catch (err) { handleErr(res, err); }
  });

  app.put('/api/alerts/action', (req, res) => {
    try {
      const { alertKey, alertKeys, status, note, due_date, snooze_until, className = 'ALL' } = req.body || {};
      const keys = Array.isArray(alertKeys) ? alertKeys : (alertKey ? [alertKey] : []);
      if (!keys.length) throw new Error('缺少提醒标识');
      if (className !== 'ALL') assertClassAccess(req.user, className, 'UPDATE_ALERT');
      const exams = [...new Set(keys.map((k) => String(k).split(':')[0]))];
      const allowed = new Set(exams.flatMap((id) => computeAlerts(id, { user: req.user, className }).alerts.map((a) => a.alertKey)));
      if (keys.some((k) => !allowed.has(k))) {
        const err = new Error('提醒已更新或超出当前授权范围，请刷新后重试');
        err.statusCode = 403;
        throw err;
      }
      const todayLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      if (status === 'SNOOZED' && (!/^\d{4}-\d{2}-\d{2}$/.test(snooze_until || '') || snooze_until <= todayLocal)) {
        throw new Error('请选择今天之后的重新提醒日期');
      }
      const store = getAnalyticsStore();
      const validStatus = ['ACTIVE', 'FOLLOWED', 'SNOOZED', 'DISMISSED'].includes(status) ? status : 'ACTIVE';
      keys.forEach((k) => {
        store.alertActions[k] = {
          status: validStatus,
          note: String(note ?? store.alertActions[k]?.note ?? ''),
          due_date: due_date ?? store.alertActions[k]?.due_date ?? '',
          snooze_until: snooze_until ?? store.alertActions[k]?.snooze_until ?? '',
          updated_by: req.user.user_id,
          updated_at: new Date().toISOString()
        };
      });
      persist();
      res.json({ ok: true, updatedCount: keys.length });
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/interventions', (req, res) => {
    try {
      const className = req.query.className || 'ALL';
      if (className !== 'ALL') assertClassAccess(req.user, className, 'READ_INTERVENTIONS');
      const groupsPayload = buildTemporaryGroups(req.query.examId || null, { user: req.user, className });
      const interventions = listInterventionsWithEffect({ user: req.user, className });
      res.json({ ...groupsPayload, interventions });
    } catch (err) { handleErr(res, err); }
  });
  app.post('/api/interventions', (req, res) => {
    try { res.json({ ok: true, intervention: createIntervention(req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });
  app.put('/api/interventions/:id', (req, res) => {
    try { res.json({ ok: true, intervention: updateIntervention(req.params.id, req.body || {}, req.user) }); }
    catch (err) { handleErr(res, err); }
  });

  app.get('/api/comms', (req, res) => {
    try {
      const store = getAnalyticsStore();
      const examId = req.query.examId || getLatestExamId();
      const items = store.communications.filter((c) => (!examId || c.exam_id === examId) && canAccessClass(req.user, c.class_name));
      res.json({ communications: items });
    } catch (err) { handleErr(res, err); }
  });
  app.post('/api/comms/generate', async (req, res) => {
    try { res.json(await generateCommunication({ ...(req.body || {}), user: req.user })); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/comms/manual', (req, res) => {
    try { res.json(createManualCommunication({ ...(req.body || {}), user: req.user })); }
    catch (err) { handleErr(res, err); }
  });
  app.post('/api/comms/batch', async (req, res) => {
    try {
      const items = await batchGenerateClassComms({ ...(req.body || {}), user: req.user });
      res.json({ count: items.length, communications: items });
    } catch (err) { handleErr(res, err); }
  });
  app.put('/api/comms/:commId', (req, res) => {
    try {
      const store = getAnalyticsStore();
      const item = store.communications.find((c) => c.comm_id === req.params.commId);
      if (!item) { const err = new Error('未找到该沟通记录'); err.statusCode = 404; throw err; }
      assertClassAccess(req.user, item.class_name, 'EDIT_COMM');
      if (typeof req.body?.content === 'string') {
        const changed = req.body.content !== item.content;
        item.content = req.body.content;
        item.audit = auditCommunicationText(item.content, { targetStudentUid: item.student_uid, isParentFacing: true });
        if (changed) {
          if (!Array.isArray(item.versions)) item.versions = [];
          item.versions.unshift({ version: item.versions.length + 1, style: `${item.style_label || '教师编辑'}（修订）`, content: item.content, created_at: new Date().toISOString() });
          if (item.approved && req.body.workflow_status === undefined && req.body.approved === undefined) {
            item.approved = false;
            item.workflow_status = '待审核';
          }
        }
      }
      if (typeof req.body?.workflow_status === 'string' && WORKFLOW_STATUSES.includes(req.body.workflow_status)) {
        item.workflow_status = req.body.workflow_status;
        item.approved = ['已审核', '已复制', '已手动发送', '已跟进'].includes(item.workflow_status);
      } else if (typeof req.body?.approved === 'boolean') {
        item.approved = req.body.approved;
        item.workflow_status = req.body.approved ? '已审核' : '待审核';
      }
      if (typeof req.body?.follow_up_date === 'string') item.follow_up_date = req.body.follow_up_date;
      item.updated_by = req.user.display_name;
      item.updated_at = new Date().toISOString();
      persist();
      res.json(item);
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/reports/preview', async (req, res) => {
    try {
      const payload = await buildReportPayload({
        ...req.query,
        showSignature: req.query.showSignature !== 'false',
        hideExactScore: req.query.hideExactScore === 'true',
        user: req.user
      });
      res.json(payload);
    } catch (err) { handleErr(res, err); }
  });
  app.get('/api/reports/export', async (req, res) => {
    try {
      const format = String(req.query.format || 'docx').toLowerCase();
      const payload = await buildReportPayload({
        ...req.query,
        showSignature: req.query.showSignature !== 'false',
        hideExactScore: req.query.hideExactScore === 'true',
        user: req.user
      });
      if (payload.privacyCheck && !payload.privacyCheck.passed) {
        return res.status(400).json({ error: '导出前隐私检查未通过，请修正内容后重试' });
      }
      saveReportVersion(payload, req.user);
      if (format === 'csv') {
        const buf = exportReportToCsv(payload);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(payload.fileName + '.csv')}`);
        return res.send(buf);
      }
      if (format === 'xlsx' || format === 'excel') {
        const buf = exportReportToExcel(payload);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(payload.fileName + '.xlsx')}`);
        return res.send(buf);
      }
      if (format === 'pdf') {
        const buf = await exportReportToPdf(payload);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(payload.fileName + '.pdf')}`);
        return res.send(buf);
      }
      const buf = await exportReportToWord(payload);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(payload.fileName + '.docx')}`);
      res.send(buf);
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/templates', (_req, res) => {
    const store = getAnalyticsStore();
    res.json({ templates: store.templates || [] });
  });
  app.post('/api/templates', (req, res) => {
    try {
      const store = getAnalyticsStore();
      const tpl = {
        template_id: `tpl_${Date.now().toString(36)}`,
        kind: req.body?.kind || 'comm',
        name: String(req.body?.name || '未命名模板').trim(),
        config: req.body?.config || {},
        updated_at: new Date().toISOString()
      };
      store.templates.unshift(tpl);
      persist();
      res.json({ ok: true, template: tpl });
    } catch (err) { handleErr(res, err); }
  });
  app.delete('/api/templates/:id', (req, res) => {
    const store = getAnalyticsStore();
    store.templates = (store.templates || []).filter((t) => t.template_id !== req.params.id);
    persist();
    res.json({ ok: true });
  });

  // ==================== 8. RBAC 用户管理、系统设置与备份恢复 ====================
  app.get('/api/rbac/users', (req, res) => {
    const store = getAnalyticsStore();
    res.json({
      currentUser: req.user,
      users: req.user.perms.canManageUsers ? store.users : store.users.filter((u) => u.user_id === req.user.user_id),
      roles: ROLE_DEFINITIONS,
      auditLogs: req.user.perms.canManageUsers
        ? store.auditLogs.slice(0, 120)
        : store.auditLogs.filter((l) => l.user_id === req.user.user_id).slice(0, 60)
    });
  });

  app.post('/api/rbac/users', (req, res) => {
    try {
      assertAdminAccess(req.user, 'CREATE_USER');
      const created = createUserAccount(req.user, req.body || {});
      res.status(201).json({ ok: true, user: created });
    } catch (err) { handleErr(res, err); }
  });

  app.put('/api/rbac/users/:userId', (req, res) => {
    try {
      assertAdminAccess(req.user, 'UPDATE_USER_RBAC');
      const updated = updateUserAccount(req.user, req.params.userId, req.body || {});
      res.json({ ok: true, user: updated });
    } catch (err) { handleErr(res, err); }
  });

  app.post('/api/rbac/users/:userId/reset-password', (req, res) => {
    try {
      assertAdminAccess(req.user, 'RESET_USER_PASSWORD');
      res.json(resetUserPassword(req.user, req.params.userId, req.body?.newPassword || ''));
    } catch (err) { handleErr(res, err); }
  });

  app.put('/api/settings', (req, res) => {
    try {
      if (!req.user.perms.canEditSettings && !req.user.perms.canManageUsers) {
        const err = new Error('权限不足：当前角色无权修改系统设置');
        err.statusCode = 403;
        throw err;
      }
      const store = getAnalyticsStore();
      if (req.body?.subjectRules) store.settings.subjectRules = { ...store.settings.subjectRules, ...req.body.subjectRules };
      if (req.body?.analysisRules) store.settings.analysisRules = { ...store.settings.analysisRules, ...req.body.analysisRules };
      if (req.body?.alertThresholds) store.settings.alertThresholds = { ...store.settings.alertThresholds, ...req.body.alertThresholds };
      if (req.body?.organization) store.organization = { ...store.organization, ...req.body.organization };
      appendAuditLog({ user: req.user, action: 'SETTINGS_UPDATE', resource: 'settings', detail: '更新学校配置、学科分数线或提醒规则' });
      persist();
      res.json({ ok: true, settings: store.settings, organization: store.organization });
    } catch (err) { handleErr(res, err); }
  });

  app.get('/api/data/backup', (req, res) => {
    try {
      assertAdminAccess(req.user, 'DATA_BACKUP');
      appendAuditLog({ user: req.user, action: 'DATA_BACKUP', resource: 'backup.json', detail: '导出全量业务数据备份' });
      const payload = exportFullBackup();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`classlens-backup-${new Date().toISOString().slice(0, 10)}.json`)}`);
      res.send(JSON.stringify(payload, null, 2));
    } catch (err) { handleErr(res, err); }
  });

  app.post('/api/data/restore', (req, res) => {
    try {
      assertAdminAccess(req.user, 'DATA_RESTORE');
      restoreFromBackupPayload(req.body || {}, req.user);
      res.json({ ok: true });
    } catch (err) { handleErr(res, err); }
  });

  app.post('/api/data/clear', (req, res) => {
    try {
      assertAdminAccess(req.user, 'DATA_CLEAR');
      clearAllData(req.user);
      res.json({ ok: true });
    } catch (err) { handleErr(res, err); }
  });

  // Unknown API 404
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `未找到接口：${req.method} ${req.originalUrl}` });
  });

  // Global error handler
  app.use((err, _req, res, _next) => {
    logger.error('未捕获的服务端异常', { error: err?.message, stack: err?.stack });
    res.status(err?.statusCode || 500).json({ error: err?.message || '服务内部错误，请稍后重试' });
  });

  return app;
}

export function startServer({ port = Number(process.env.PORT) || 3210, host = process.env.HOST || '127.0.0.1' } = {}) {
  const app = createApp();
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      logger.info('班镜 ClassLens 后端服务已启动', { url: `http://${host}:${actualPort}`, port: actualPort });
      resolve({ app, server, port: actualPort, host });
    });
    server.on('error', reject);
  });
}

// Direct CLI execution
const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  startServer()
    .then(({ server }) => {
      const shutdown = (sig) => {
        logger.info(`收到 ${sig} 信号，正在安全关闭服务与数据库`);
        server.close(() => {
          closeDatabase();
          process.exit(0);
        });
        setTimeout(() => {
          closeDatabase();
          process.exit(0);
        }, 4000).unref();
      };
      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((err) => {
      logger.error('服务启动失败', { error: err.message });
      process.exit(1);
    });
}
