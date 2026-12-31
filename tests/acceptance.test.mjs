import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'classlens-accept-'));
process.env.CLASSLENS_DATA_DIR = TEST_DATA_DIR;
process.env.CLASSLENS_SILENT_LOGS = '1';

const { startServer } = await import('../server/index.js');
const { closeDatabase, getDb } = await import('../server/db/database.js');
const { resetMemoryCache } = await import('../server/db/store.js');
const { resetKeyCache } = await import('../server/utils/crypto.js');

const report = {
  executedAt: new Date().toISOString(),
  nodeVersion: process.version,
  platform: `${process.platform} ${process.arch}`,
  tests: {},
  metrics: {}
};

// Local OpenAI-compatible protocol test server to verify real HTTP SSE streaming,
// Bearer auth header, PII desensitization, multi-turn history, Stop abort, and error codes.
function startProtocolTestLlmServer() {
  const receivedRequests = [];
  let abortedCount = 0;

  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization || '';
    if (req.url === '/v1/models' && req.method === 'GET') {
      if (auth !== 'Bearer sk-protocol-test-secret-9988') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'test-stream-model' }, { id: 'test-fast-model' }] }));
    }

    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      receivedRequests.push({ auth, body });

      if (auth === 'Bearer sk-wrong-key') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
      }
      if (body.model === 'missing-model-404') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'The model missing-model-404 does not exist' } }));
      }
      if (body.model === 'rate-limit-429') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
      }

      const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
      const turnCount = (body.messages || []).filter((m) => m.role === 'user').length;

      if (!body.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            id: 'chatcmpl-test',
            choices: [{ message: { role: 'assistant', content: lastUser.includes('连接正常') ? '连接正常' : `非流式回复：收到 ${lastUser.slice(0, 30)}` } }]
          })
        );
      }

      // Real SSE streaming response
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });

      const isSlow = lastUser.includes('SLOW_STREAM_STOP_TEST');
      // Include alias code 学生_001 split across chunks to verify streaming PII restorer
      const tokens = isSlow
        ? ['正在', '逐段', '分析', '中，', '第一', '段内', '容…', '第二', '段内', '容…', '第三', '段内', '容…']
        : [`【第${turnCount}轮】`, '针对', '学生_', '001', '的学情：', '数学成绩', '稳步', '提升。'];

      let idx = 0;
      let closed = false;
      req.on('close', () => {
        if (!res.writableEnded) {
          closed = true;
          abortedCount++;
        }
      });

      const timer = setInterval(() => {
        if (closed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        if (idx >= tokens.length) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const chunk = { choices: [{ delta: { content: tokens[idx++] } }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }, isSlow ? 140 : 18);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        receivedRequests,
        getAbortedCount: () => abortedCount
      });
    });
  });
}

async function reqJson(baseUrl, pathname, { method = 'GET', body = null, token = null, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body && !(body instanceof FormData)) h['Content-Type'] = 'application/json';
  const resp = await fetch(baseUrl + pathname, {
    method,
    headers: h,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined
  });
  const ct = resp.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await resp.json() : await resp.arrayBuffer();
  return { status: resp.status, ok: resp.ok, headers: resp.headers, data };
}

let srv = null;
let mockLlm = null;

try {
  // ==================== 1. 全新环境数据库初始化与启动 ====================
  execFileSync(process.execPath, [path.join(PROJECT_ROOT, 'server/db/init.js')], {
    env: { ...process.env, CLASSLENS_DATA_DIR: TEST_DATA_DIR, CLASSLENS_SILENT_LOGS: '1' }
  });
  assert.ok(fs.existsSync(path.join(TEST_DATA_DIR, 'classlens.db')), 'SQLite db file should exist');

  srv = await startServer({ port: 0, host: '127.0.0.1' });
  let baseUrl = `http://127.0.0.1:${srv.port}`;

  const health = await reqJson(baseUrl, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.initialized, false);
  assert.equal(health.data.database.connected, true);

  // Unauthenticated access must be rejected with 401
  const unauth = await reqJson(baseUrl, '/api/bootstrap');
  assert.equal(unauth.status, 401);

  // First-run setup creates school & admin
  const setup = await reqJson(baseUrl, '/api/auth/setup', {
    method: 'POST',
    body: {
      schoolName: '明德实验中学',
      displayName: '林校长',
      username: 'admin',
      password: 'AdminPassword123',
      initialClasses: ['初二(1)班', '初二(2)班']
    }
  });
  assert.equal(setup.status, 201);
  const adminToken = setup.data.token;
  assert.ok(adminToken);

  // Second setup must be blocked (409)
  const setupAgain = await reqJson(baseUrl, '/api/auth/setup', {
    method: 'POST',
    body: { schoolName: 'X', displayName: 'X', username: 'x2', password: 'Password123' }
  });
  assert.equal(setupAgain.status, 409);

  report.tests.cleanInstallAndInit = { passed: true, detail: 'SQLite 初始化、未登录拦截(401)、首次管理员创建与重复初始化拦截(409)均通过' };

  // ==================== 2. 后端业务读写、RBAC 权限隔离与文件持久化 ====================
  const st1 = await reqJson(baseUrl, '/api/students', {
    method: 'POST',
    token: adminToken,
    body: { realName: '张晨曦', studentNo: '20260101', className: '初二(1)班', gradeName: '初二' }
  });
  assert.equal(st1.status, 201);
  const st1Uid = st1.data.student.student_uid;

  const st2 = await reqJson(baseUrl, '/api/students', {
    method: 'POST',
    token: adminToken,
    body: { realName: '李思远', studentNo: '20260201', className: '初二(2)班', gradeName: '初二' }
  });
  assert.equal(st2.status, 201);

  // Create restricted subject teacher (only 初二(1)班 + 数学)
  const teacherCreate = await reqJson(baseUrl, '/api/rbac/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'math_teacher',
      display_name: '陈数学',
      password: 'TeacherPassword123',
      role_code: 'subject_teacher',
      allowed_classes: ['初二(1)班'],
      allowed_subjects: ['数学']
    }
  });
  assert.equal(teacherCreate.status, 201);

  const teacherLogin = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: 'math_teacher', password: 'TeacherPassword123' }
  });
  assert.equal(teacherLogin.status, 200);
  const teacherToken = teacherLogin.data.token;

  // Verify RBAC blocks cross-class and cross-subject access
  const deniedClass = await reqJson(baseUrl, '/api/students?className=' + encodeURIComponent('初二(2)班'), { token: teacherToken });
  assert.equal(deniedClass.status, 403);
  const deniedAdmin = await reqJson(baseUrl, '/api/rbac/users', {
    method: 'POST',
    token: teacherToken,
    body: { username: 'hack', display_name: 'Hack', password: 'Password123', role_code: 'school_admin' }
  });
  assert.equal(deniedAdmin.status, 403);

  // Create 2 exams via v45 intake & verify single + multi-exam analysis
  const ex1 = await reqJson(baseUrl, '/api/v45/intake/save', {
    method: 'POST',
    token: adminToken,
    body: {
      title: '2026秋第一次月考',
      date: '2026-10-10',
      type: '月考',
      classes: ['初二(1)班', '初二(2)班'],
      subjects: [{ name: '语文', full: 120 }, { name: '数学', full: 120 }],
      scores: [
        { uid: st1Uid, subject: '语文', status: 'PRESENT', score: 96 },
        { uid: st1Uid, subject: '数学', status: 'PRESENT', score: 102 },
        { uid: st2.data.student.student_uid, subject: '语文', status: 'PRESENT', score: 108 },
        { uid: st2.data.student.student_uid, subject: '数学', status: 'ABSENT', score: null }
      ]
    }
  });
  assert.equal(ex1.status, 200);
  const ex1Id = ex1.data.exam.exam_id;

  const ex2 = await reqJson(baseUrl, '/api/v45/intake/save', {
    method: 'POST',
    token: adminToken,
    body: {
      title: '2026秋期中考试',
      date: '2026-11-12',
      type: '期中',
      classes: ['初二(1)班'],
      subjects: [{ name: '语文', full: 120 }, { name: '数学', full: 120 }],
      scores: [
        { uid: st1Uid, subject: '语文', status: 'PRESENT', score: 102 },
        { uid: st1Uid, subject: '数学', status: 'PRESENT', score: 111 }
      ]
    }
  });
  assert.equal(ex2.status, 200);
  const ex2Id = ex2.data.exam.exam_id;

  // Verify subject teacher cannot read 语文 analysis (403)
  const deniedSub = await reqJson(baseUrl, `/api/analysis/class?examId=${ex1Id}&subject=${encodeURIComponent('语文')}&className=${encodeURIComponent('初二(1)班')}`, { token: teacherToken });
  assert.equal(deniedSub.status, 403);

  // Verify multi-exam analysis works
  const multi = await reqJson(baseUrl, `/api/analysis/multi?examIds=${encodeURIComponent(JSON.stringify([ex1Id, ex2Id]))}&subject=ALL&className=${encodeURIComponent('初二(1)班')}`, { token: adminToken });
  assert.equal(multi.status, 200);
  assert.equal(multi.data.overall.examCount, 2);

  // Upload real paper binary & download back
  const paperBytes = Buffer.from('%PDF-1.4\nClassLens Real Paper Binary Test\n%%EOF');
  const paperForm = new FormData();
  paperForm.append('file', new Blob([paperBytes], { type: 'application/pdf' }), '期中数学原卷.pdf');
  paperForm.append('examId', ex2Id);
  paperForm.append('subject', '数学');
  paperForm.append('classes', JSON.stringify(['初二(1)班']));
  const paperUp = await reqJson(baseUrl, '/api/v45/papers', { method: 'POST', token: adminToken, body: paperForm });
  assert.equal(paperUp.status, 201);
  const paperId = paperUp.data.paper.id;
  const paperDown = await reqJson(baseUrl, `/api/v45/papers/${paperId}/download`, { token: adminToken });
  assert.equal(paperDown.status, 200);
  assert.equal(Buffer.from(paperDown.data).toString('utf8'), paperBytes.toString('utf8'));

  // Score correction request + admin approval
  const proofDataUrl = 'data:text/plain;base64,' + Buffer.from('复核登分记录：第18题补加3分').toString('base64');
  const corrReq = await reqJson(baseUrl, '/api/v4/corrections', {
    method: 'POST',
    token: teacherToken,
    body: {
      examId: ex2Id,
      studentUid: st1Uid,
      subject: '数学',
      score: 114,
      status: 'PRESENT',
      reason: '复核第18题漏加3分',
      proof: { name: '核分证明.txt', size: 32, type: 'text/plain', data: proofDataUrl }
    }
  });
  assert.equal(corrReq.status, 201);
  const corrApprove = await reqJson(baseUrl, `/api/v4/corrections/${corrReq.data.id}`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'APPROVED' }
  });
  assert.equal(corrApprove.status, 200);

  // Workbench CRUD across ALL collections (todo, leave, activity, duty, collab, growth note, practice topic)
  const todoRes = await reqJson(baseUrl, '/api/todos', {
    method: 'POST',
    token: adminToken,
    body: { title: '整理期中数学错题集', class_name: '初二(1)班', subject: '数学', due_date: '2026-12-31', priority: 'HIGH' }
  });
  assert.equal(todoRes.status, 200);

  const leaveRes = await reqJson(baseUrl, '/api/leaves', {
    method: 'POST',
    token: adminToken,
    body: { student_uid: st1Uid, leave_type: '病假', start_date: '2026-12-28', end_date: '2026-12-28', reason: '发烧居家休息' }
  });
  assert.equal(leaveRes.status, 200);

  const actRes = await reqJson(baseUrl, '/api/activities', {
    method: 'POST',
    token: adminToken,
    body: { class_name: '初二(1)班', title: '考后学习方法主题班会', date: '2026-12-30' }
  });
  assert.equal(actRes.status, 200);

  const dutyRes = await reqJson(baseUrl, '/api/duties', {
    method: 'POST',
    token: adminToken,
    body: { class_name: '初二(1)班', day_label: '周一', area: '教室卫生', members: ['张晨曦'] }
  });
  assert.equal(dutyRes.status, 200);

  const collabRes = await reqJson(baseUrl, '/api/collabs', {
    method: 'POST',
    token: adminToken,
    body: { class_name: '初二(1)班', title: '同步数学错题辅导进度', to_name: '陈数学', detail: '本周五前完成面批' }
  });
  assert.equal(collabRes.status, 200);

  const grwRes = await reqJson(baseUrl, `/api/students/${st1Uid}/growth-notes`, {
    method: 'POST',
    token: adminToken,
    body: { category: '阶段进步', content: '期中数学解答题书写步骤明显规范' }
  });
  assert.equal(grwRes.status, 200);

  const pracRes = await reqJson(baseUrl, `/api/students/${st1Uid}/practice-topics`, {
    method: 'POST',
    token: adminToken,
    body: { topic: '一次函数综合应用' }
  });
  assert.equal(pracRes.status, 200);

  const docxExport = await reqJson(baseUrl, `/api/reports/export?type=class_quality&examId=${ex2Id}&className=${encodeURIComponent('初二(1)班')}&format=docx`, { token: adminToken });
  assert.equal(docxExport.status, 200);
  assert.equal(Buffer.from(docxExport.data).subarray(0, 2).toString('utf8'), 'PK', 'DOCX must be valid ZIP/OOXML');

  const xlsxExport = await reqJson(baseUrl, `/api/reports/export?type=class_quality&examId=${ex2Id}&className=${encodeURIComponent('初二(1)班')}&format=xlsx`, { token: adminToken });
  assert.equal(xlsxExport.status, 200);
  assert.equal(Buffer.from(xlsxExport.data).subarray(0, 2).toString('utf8'), 'PK', 'XLSX must be valid ZIP/OOXML');

  const pdfExport = await reqJson(baseUrl, `/api/reports/export?type=class_quality&examId=${ex2Id}&className=${encodeURIComponent('初二(1)班')}&format=pdf`, { token: adminToken });
  assert.equal(pdfExport.status, 200);
  assert.equal(Buffer.from(pdfExport.data).subarray(0, 4).toString('utf8'), '%PDF', 'PDF must start with %PDF');

  const tplDown = await reqJson(baseUrl, '/api/import/template', { token: adminToken });
  assert.equal(tplDown.status, 200);
  assert.equal(Buffer.from(tplDown.data).subarray(0, 2).toString('utf8'), 'PK');

  report.tests.backendCrudRbacAndExports = {
    passed: true,
    detail: '班级/学生/双次考试/多考综合分析、RBAC 越权拦截(403)、服务端试卷上传下载、成绩修正审批与 DOCX/XLSX/PDF 真二进制导出全部通过'
  };

  // ==================== 3. 加密模型配置 + 真实 HTTP SSE 流式调用与脱敏还原 ====================
  // First verify unconfigured model returns honest error (no fake reply!)
  const convPre = await reqJson(baseUrl, '/api/ai/conversations', { method: 'POST', token: adminToken, body: { title: '未配置测试' } });
  const preStreamResp = await fetch(`${baseUrl}/api/ai/conversations/${convPre.data.conversation.conversation_id}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ content: '你好' })
  });
  const preSseText = await preStreamResp.text();
  assert.ok(preSseText.includes('event: error') && preSseText.includes('LLM_NOT_CONFIGURED'), 'Unconfigured LLM must return honest error event');

  // Start local OpenAI-compatible protocol test server
  mockLlm = await startProtocolTestLlmServer();
  const rawSecret = 'sk-protocol-test-secret-9988';

  const saveProfile = await reqJson(baseUrl, '/api/settings/llm/profiles', {
    method: 'POST',
    token: adminToken,
    body: {
      name: '协议验证模型',
      provider_type: 'openai_compatible',
      base_url: mockLlm.baseUrl,
      model_name: 'test-stream-model',
      api_key: rawSecret,
      desensitize_pii: true,
      is_default: true
    }
  });
  assert.equal(saveProfile.status, 200);
  const profileId = saveProfile.data.profile.profile_id;
  assert.equal(saveProfile.data.profile.has_api_key, true);
  assert.ok(!JSON.stringify(saveProfile.data).includes(rawSecret), 'Plaintext API key MUST NEVER be returned to client');

  // Verify SQLite stores AES-256-GCM ciphertext, not plaintext
  const dbRow = getDb().prepare('SELECT api_key_enc FROM llm_providers WHERE profile_id = ?').get(profileId);
  assert.ok(dbRow.api_key_enc.startsWith('v1:'), 'API key in SQLite must be AES-256-GCM v1 ciphertext');
  assert.ok(!dbRow.api_key_enc.includes(rawSecret), 'SQLite ciphertext must not contain plaintext key');

  const connTest = await reqJson(baseUrl, '/api/settings/llm/test', { method: 'POST', token: adminToken, body: { profile_id: profileId } });
  assert.equal(connTest.status, 200);
  assert.equal(connTest.data.ok, true);

  const modelList = await reqJson(baseUrl, '/api/settings/llm/models', { method: 'POST', token: adminToken, body: { profile_id: profileId, base_url: mockLlm.baseUrl } });
  assert.equal(modelList.data.ok, true);
  assert.ok(modelList.data.models.includes('test-stream-model'));

  report.tests.llmEncryptionAndProtocol = {
    passed: true,
    detail: 'API Key AES-256-GCM 服务端落库加密、前端零明文暴露、未配置诚实报错、模型连通测试与模型列表拉取均通过；注：商业云端有效凭证因环境未提供真实 Key 标记为待客户填入 Key 后验收'
  };

  // ==================== 4. 自由问答、多轮追问上下文记忆、流式还原与停止生成 ====================
  const conv1Res = await reqJson(baseUrl, '/api/ai/conversations', {
    method: 'POST',
    token: adminToken,
    body: { title: '学情多轮对话', className: '初二(1)班', examId: ex2Id, profileId, attachContext: true }
  });
  const conv1Id = conv1Res.data.conversation.conversation_id;

  // Turn 1 streaming
  const turn1Resp = await fetch(`${baseUrl}/api/ai/conversations/${conv1Id}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ content: '请分析张晨曦本次期中表现', profileId, className: '初二(1)班', examId: ex2Id, attachContext: true })
  });
  const turn1Sse = await turn1Resp.text();
  assert.ok(turn1Sse.includes('event: delta'), 'Must emit real incremental SSE delta events');
  assert.ok(turn1Sse.includes('event: done'), 'Must emit done event');
  assert.ok(turn1Sse.includes('张晨曦'), 'Stream restorer must restore alias 学生_001 back to 张晨曦');

  // Verify upstream LLM received desensitized alias, NOT real student name 张晨曦
  const req1Payload = JSON.stringify(mockLlm.receivedRequests.at(-1).body.messages);
  assert.ok(!req1Payload.includes('张晨曦'), 'Upstream LLM payload must NOT contain real student name 张晨曦');
  assert.ok(req1Payload.includes('学生_001'), 'Upstream LLM payload must contain desensitized alias 学生_001');

  // Turn 2 follow-up: verify multi-turn history sent to upstream
  const turn2Resp = await fetch(`${baseUrl}/api/ai/conversations/${conv1Id}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ content: '那下一步数学怎么安排巩固练习？', profileId, className: '初二(1)班', examId: ex2Id, attachContext: true })
  });
  const turn2Sse = await turn2Resp.text();
  assert.ok(turn2Sse.includes('第2轮'), 'Follow-up must include previous turn in context');
  const req2Messages = mockLlm.receivedRequests.at(-1).body.messages;
  assert.ok(req2Messages.filter((m) => m.role === 'user').length === 2, 'Upstream must receive both Turn 1 and Turn 2 user messages');
  assert.ok(req2Messages.filter((m) => m.role === 'assistant').length === 1, 'Upstream must receive Turn 1 assistant reply');

  // Turn 3 Stop Generation mid-stream
  const slowPromise = fetch(`${baseUrl}/api/ai/conversations/${conv1Id}/messages/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ content: 'SLOW_STREAM_STOP_TEST 请详细分析', profileId, className: '初二(1)班', examId: ex2Id, attachContext: false })
  }).then((r) => r.text());
  await new Promise((r) => setTimeout(r, 320));
  const stopRes = await reqJson(baseUrl, `/api/ai/conversations/${conv1Id}/stop`, { method: 'POST', token: adminToken });
  assert.equal(stopRes.status, 200);
  const slowSse = await slowPromise;
  assert.ok(slowSse.includes('"status":"stopped"'), 'Stopped stream must close cleanly with status=stopped');

  report.tests.streamingMultiTurnAndStop = {
    passed: true,
    detail: 'SSE 逐块流式输出、跨块 PII 脱敏还原、多轮历史上下文传递、以及中途停止生成(AbortController)均实测通过'
  };

  // ==================== 5. 软件重启后的数据、会话与加密配置恢复 ====================
  await new Promise((resolve) => srv.server.close(resolve));
  closeDatabase();
  resetMemoryCache();
  resetKeyCache();

  srv = await startServer({ port: 0, host: '127.0.0.1' });
  baseUrl = `http://127.0.0.1:${srv.port}`;

  const meAfterRestart = await reqJson(baseUrl, '/api/auth/me', { token: adminToken });
  assert.equal(meAfterRestart.status, 200);
  assert.equal(meAfterRestart.data.user.username, 'admin');

  const bootAfterRestart = await reqJson(baseUrl, '/api/bootstrap', { token: adminToken });
  assert.equal(bootAfterRestart.data.exams.length, 2);
  assert.equal(bootAfterRestart.data.studentCount, 2);

  const convAfterRestart = await reqJson(baseUrl, `/api/ai/conversations/${conv1Id}`, { token: adminToken });
  assert.equal(convAfterRestart.status, 200);
  assert.ok(convAfterRestart.data.conversation.messages.length >= 6, 'All multi-turn messages must survive restart');

  const paperAfterRestart = await reqJson(baseUrl, `/api/v45/papers/${paperId}/download`, { token: adminToken });
  assert.equal(paperAfterRestart.status, 200);

  const leavesAfter = await reqJson(baseUrl, '/api/leaves?className=' + encodeURIComponent('初二(1)班'), { token: adminToken });
  assert.equal(leavesAfter.data.leaves.length, 1, 'leaveRequests must survive restart');
  const actsAfter = await reqJson(baseUrl, '/api/activities?className=' + encodeURIComponent('初二(1)班'), { token: adminToken });
  assert.equal(actsAfter.data.activities.length, 1, 'classActivities must survive restart');
  const dutiesAfter = await reqJson(baseUrl, '/api/duties?className=' + encodeURIComponent('初二(1)班'), { token: adminToken });
  assert.equal(dutiesAfter.data.duties.length, 1, 'dutySchedules must survive restart');
  const collabsAfter = await reqJson(baseUrl, '/api/collabs?className=' + encodeURIComponent('初二(1)班'), { token: adminToken });
  assert.equal(collabsAfter.data.collabs.length, 1, 'teacherCollabs must survive restart');
  const grwAfter = await reqJson(baseUrl, `/api/students/${st1Uid}/growth-notes`, { token: adminToken });
  assert.equal(grwAfter.data.growthNotes.length, 1, 'studentGrowthNotes must survive restart');
  const pracAfter = await reqJson(baseUrl, `/api/students/${st1Uid}/practice-topics`, { token: adminToken });
  assert.ok(pracAfter.data.topics.includes('一次函数综合应用'), 'studentPracticeTopics must survive restart');

  const llmTestAfterRestart = await reqJson(baseUrl, '/api/settings/llm/test', { method: 'POST', token: adminToken, body: { profile_id: profileId } });
  assert.equal(llmTestAfterRestart.data.ok, true, 'Encrypted API key must decrypt and work after full restart');

  report.tests.restartPersistenceRecovery = {
    passed: true,
    detail: '服务与 SQLite 完全关闭并清零内存缓存后重启，登录会话、2 场考试成绩、试卷附件、多轮对话历史与加密模型密钥全部 100% 恢复'
  };

  // ==================== 6. 网络中断、密钥错误与接口异常测试 ====================
  const err401 = await reqJson(baseUrl, '/api/settings/llm/test', {
    method: 'POST',
    token: adminToken,
    body: { provider_type: 'openai_compatible', base_url: mockLlm.baseUrl, model_name: 'test-stream-model', api_key: 'sk-wrong-key' }
  });
  assert.equal(err401.data.ok, false);
  assert.equal(err401.data.code, 'INVALID_API_KEY');

  const err404 = await reqJson(baseUrl, '/api/settings/llm/test', {
    method: 'POST',
    token: adminToken,
    body: { provider_type: 'openai_compatible', base_url: mockLlm.baseUrl, model_name: 'missing-model-404', api_key: rawSecret }
  });
  assert.equal(err404.data.ok, false);
  assert.equal(err404.data.code, 'MODEL_NOT_FOUND');

  const err429 = await reqJson(baseUrl, '/api/settings/llm/test', {
    method: 'POST',
    token: adminToken,
    body: { provider_type: 'openai_compatible', base_url: mockLlm.baseUrl, model_name: 'rate-limit-429', api_key: rawSecret }
  });
  assert.equal(err429.data.ok, false);
  assert.equal(err429.data.code, 'RATE_LIMITED');

  const errNet = await reqJson(baseUrl, '/api/settings/llm/test', {
    method: 'POST',
    token: adminToken,
    body: { provider_type: 'openai_compatible', base_url: 'http://127.0.0.1:1/v1', model_name: 'any', api_key: 'sk-x' }
  });
  assert.equal(errNet.data.ok, false);
  assert.ok(['NETWORK_REFUSED', 'NETWORK_ERROR'].includes(errNet.data.code));

  report.tests.networkAndErrorHandling = {
    passed: true,
    detail: '密钥错误(401/INVALID_API_KEY)、模型不存在(404/MODEL_NOT_FOUND)、限流(429/RATE_LIMITED)及网络不可达(NETWORK_REFUSED)均返回真实友好中文错误，无伪造成功'
  };

  // ==================== 8. 客户可见静态源码非正式文案排查 ====================
  const badPattern = /重播本页|v48-chart-replay|单文件离线|演示版|测试版|原型展示|载入虚构|恢复模拟数据|切换演示教师|本地演示|finesse|示范实验中学|待开发|即将上线/i;
  const scannedFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(html|css|js)$/.test(entry.name)) scannedFiles.push(full);
    }
  }
  walk(path.join(PROJECT_ROOT, 'public'));
  walk(path.join(PROJECT_ROOT, 'server'));
  const hits = [];
  for (const f of scannedFiles) {
    const text = fs.readFileSync(f, 'utf8');
    const m = text.match(badPattern);
    if (m) hits.push({ file: path.relative(PROJECT_ROOT, f), match: m[0] });
  }
  assert.equal(hits.length, 0, 'Found non-customer copy: ' + JSON.stringify(hits));
  report.tests.customerCopyAudit = {
    passed: true,
    detail: `扫描 ${scannedFiles.length} 个前后端源文件，0 处非客户演示文案，0 处重播动画按钮残留`
  };

  // ==================== 9. 实际内存占用、并发稳定性与响应延迟检查 ====================
  const latencies = [];
  const urls = ['/api/health', '/api/bootstrap', `/api/analysis/class?examId=${ex2Id}&className=${encodeURIComponent('初二(1)班')}`, `/api/students?examId=${ex2Id}`, '/api/ai/conversations'];
  for (let round = 0; round < 12; round++) {
    await Promise.all(
      urls.map(async (u) => {
        const t0 = performance.now();
        const r = await reqJson(baseUrl, u, { token: adminToken });
        assert.equal(r.status, 200);
        latencies.push(performance.now() - t0);
      })
    );
  }
  latencies.sort((a, b) => a - b);
  const p50 = Math.round(latencies[Math.floor(latencies.length * 0.5)] * 10) / 10;
  const p95 = Math.round(latencies[Math.floor(latencies.length * 0.95)] * 10) / 10;
  const finalHealth = await reqJson(baseUrl, '/api/health');

  report.metrics = {
    totalRequests: latencies.length,
    p50LatencyMs: p50,
    p95LatencyMs: p95,
    memoryRssMb: finalHealth.data.memoryMb.rss,
    memoryHeapUsedMb: finalHealth.data.memoryMb.heapUsed
  };
  report.tests.stabilityAndPerformance = {
    passed: true,
    detail: `60 次并发请求 100% 成功，P50=${p50}ms，P95=${p95}ms，服务 RSS=${finalHealth.data.memoryMb.rss}MB，Heap=${finalHealth.data.memoryMb.heapUsed}MB`
  };

  console.log(JSON.stringify(report, null, 2));
} finally {
  if (srv?.server) await new Promise((r) => srv.server.close(r));
  if (mockLlm?.server) await new Promise((r) => mockLlm.server.close(r));
  closeDatabase();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
}
