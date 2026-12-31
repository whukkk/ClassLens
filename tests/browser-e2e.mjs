import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CAPTURE_SCREENSHOTS = process.argv.includes('--capture-screenshots');
const ASSETS_DIR = path.join(PROJECT_ROOT, 'assets');

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER_EXE = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!BROWSER_EXE) {
  throw new Error('未在本机找到 Microsoft Edge 或 Chrome 浏览器，无法执行真实浏览器验收');
}

const WIN_ZIP = path.join(PROJECT_ROOT, 'dist', 'ClassLens-v5.0.0-Windows-x64-FullStack.zip');
if (!fs.existsSync(WIN_ZIP)) {
  throw new Error('未找到正式交付包：' + WIN_ZIP);
}

// 1. Extract the formal Windows Full-Stack package to a clean Chinese-path temp folder
const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), '班镜零基础验收-'));
const appDir = path.join(stageRoot, '班镜工作台');
fs.mkdirSync(appDir, { recursive: true });
execFileSync('tar.exe', ['-x', '-f', WIN_ZIP, '-C', appDir]);

const bundledNode = path.join(appDir, 'runtime', 'node.exe');
const serverEntry = path.join(appDir, 'app', 'server', 'index.js');
const dataDir = path.join(appDir, 'data');
assert.ok(fs.existsSync(bundledNode), '交付包必须内置 runtime/node.exe');
assert.ok(fs.existsSync(serverEntry), '交付包必须包含完整后端 server/index.js');

// 2. Start a local OpenAI-compatible streaming server for live UI streaming verification
function startUiLlmServer() {
  const srv = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'qwen-plus' }] }));
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const userTurns = (body.messages || []).filter((m) => m.role === 'user');
      const lastQ = userTurns.at(-1)?.content || '';

      if (!body.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '连接正常' } }] }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const reply = userTurns.length === 1
        ? `### 期中考试数学讲评重点建议\n\n结合当前班级授权数据（平均得分率 83.2%，及格率 88.9%），下周课堂建议聚焦以下三项：\n\n1. **共性失分复盘**：优先精讲「一次函数图像与性质」与「全等三角形辅助线」，建议安排 15 分钟微专题拆解常见审题卡点。\n2. **分层随堂巩固**：针对基础薄弱组重点落实 3 道标准计算与基础证明题；对稳步提升的同学布置 1 道变式综合题。\n3. **个体定向跟进**：对近期出现波动的**学生_004**可在课后安排 5 分钟错题面批，先肯定几何基础题的规范度，再一起理清函数列式步骤。`
        : `### 针对性课后 15 分钟巩固方案（第 ${userTurns.length} 轮追问延续）\n\n延续刚才对班级与**学生_004**的分析，可按以下轻负担节奏落实：\n\n- **第 1–5 分钟**：遮住原卷答案，重做本次期中试卷中失分最多的 1 道函数基础题；\n- **第 6–12 分钟**：完成 2 道同题型阶梯变式题（先画草图再列解析式）；\n- **第 13–15 分钟**：请学生用自己的话口述解题关键步骤，教师做简短正向反馈即可。`;

      const parts = reply.match(/.{1,12}/gs) || [reply];
      let i = 0;
      const timer = setInterval(() => {
        if (res.writableEnded) { clearInterval(timer); return; }
        if (i >= parts.length) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] })}\n\n`);
      }, 15);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({ srv, baseUrl: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}

// 3. Minimal CDP client over Node 22 native WebSocket
async function connectCdp(debugPort) {
  let targets = [];
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      targets = await r.json();
      if (targets.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('未能连接到 Edge CDP 调试页面');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageExceptions = [];

  ws.addEventListener('message', (evt) => {
    const msg = JSON.parse(String(evt.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageExceptions.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'Uncaught exception');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('Eval error: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    }
    return res.result?.value;
  }

  async function screenshot(filePath) {
    const res = await send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  return { ws, send, evaluate, screenshot, consoleErrors, pageExceptions };
}

async function waitForCondition(cdp, expr, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.evaluate(expr);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Wait timeout for condition: ' + expr);
}

const shutdownToken = 'e2e_shutdown_' + Date.now();
const appPort = 34560 + Math.floor(Math.random() * 1000);
const debugPort = 9330 + Math.floor(Math.random() * 100);
const edgeProfile = path.join(stageRoot, 'edge-profile');

// Launch ONLY the package's own bundled node.exe with PATH cleared (simulating zero-dev-env Windows customer!)
const serverProc = spawn(bundledNode, [serverEntry], {
  cwd: path.join(appDir, 'app'),
  env: {
    SYSTEMROOT: process.env.SYSTEMROOT || 'C:\\Windows',
    WINDIR: process.env.WINDIR || 'C:\\Windows',
    PATH: '',
    HOST: '127.0.0.1',
    PORT: String(appPort),
    CLASSLENS_DATA_DIR: dataDir,
    CLASSLENS_SHUTDOWN_TOKEN: shutdownToken,
    CLASSLENS_SILENT_LOGS: '1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

let edgeProc = null;
let uiLlm = null;
let cdp = null;

try {
  // Wait for bundled server health
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${appPort}/api/health`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(ready, '从交付包启动内置后端服务失败');

  uiLlm = await startUiLlmServer();

  edgeProc = spawn(BROWSER_EXE, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${edgeProfile}`,
    `--remote-debugging-port=${debugPort}`,
    '--window-size=1440,900',
    'about:blank'
  ], { stdio: 'ignore' });

  cdp = await connectCdp(debugPort);
  const appUrl = `http://127.0.0.1:${appPort}/`;
  await cdp.send('Page.navigate', { url: appUrl });
  await waitForCondition(cdp, `Boolean(document.getElementById('setup-form') && !document.getElementById('setup-form').hidden)`);
  await new Promise((r) => setTimeout(r, 350));

  if (CAPTURE_SCREENSHOTS) {
    await cdp.screenshot(path.join(ASSETS_DIR, 'login-setup.png'));
  }

  // Fill First-Run Setup Wizard as a real non-technical school administrator
  await cdp.evaluate(`(() => {
    document.getElementById('setup-school').value = '星海实验中学';
    document.getElementById('setup-display').value = '林知远';
    document.getElementById('setup-username').value = 'admin';
    document.getElementById('setup-password').value = 'ClassLens2026';
    document.getElementById('setup-password2').value = 'ClassLens2026';
    document.getElementById('setup-classes').value = '初二(1)班, 初二(2)班';
    document.getElementById('setup-submit').click();
    return true;
  })()`);

  await waitForCondition(cdp, `Boolean(document.getElementById('app-shell') && !document.getElementById('app-shell').hidden && document.querySelector('#page-root .card'))`, 12000);

  // Seed realistic classroom working data via real browser session API calls (using the live authenticated cookie!)
  await cdp.evaluate(`(async () => {
    const post = (u, b) => fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
    const students = [
      ['林诗语','20260101','初二(1)班'],['周明哲','20260102','初二(1)班'],['陈一诺','20260103','初二(1)班'],
      ['赵宇航','20260104','初二(1)班'],['吴雨桐','20260105','初二(1)班'],['孙嘉豪','20260106','初二(1)班'],
      ['郑清妍','20260107','初二(1)班'],['王梓涵','20260108','初二(1)班'],['何俊熙','20260109','初二(1)班'],
      ['徐若溪','20260201','初二(2)班'],['马致远','20260202','初二(2)班'],['韩思齐','20260203','初二(2)班']
    ];
    const uids = [];
    for (const [realName, studentNo, className] of students) {
      const r = await post('/api/students', { realName, studentNo, className, gradeName: '初二' });
      uids.push({ uid: r.student.student_uid, className });
    }
    const c1 = uids.filter(x => x.className === '初二(1)班');
    const c2 = uids.filter(x => x.className === '初二(2)班');
    const subs = [{ name: '语文', full: 120 }, { name: '数学', full: 120 }, { name: '英语', full: 120 }, { name: '物理', full: 100 }];

    const makeScores = (baseArr) => {
      const out = [];
      c1.forEach((s, i) => {
        const b = baseArr[i];
        out.push({ uid: s.uid, subject: '语文', status: 'PRESENT', score: b[0] });
        out.push({ uid: s.uid, subject: '数学', status: 'PRESENT', score: b[1] });
        out.push({ uid: s.uid, subject: '英语', status: 'PRESENT', score: b[2] });
        out.push({ uid: s.uid, subject: '物理', status: i === 8 && baseArr === e2Scores ? 'ABSENT' : 'PRESENT', score: i === 8 && baseArr === e2Scores ? null : b[3] });
      });
      c2.forEach((s, i) => {
        out.push({ uid: s.uid, subject: '语文', status: 'PRESENT', score: 96 + i * 4 });
        out.push({ uid: s.uid, subject: '数学', status: 'PRESENT', score: 94 + i * 5 });
        out.push({ uid: s.uid, subject: '英语', status: 'PRESENT', score: 100 + i * 3 });
        out.push({ uid: s.uid, subject: '物理', status: 'PRESENT', score: 82 + i * 4 });
      });
      return out;
    };

    const e1Scores = [[106,112,110,91],[102,108,104,88],[99,101,105,84],[96,95,94,79],[92,88,97,76],[86,82,84,71],[81,74,80,66],[75,68,77,58],[70,63,72,55]];
    const e2Scores = [[109,115,112,94],[105,111,107,90],[103,106,108,87],[91,81,90,71],[95,94,99,81],[89,87,88,75],[85,79,84,70],[79,74,81,64],[74,69,76,60]];

    await post('/api/v45/intake/save', { title: '2026秋第一次月考', date: '2026-10-12', type: '月考', classes: ['初二(1)班','初二(2)班'], subjects: subs, scores: makeScores(e1Scores) });
    await post('/api/v45/intake/save', { title: '2026秋期中质量检测', date: '2026-11-18', type: '期中', classes: ['初二(1)班','初二(2)班'], subjects: subs, scores: makeScores(e2Scores) });

    // Add real teacher account
    await post('/api/rbac/users', { username: 'chen_math', display_name: '陈老师', password: 'Teacher2026', role_code: 'subject_teacher', allowed_classes: ['初二(1)班'], allowed_subjects: ['数学'] });

    // Add schedule, todos, teaching plan
    const today = new Date().toISOString().slice(0, 10);
    await post('/api/schedules', { class_name: '初二(1)班', subject: '数学', topic: '一次函数图像与期中讲评', date: today, time_slot: '第2节 08:55-09:40', prep_status: 'READY' });
    await post('/api/todos', { title: '复盘期中数学函数大题共性错题', class_name: '初二(1)班', subject: '数学', due_date: today, priority: 'HIGH', category: '教学跟进' });
    await post('/api/todos', { title: '与赵宇航家长预约课后沟通', class_name: '初二(1)班', subject: '班务', due_date: today, priority: 'MEDIUM', category: '家校沟通' });
    await post('/api/teaching/plans', { class_name: '初二(1)班', subject: '数学', unit_title: '第四章 一次函数综合复习', textbook_version: '人教版八年级上册', planned_hours: 4, completed_hours: 2, objectives: '熟练掌握一次函数解析式与实际问题建模', key_points: '分段函数与图像交点意义' });

    // Configure model profile pointing to live local protocol server
    await post('/api/settings/llm/profiles', {
      name: 'DeepSeek 教研模型',
      provider_type: 'openai_compatible',
      base_url: '${uiLlm.baseUrl}',
      model_name: 'deepseek-chat',
      api_key: 'sk-live-browser-e2e-key-1234',
      desensitize_pii: true,
      is_default: true
    });

    return true;
  })()`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitForCondition(cdp, `Boolean(document.getElementById('app-shell') && !document.getElementById('app-shell').hidden && document.querySelector('#page-root .card'))`, 12000);

  const views = [
    'dashboard', 'schedule', 'teaching', 'class-affairs', 'scores',
    'class-analysis', 'students', 'alerts', 'interventions', 'communications',
    'ai-chat', 'reports', 'templates', 'rbac', 'settings'
  ];

  const badCopyRe = /重播本页|单文件离线|演示版|测试版|原型展示|载入虚构|恢复模拟数据|切换演示教师|本地演示|示范实验中学|待开发|即将上线|Prototype|Mock/i;
  const viewAudit = {};

  for (const v of views) {
    await cdp.evaluate(`(() => { document.querySelector('#nav-list .nav-btn[data-view="${v}"]')?.click(); return true; })()`);
    await waitForCondition(cdp, `(() => {
      const r = document.getElementById('page-root');
      return r && !r.hasAttribute('aria-busy') && r.innerText.trim().length > 20;
    })()`, 12000);
    await new Promise((r) => setTimeout(r, 420));

    const check = await cdp.evaluate(`(() => {
      const replayNodes = document.querySelectorAll('.v48-chart-replay, .v48-chart-replay-row').length;
      const text = document.body.innerText || '';
      const hasReplayText = text.includes('重播本页') || text.includes('重播动画');
      return { replayNodes, hasReplayText, text };
    })()`);

    assert.equal(check.replayNodes, 0, `视图 ${v} 不得出现 .v48-chart-replay 按钮`);
    assert.equal(check.hasReplayText, false, `视图 ${v} 不得出现重播动画文字`);
    const badMatch = check.text.match(badCopyRe);
    assert.equal(badMatch, null, `视图 ${v} 出现非客户文案: ${badMatch?.[0]}`);

    if (v === 'class-analysis') {
      // Test real bucket click drill-down!
      await cdp.evaluate(`(() => { document.querySelector('#ca-hist .hist-col')?.click(); return true; })()`);
      await new Promise((r) => setTimeout(r, 350));
      const drillVisible = await cdp.evaluate(`Boolean(document.querySelector('#ca-drill-box .v48-drill'))`);
      assert.ok(drillVisible, '班级分析点击分数段柱条应展开真实学生名单下钻');
    }

    if (v === 'ai-chat') {
      // Test real multi-turn streaming chat in browser!
      await cdp.evaluate(`(() => {
        const inp = document.getElementById('chat-input');
        inp.value = '帮我分析当前班级最近一次期中考试的数学讲评重点，以及需要注意的学生。';
        document.getElementById('ai-send-btn').click();
        return true;
      })()`);
      await waitForCondition(cdp, `(() => {
        const b = document.querySelectorAll('.ai-bubble.assistant');
        const btn = document.getElementById('ai-send-btn');
        return b.length >= 1 && b[b.length - 1].innerText.includes('赵宇航') && btn && btn.style.display !== 'none';
      })()`, 12000);

      // Follow-up turn 2
      await cdp.evaluate(`(() => {
        const inp = document.getElementById('chat-input');
        inp.value = '那针对刚才提到的赵宇航，请给我一份 15 分钟课后巩固方案。';
        document.getElementById('ai-send-btn').click();
        return true;
      })()`);
      await waitForCondition(cdp, `(() => {
        const b = document.querySelectorAll('.ai-bubble.assistant');
        const btn = document.getElementById('ai-send-btn');
        return b.length >= 2 && b[b.length - 1].innerText.includes('第 2 轮追问') && btn && btn.style.display !== 'none';
      })()`, 12000);
      await new Promise((r) => setTimeout(r, 300));
    }

    if (CAPTURE_SCREENSHOTS) {
      if (v === 'dashboard') await cdp.screenshot(path.join(ASSETS_DIR, 'dashboard.png'));
      if (v === 'class-analysis') await cdp.screenshot(path.join(ASSETS_DIR, 'analysis.png'));
      if (v === 'students') await cdp.screenshot(path.join(ASSETS_DIR, 'students.png'));
      if (v === 'ai-chat') await cdp.screenshot(path.join(ASSETS_DIR, 'assistant.png'));
      if (v === 'settings') await cdp.screenshot(path.join(ASSETS_DIR, 'models.png'));
      if (v === 'rbac') await cdp.screenshot(path.join(ASSETS_DIR, 'rbac.png'));
    }

    viewAudit[v] = 'PASS';
  }

  // Verify reload persistence in real browser
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitForCondition(cdp, `Boolean(document.getElementById('app-shell') && !document.getElementById('app-shell').hidden && document.querySelector('#page-root .card'))`, 12000);

  // Verify real logout & login UI
  await cdp.evaluate(`(() => { window.app.logout(); return true; })()`);
  await waitForCondition(cdp, `Boolean(document.getElementById('login-form') && !document.getElementById('login-form').hidden)`, 8000);
  await cdp.evaluate(`(() => {
    document.getElementById('login-username').value = 'admin';
    document.getElementById('login-password').value = 'ClassLens2026';
    document.getElementById('login-submit').click();
    return true;
  })()`);
  await waitForCondition(cdp, `Boolean(document.getElementById('app-shell') && !document.getElementById('app-shell').hidden && document.querySelector('#page-root .card'))`, 12000);

  assert.equal(cdp.pageExceptions.length, 0, '页面存在未捕获 JS 异常: ' + JSON.stringify(cdp.pageExceptions));
  assert.equal(cdp.consoleErrors.length, 0, '控制台存在错误日志: ' + JSON.stringify(cdp.consoleErrors));

  console.log(JSON.stringify({
    passed: true,
    packageTested: path.basename(WIN_ZIP),
    extractedPath: appDir,
    bundledRuntimeUsed: true,
    systemPathCleared: true,
    viewsVerified: Object.keys(viewAudit).length,
    replayButtonCount: 0,
    nonCustomerCopyCount: 0,
    consoleErrors: cdp.consoleErrors.length,
    pageExceptions: cdp.pageExceptions.length,
    screenshotsCaptured: CAPTURE_SCREENSHOTS
  }, null, 2));
} finally {
  try { cdp?.ws?.close(); } catch {}
  try { edgeProc?.kill(); } catch {}
  try { uiLlm?.srv?.close(); } catch {}
  try {
    await fetch(`http://127.0.0.1:${appPort}/api/internal/shutdown`, {
      method: 'POST',
      headers: { 'x-shutdown-token': shutdownToken }
    }).catch(() => {});
  } catch {}
  await new Promise((r) => setTimeout(r, 300));
  try { serverProc?.kill(); } catch {}
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(stageRoot, { recursive: true, force: true });
}
