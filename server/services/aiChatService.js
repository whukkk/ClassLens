import { getDb } from '../db/database.js';
import { appendAuditLog, getAnalyticsStore } from '../db/store.js';
import { newId } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { getClassAnalysis, getLatestExamId, listAllClasses, listStudentsOverview } from './analyticsEngine.js';
import { listModelProfiles, streamChatCompletion } from './llmService.js';
import { listSchedules, listTodos } from './workbenchService.js';

const SYSTEM_BASE_PROMPT = `你是「班镜 ClassLens」教师工作台的智能教学助手，服务于中国中小学一线教师、班主任与年级教学管理者。
核心工作准则：
1. 根据用户真实提问直接、自然、专业地回答，支持自由问答、教研探讨、教学设计、学情分析与多轮连续追问。
2. 当提供了【当前授权教学数据上下文】时，严格依据其中真实数字作答，绝不编造未给出的成绩、排名或学生信息；若数据中缺少小题或某次考试记录，直接说明数据范围。
3. 严禁输出焦虑化、指责家长或贴标签式评价，不凭分数推断学生智力、态度、心理或家庭状况。
4. 缺考、免考、未交卷不按 0 分统计。
5. 回答结构清晰、简洁务实，可直接供教师教学与沟通参考。`;

// Active AbortControllers keyed by conversationId for real Stop Generation
const activeStreams = new Map();

export function listConversations(user) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.conversation_id) AS message_count,
      (SELECT content FROM ai_messages m WHERE m.conversation_id = c.conversation_id ORDER BY m.created_at DESC LIMIT 1) AS last_preview
    FROM ai_conversations c
    WHERE c.user_id = ?
    ORDER BY c.updated_at DESC
    LIMIT 100
  `).all(user.user_id);

  return rows.map((r) => ({
    conversation_id: r.conversation_id,
    title: r.title,
    class_name: r.class_name,
    exam_id: r.exam_id,
    profile_id: r.profile_id,
    attach_context: !!r.attach_context,
    message_count: Number(r.message_count || 0),
    last_preview: String(r.last_preview || '').slice(0, 60),
    created_at: r.created_at,
    updated_at: r.updated_at
  }));
}

export function createConversation(user, { title = '新对话', className = 'ALL', examId = '', profileId = '', attachContext = true } = {}) {
  const db = getDb();
  const now = new Date().toISOString();
  const conversationId = newId('conv');
  db.prepare(`
    INSERT INTO ai_conversations (conversation_id, user_id, role_code, class_name, exam_id, title, profile_id, attach_context, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    conversationId,
    user.user_id,
    user.role_code || '',
    String(className || 'ALL'),
    String(examId || ''),
    String(title || '新对话').trim().slice(0, 80) || '新对话',
    String(profileId || ''),
    attachContext ? 1 : 0,
    now,
    now
  );
  return getConversation(user, conversationId);
}

export function getConversation(user, conversationId) {
  const db = getDb();
  const conv = db.prepare('SELECT * FROM ai_conversations WHERE conversation_id = ? AND user_id = ?')
    .get(conversationId, user.user_id);
  if (!conv) {
    const err = new Error('未找到该对话会话或无权访问');
    err.statusCode = 404;
    throw err;
  }
  const messages = db.prepare(`
    SELECT message_id, role, content, model_used, provider_name, context_summary, tool_trace_json, token_usage_json, status, error_message, created_at
    FROM ai_messages
    WHERE conversation_id = ?
    ORDER BY created_at ASC, rowid ASC
  `).all(conversationId).map((m) => ({
    message_id: m.message_id,
    role: m.role,
    content: m.content,
    model_used: m.model_used,
    provider_name: m.provider_name,
    context_summary: m.context_summary,
    tool_trace: safeParse(m.tool_trace_json, []),
    token_usage: safeParse(m.token_usage_json, {}),
    status: m.status,
    error_message: m.error_message,
    created_at: m.created_at
  }));

  return {
    conversation_id: conv.conversation_id,
    title: conv.title,
    class_name: conv.class_name,
    exam_id: conv.exam_id,
    profile_id: conv.profile_id,
    attach_context: !!conv.attach_context,
    created_at: conv.created_at,
    updated_at: conv.updated_at,
    messages
  };
}

export function updateConversation(user, conversationId, patch = {}) {
  const db = getDb();
  const conv = db.prepare('SELECT * FROM ai_conversations WHERE conversation_id = ? AND user_id = ?')
    .get(conversationId, user.user_id);
  if (!conv) {
    const err = new Error('未找到该对话会话');
    err.statusCode = 404;
    throw err;
  }
  const title = typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 80) : conv.title;
  const profileId = typeof patch.profile_id === 'string' ? patch.profile_id : conv.profile_id;
  const attachContext = typeof patch.attach_context === 'boolean' ? (patch.attach_context ? 1 : 0) : conv.attach_context;
  db.prepare(`
    UPDATE ai_conversations SET title = ?, profile_id = ?, attach_context = ?, updated_at = ?
    WHERE conversation_id = ?
  `).run(title, profileId, attachContext, new Date().toISOString(), conversationId);
  return getConversation(user, conversationId);
}

export function deleteConversation(user, conversationId) {
  stopConversationStream(conversationId, user.user_id);
  const db = getDb();
  const info = db.prepare('DELETE FROM ai_conversations WHERE conversation_id = ? AND user_id = ?')
    .run(conversationId, user.user_id);
  if (!info.changes) {
    const err = new Error('未找到该对话会话');
    err.statusCode = 404;
    throw err;
  }
  return { ok: true };
}

export function stopConversationStream(conversationId, userId) {
  const entry = activeStreams.get(conversationId);
  if (entry && entry.userId === userId) {
    entry.controller.abort();
    activeStreams.delete(conversationId);
    return { ok: true, stopped: true };
  }
  return { ok: true, stopped: false };
}

function safeParse(str, fb) {
  try { return JSON.parse(str); } catch { return fb; }
}

/**
 * Build concise, RBAC-scoped live school/class/exam context from SQLite
 * so the real LLM can answer data-grounded questions accurately.
 */
function buildTeachingContext(user, className = 'ALL', examId = '') {
  const store = getAnalyticsStore();
  const classes = listAllClasses(user);
  const resolvedExamId = examId || getLatestExamId();
  const summaryParts = [];
  const targetStudentUids = [];

  summaryParts.push(`学校：${store.organization?.name || '未命名学校'}；当前用户：${user.display_name}（${user.role_name}）；授权班级：${classes.length ? classes.join('、') : '暂无班级'}`);

  const todos = listTodos({ user, className }).filter((t) => !['DONE', 'CANCELLED'].includes(t.status)).slice(0, 8);
  if (todos.length) {
    summaryParts.push(`未完成待办(${todos.length}项)：` + todos.map((t) => `${t.title}(${t.class_name}，截止${t.due_date || '未设'})`).join('；'));
  }

  const schedules = listSchedules({ user, className }).slice(0, 8);
  if (schedules.length) {
    summaryParts.push(`近期课表(${schedules.length}节)：` + schedules.map((s) => `${s.day_label || s.day_of_week}第${s.period}节 ${s.class_name} ${s.subject}《${s.topic || '常规课'}》`).join('；'));
  }

  let contextLabel = '工作台基础上下文';

  if (resolvedExamId) {
    try {
      const analysis = getClassAnalysis(resolvedExamId, 'ALL', { user, className });
      if (analysis && !analysis.empty && analysis.overview) {
        const ov = analysis.overview;
        contextLabel = `${analysis.exam.title} · ${analysis.selectedClass === 'ALL' ? '全部授权班级' : analysis.selectedClass}`;
        summaryParts.push(
          `当前考试「${analysis.exam.title}」（${analysis.exam.exam_date}，范围：${analysis.selectedClass}）：实考 ${ov.presentCount} 人，缺考/免考 ${ov.absentCount} 人次，平均得分率 ${ov.avgRate}%，及格率 ${ov.passRate}%，优秀率 ${ov.excellentRate}%，低分率 ${ov.lowRate}%。`
        );
        if (analysis.subjectStats?.length) {
          summaryParts.push(
            '各科统计：' + analysis.subjectStats.map((s) => `${s.subject}(均分${s.avg}/${s.rule.fullScore}，得分率${s.avgRate}%，及格率${s.passRate}%)`).join('；')
          );
        }
        if (analysis.knowledgePoints?.length) {
          summaryParts.push(
            '高频失分知识点：' + analysis.knowledgePoints.slice(0, 5).map((k) => `${k.subject}-${k.knowledgePoint}(失分率${k.lossRate}%)`).join('；')
          );
        }
        const students = listStudentsOverview(resolvedExamId, { user, className });
        students.forEach((s) => targetStudentUids.push(s.student_uid));
        if (students.length) {
          const compactStudents = students.slice(0, 45).map((s) => {
            const deltaTxt = s.deltaRate !== null ? `,较上次${s.deltaRate >= 0 ? '+' : ''}${s.deltaRate}%` : '';
            return `${s.real_name}(${s.class_name},综合${s.compositeRate ?? '缺考'}%${deltaTxt})`;
          });
          summaryParts.push(`授权学生列表(${students.length}人)：${compactStudents.join('、')}`);
        }
      }
    } catch {
      // Ignore if class/exam scope has no records yet
    }
  }

  return {
    contextText: summaryParts.join('\n'),
    contextLabel,
    targetStudentUids
  };
}

/**
 * Streams a real multi-turn LLM response via SSE (`res`).
 */
export async function streamConversationMessage({
  user,
  conversationId,
  content,
  profileId = '',
  className = 'ALL',
  examId = '',
  attachContext = true,
  res,
  req
}) {
  const question = String(content || '').trim();
  if (!question) {
    res.status(400).json({ error: '请输入要提问的内容' });
    return;
  }

  const db = getDb();
  const conv = db.prepare('SELECT * FROM ai_conversations WHERE conversation_id = ? AND user_id = ?')
    .get(conversationId, user.user_id);
  if (!conv) {
    res.status(404).json({ error: '未找到该对话会话' });
    return;
  }

  // Stop any prior stream on this same conversation
  stopConversationStream(conversationId, user.user_id);

  // Set SSE headers immediately
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event, data) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Persist user message immediately so conversation history never loses user input
  const now = new Date().toISOString();
  const userMsgId = newId('msg');
  const assistantMsgId = newId('msg');
  const effectiveProfileId = profileId || conv.profile_id || '';
  const effectiveClass = className || conv.class_name || 'ALL';
  const effectiveExam = examId || conv.exam_id || '';
  const shouldAttachContext = attachContext !== false;

  db.prepare(`
    INSERT INTO ai_messages (message_id, conversation_id, role, content, status, created_at)
    VALUES (?, ?, 'user', ?, 'completed', ?)
  `).run(userMsgId, conversationId, question, now);

  // Auto-title conversation on first user message
  const msgCount = db.prepare("SELECT COUNT(*) AS cnt FROM ai_messages WHERE conversation_id = ? AND role = 'user'").get(conversationId)?.cnt || 0;
  let nextTitle = conv.title;
  if (msgCount === 1 && (!conv.title || conv.title === '新对话')) {
    nextTitle = question.replace(/\s+/g, ' ').slice(0, 28) + (question.length > 28 ? '…' : '');
  }
  db.prepare(`
    UPDATE ai_conversations SET title = ?, class_name = ?, exam_id = ?, profile_id = ?, attach_context = ?, updated_at = ?
    WHERE conversation_id = ?
  `).run(nextTitle, effectiveClass, effectiveExam, effectiveProfileId, shouldAttachContext ? 1 : 0, now, conversationId);

  // Load recent multi-turn conversation history (excluding failed empty error bubbles)
  const historyRows = db.prepare(`
    SELECT role, content
    FROM ai_messages
    WHERE conversation_id = ? AND status IN ('completed', 'stopped') AND content != ''
    ORDER BY created_at ASC, rowid ASC
  `).all(conversationId);
  const recentHistory = historyRows.slice(-24);

  // Build live RBAC-scoped context
  let systemPrompt = SYSTEM_BASE_PROMPT;
  let contextLabel = '纯对话模式（未附加班级成绩数据）';
  let targetStudentUids = [];
  if (shouldAttachContext) {
    const ctx = buildTeachingContext(user, effectiveClass, effectiveExam);
    contextLabel = ctx.contextLabel;
    targetStudentUids = ctx.targetStudentUids;
    systemPrompt = `${SYSTEM_BASE_PROMPT}\n\n【当前授权教学数据上下文（若涉及学生姓名已按隐私规则处理）】\n${ctx.contextText}`;
  }

  const messagesForLlm = [
    { role: 'system', content: systemPrompt },
    ...recentHistory.map((m) => ({ role: m.role, content: m.content }))
  ];

  // Create placeholder assistant message
  const assistantStartAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO ai_messages (message_id, conversation_id, role, content, context_summary, status, created_at)
    VALUES (?, ?, 'assistant', '', ?, 'streaming', ?)
  `).run(assistantMsgId, conversationId, contextLabel, assistantStartAt);

  sendEvent('start', {
    conversation_id: conversationId,
    title: nextTitle,
    user_message_id: userMsgId,
    assistant_message_id: assistantMsgId,
    context_summary: contextLabel
  });

  const controller = new AbortController();
  activeStreams.set(conversationId, { userId: user.user_id, controller });

  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on('close', onClose);

  try {
    const result = await streamChatCompletion({
      profileId: effectiveProfileId || null,
      messages: messagesForLlm,
      targetStudentUids: targetStudentUids.length ? targetStudentUids : null,
      signal: controller.signal,
      onDelta: (chunk) => {
        sendEvent('delta', { content: chunk });
      }
    });

    const finishedAt = new Date().toISOString();
    const trace = [{
      tool: shouldAttachContext ? 'authorized_teaching_context' : 'direct_llm_chat',
      summary: `${contextLabel}${result.desensitized && result.replacedCount ? `（已脱敏 ${result.replacedCount} 处学生身份信息）` : ''}`
    }];

    db.prepare(`
      UPDATE ai_messages
      SET content = ?, model_used = ?, provider_name = ?, tool_trace_json = ?, token_usage_json = ?, status = 'completed', error_message = ''
      WHERE message_id = ?
    `).run(
      result.text,
      result.model || '',
      result.providerName || '',
      JSON.stringify(trace),
      JSON.stringify(result.usage || {}),
      assistantMsgId
    );
    db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE conversation_id = ?').run(finishedAt, conversationId);

    appendAuditLog({
      user,
      action: 'AI_CHAT_COMPLETE',
      resource: conversationId,
      detail: `模型 ${result.model} 完成流式回复（上下文轮次 ${recentHistory.length}，脱敏替换 ${result.replacedCount} 处）`
    });

    sendEvent('done', {
      conversation_id: conversationId,
      title: nextTitle,
      message_id: assistantMsgId,
      model_used: result.model,
      provider_name: result.providerName,
      desensitized: result.desensitized,
      replaced_count: result.replacedCount,
      context_summary: contextLabel,
      status: 'completed'
    });
  } catch (err) {
    const finishedAt = new Date().toISOString();
    if (err?.code === 'ABORTED' || err?.name === 'AbortError') {
      const partial = String(err?.partialText || '');
      db.prepare(`
        UPDATE ai_messages
        SET content = ?, model_used = ?, provider_name = ?, status = 'stopped', error_message = ''
        WHERE message_id = ?
      `).run(partial, err?.model || '', err?.providerName || '', assistantMsgId);
      db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE conversation_id = ?').run(finishedAt, conversationId);

      sendEvent('done', {
        conversation_id: conversationId,
        title: nextTitle,
        message_id: assistantMsgId,
        status: 'stopped',
        content: partial
      });
    } else {
      const errMsg = err?.message || '模型调用失败，请检查模型配置或网络连接';
      logger.warn('AI 流式对话失败', { conversationId, code: err?.code, error: errMsg });
      db.prepare(`
        UPDATE ai_messages
        SET status = 'error', error_message = ?
        WHERE message_id = ?
      `).run(errMsg, assistantMsgId);
      db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE conversation_id = ?').run(finishedAt, conversationId);

      sendEvent('error', {
        conversation_id: conversationId,
        message_id: assistantMsgId,
        code: err?.code || 'LLM_ERROR',
        error: errMsg,
        needsConfig: err?.code === 'LLM_NOT_CONFIGURED' || err?.code === 'LLM_KEY_MISSING'
      });
    }
  } finally {
    res.off('close', onClose);
    activeStreams.delete(conversationId);
    if (!res.writableEnded) res.end();
  }
}

export function getAiOverview(user) {
  return {
    profiles: listModelProfiles(),
    conversations: listConversations(user)
  };
}
