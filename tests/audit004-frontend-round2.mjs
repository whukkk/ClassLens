import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const AUDIT_ROOT = path.resolve(import.meta.dirname, '..');
const SERVER_ENTRY = path.join(AUDIT_ROOT, 'server', 'server.cjs');
const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];
const EDGE_BIN = EDGE_PATHS.find((p) => fs.existsSync(p));
if (!EDGE_BIN) throw new Error('Microsoft Edge executable not found');

const results = [];
function record(id, area, severity, status, title, details) {
  results.push({ id, area, severity, status, title, details });
  console.log(`[${status}] ${id} (${severity}) ${title}`);
  console.log('   ->', JSON.stringify(details));
}

function startMockLlmServer() {
  return new Promise((resolve) => {
    let mode = 'long1500';
    const srv = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-ui-model' }] }));
        return;
      }
      if (mode === 'slow') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '慢速流式首段输出，等待教师中途点击停止……' } }] }) + '\n\n');
        await new Promise((r) => setTimeout(r, 4000));
        if (!res.destroyed) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '尾段' }, finish_reason: 'stop' }] }) + '\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        }
        return;
      }
      const reply = mode === 'long1500'
        ? '期中复习建议标题\n' + '针对二次函数与几何综合题型的专项复盘与分层巩固计划。'.repeat(65) // > 1500 chars
        : '连接成功';
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const mid = Math.floor(reply.length / 2);
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: reply.slice(0, mid) } }] }) + '\n\n');
      await new Promise((r) => setTimeout(r, 40));
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: reply.slice(mid) }, finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        port: srv.address().port,
        setMode(m) { mode = m; },
        close: () => new Promise((r) => srv.close(r))
      });
    });
  });
}

async function startServer(dataDir, extraEnv = {}) {
  const readyFile = path.join(dataDir, 'ready-' + crypto.randomBytes(4).toString('hex') + '.json');
  const child = spawn(process.execPath, [SERVER_ENTRY, '--data-dir', dataDir, '--port', '0', '--ready-file', readyFile], {
    cwd: AUDIT_ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${stderr}`);
    if (fs.existsSync(readyFile)) {
      const info = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
      try { fs.unlinkSync(readyFile); } catch {}
      return {
        ...info,
        child,
        async stop() {
          if (child.exitCode !== null) return;
          try { child.stdin.write('shutdown\n'); } catch {}
          await new Promise((resolve) => {
            const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 6000);
            child.once('exit', () => { clearTimeout(t); resolve(); });
          });
        }
      };
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  child.kill('SIGKILL');
  throw new Error('Server start timeout: ' + stderr);
}

async function launchEdge(userDataDir) {
  const port = 19222 + Math.floor(Math.random() * 4000);
  const child = spawn(EDGE_BIN, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const deadline = Date.now() + 15000;
  let wsUrl = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!wsUrl) { child.kill('SIGKILL'); throw new Error('Edge CDP failed to start'); }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      const list = listeners.get(msg.method) || [];
      for (const fn of list) fn(msg.params);
    }
  });

  function send(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  function on(method, fn) {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
  }
  async function evalJs(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('JS exception: ' + JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  }
  async function waitFor(expression, timeoutMs = 10000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = await evalJs(expression);
      if (v) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('waitFor timeout: ' + expression);
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // Auto-accept native JS dialogs (confirm/alert) while logging them
  const dialogs = [];
  on('Page.javascriptDialogOpening', async (p) => {
    dialogs.push({ type: p.type, message: p.message });
    try { await send('Page.handleJavaScriptDialog', { accept: true }); } catch {}
  });

  const consoleErrors = [];
  const pageExceptions = [];
  const failedRequests = [];
  const apiRequests = [];

  on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') consoleErrors.push(p.args.map((a) => a.value ?? a.description).join(' '));
  });
  on('Runtime.exceptionThrown', (p) => {
    pageExceptions.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown');
  });
  on('Network.requestWillBeSent', (p) => {
    if (p.request.url.includes('/api/')) {
      apiRequests.push({
        id: p.requestId,
        method: p.request.method,
        url: p.request.url,
        headers: p.request.headers
      });
    }
  });
  on('Network.responseReceived', (p) => {
    if (p.response.url.includes('/api/') && p.response.status >= 400) {
      failedRequests.push({ status: p.response.status, url: p.response.url, type: p.type });
    }
  });

  return {
    send, on, evalJs, waitFor, dialogs, consoleErrors, pageExceptions, failedRequests, apiRequests,
    async close() {
      try { ws.close(); } catch {}
      try { child.kill('SIGKILL'); } catch {}
      await new Promise((r) => setTimeout(r, 300));
    }
  };
}

class ApiClient {
  constructor(baseUrl) { this.baseUrl = baseUrl; this.cookie = ''; }
  async req(method, urlPath, body) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && method !== 'HEAD') headers.Origin = this.baseUrl;
    let payload;
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(this.baseUrl + urlPath, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) { const m = sc.match(/classlens_session=([^;]*)/); if (m) this.cookie = m[1] ? `classlens_session=${m[1]}` : ''; }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, text, json };
  }
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'classlens-agy-r2-'));
  const dataDir = path.join(tmpRoot, 'data');
  const edgeDir = path.join(tmpRoot, 'edge-profile');
  const mockLlm = await startMockLlmServer();
  let srv = null;
  let browser = null;

  try {
    srv = await startServer(dataDir, { CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS: String(mockLlm.port) });
    browser = await launchEdge(edgeDir);

    // 1. Navigate to app -> First-run Setup Wizard in REAL browser
    await browser.send('Page.navigate', { url: srv.url + '/' });
    await browser.waitFor(`Boolean(document.querySelector('#cl-auth-form[data-auth-mode="setup"]'))`, 12000);

    // Fill setup form via real DOM input events
    await browser.evalJs(`(() => {
      const f = document.querySelector('#cl-auth-form');
      const set = (name, val) => {
        const el = f.querySelector('[name="' + name + '"]');
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set('username', 'uiadmin');
      set('password', 'UiAdmin!Pass#2026');
      set('confirmPassword', 'UiAdmin!Pass#2026');
      set('displayName', '界面校管');
      set('organization', '清风中学');
      set('gradeName', '高一');
      set('classNames', '高一(1)班, 高一(2)班');
      f.querySelector('button[type="submit"]').click();
      return true;
    })()`);
    await browser.waitFor(`document.body.classList.contains('cl-authenticated') && document.querySelectorAll('#nav-list .nav-btn[data-view]').length > 5`, 12000);

    // Seed synthetic data via API (using a real grade_lead -> homeroom -> subject_teacher chain too!)
    const adminApi = new ApiClient(srv.url);
    assert.equal((await adminApi.req('POST', '/api/auth/login', { username: 'uiadmin', password: 'UiAdmin!Pass#2026' })).status, 200);
    assert.equal((await adminApi.req('POST', '/api/auth/users', {
      username: 'uigl', password: 'UiGl1!Pass#2026', confirmPassword: 'UiGl1!Pass#2026',
      displayName: '界面组长', role_code: 'grade_lead', allowed_grades: ['高一']
    })).status, 200);
    const glApi = new ApiClient(srv.url);
    assert.equal((await glApi.req('POST', '/api/auth/login', { username: 'uigl', password: 'UiGl1!Pass#2026' })).status, 200);
    assert.equal((await glApi.req('POST', '/api/auth/users', {
      username: 'uihr', password: 'UiHr1!Pass#2026', confirmPassword: 'UiHr1!Pass#2026',
      displayName: '一班班管', role_code: 'homeroom_teacher', allowed_classes: ['高一(1)班']
    })).status, 200);
    const hrApi = new ApiClient(srv.url);
    assert.equal((await hrApi.req('POST', '/api/auth/login', { username: 'uihr', password: 'UiHr1!Pass#2026' })).status, 200);
    assert.equal((await hrApi.req('POST', '/api/auth/users', {
      username: 'uit1', password: 'UiT1!Pass#2026', confirmPassword: 'UiT1!Pass#2026',
      displayName: '数学老师', role_code: 'subject_teacher', allowed_classes: ['高一(1)班'], allowed_subjects: ['数学']
    })).status, 200);
    const t1Api = new ApiClient(srv.url);
    assert.equal((await t1Api.req('POST', '/api/auth/login', { username: 'uit1', password: 'UiT1!Pass#2026' })).status, 200);

    // Register 2 synthetic students (one with formula-injection-like name for CSV test, one normal)
    const st1 = (await hrApi.req('POST', '/api/students/roster', { name: '林小安', no: 'U1001', className: '高一(1)班' })).json.student;
    const st2 = (await hrApi.req('POST', '/api/students/roster', { name: '=1+1测试', no: 'U1002', className: '高一(1)班' })).json.student;

    // Add a custom subject with XSS payload via PUT /api/settings (tests R2-02)
    const xssSubName = '拓展';
    const maliciousSubject='拓展<img src=x onerror="window.__agy_xss_sub=1">';
    const rule={fullScore:100,passScore:60,excellentScore:85,lowScore:45,weight:1};
    const reject=await adminApi.req('PUT','/api/settings',{subjectRules:{[maliciousSubject]:rule}});
    assert.equal(reject.status,400,'Malicious new subject name must be rejected');
    assert.equal((await adminApi.req('PUT','/api/settings',{subjectRules:{[xssSubName]:rule}})).status,200);

    // Save an exam with scores
    const ex = (await adminApi.req('POST', '/api/v45/intake/save', {
      title: '期中综合检测', date: '2026-11-10', type: '期中',
      classes: ['高一(1)班'],
      subjects: [
        { name: '数学', full: 120 },
        { name: '语文', full: 120 },
        { name: xssSubName, full: 100 }
      ],
      scores: [
        { uid: st1.student_uid, subject: '数学', status: 'PRESENT', score: 98 },
        { uid: st1.student_uid, subject: '语文', status: 'PRESENT', score: 104 },
        { uid: st1.student_uid, subject: xssSubName, status: 'PRESENT', score: 88 },
        { uid: st2.student_uid, subject: '数学', status: 'PRESENT', score: 82 },
        { uid: st2.student_uid, subject: '语文', status: 'PRESENT', score: 91 },
        { uid: st2.student_uid, subject: xssSubName, status: 'PRESENT', score: 75 }
      ]
    })).json.exam;

    // Low-privilege subject_teacher supplements a question score with Stored XSS payload in knowledgePoint!
    const qRes = await t1Api.req('POST', '/api/v45/intake/questions', {
      examId: ex.exam_id,
      items: [{
        uid: st1.student_uid,
        subject: '数学',
        questionNo: 'T1',
        questionType: '解答题',
        knowledgePoint: '二次函数<img src=x onerror="window.__agy_xss_kp=\'PWNED_BY_TEACHER\'">',
        score: 8,
        fullScore: 10
      }]
    });
    assert.equal(qRes.status, 200, 'question intake failed: ' + qRes.text);

    // Reload browser so admin sees the newly created exam & question scores
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitFor(`document.body.classList.contains('cl-workspace-ready') && Boolean(document.querySelector('#page-root')?.textContent?.trim())`, 12000);

    await browser.evalJs(`(async()=>{const raw=window.classlensFetch;window.classlensFetch=async (url,opts)=>{const data=await raw(url,opts);if(String(url).startsWith('/api/analysis/class?')&&data&&Array.isArray(data.boxPlots)){for(const row of data.boxPlots){if(row.subject==='拓展')row.subject=${JSON.stringify(maliciousSubject)}}for(const row of data.subjectStats){if(row.subject==='拓展')row.subject=${JSON.stringify(maliciousSubject)}}}return data;};return true})()`);
    // ===== TEST R2-01 & R2-02: Click through ALL sidebar views as school_admin & check XSS + copy + errors =====
    const views = await browser.evalJs(`Array.from(document.querySelectorAll('#nav-list .nav-btn[data-view]')).filter(b => !b.hidden && getComputedStyle(b).display !== 'none').map(b => b.dataset.view)`);
    const badCopyPattern = /(demo|mock|prototype|原型|演示版|测试版|模拟数据|重播本页|v4\.9)/i;
    const copyHits = [];
    let replayCount = 0;

    for (const view of views) {
      await browser.evalJs(`document.querySelector('#nav-list .nav-btn[data-view="${view}"]')?.click()`);
      await new Promise((r) => setTimeout(r, 450));
      const snap = await browser.evalJs(`(() => {
        const text = document.body.innerText || '';
        const replay = document.querySelectorAll('.v48-chart-replay').length;
        return {
          textSample: text.slice(0, 12000),
          replay,
          xssKp: window.__agy_xss_kp || null,
          xssSub: window.__agy_xss_sub || null
        };
      })()`);
      replayCount += snap.replay;
      const m = snap.textSample.match(badCopyPattern);
      if (m) copyHits.push({ view, hit: m[0] });
    }

    await browser.evalJs(`window.app.navigate('class-analysis')`);
    await browser.waitFor(`Boolean(document.querySelector('#ca-box svg text')?.closest('svg')?.textContent?.includes('window.__agy_xss_sub=1'))`,10000);
    assert.equal(await browser.evalJs(`document.querySelectorAll('#ca-box img,#ca-radar img').length`),0,'malicious legacy labels must be rendered as literal text');

    // Explicitly open Student Profile for st1 (which renders stu-kp-bars via renderHorizontalBars)
    await browser.evalJs(`window.app.navigate('students', { studentUid: '${st1.student_uid}' })`);
    await new Promise((r) => setTimeout(r, 700));
    await browser.waitFor(`Boolean(document.querySelector('#stu-kp-bars')?.textContent?.includes('PWNED_BY_TEACHER'))`,10000);
    assert.equal(await browser.evalJs(`document.querySelectorAll('#stu-kp-bars img').length`),0,'knowledge label must render as literal text');
    const xssResult = await browser.evalJs(`({
      xssKp: window.__agy_xss_kp || null,
      xssSub: window.__agy_xss_sub || null,
      lsKeys: Object.keys(localStorage),
      ssKeys: Object.keys(sessionStorage)
    })`);

    if (xssResult.xssKp === 'PWNED_BY_TEACHER') {
      record('R2-01', 'Frontend Security / Stored XSS Privilege Escalation', 'P0-Critical', 'BUG',
        '低权限学科教师通过小题知识点录入触发存储型 XSS，在学校管理员打开班级分析/学生成长档案时直接执行任意 JS（同源 Cookie+Origin 可完全接管校管权限）',
        { xssKpExecuted: xssResult.xssKp, sink: 'public/index.html:renderHorizontalBars (line 3095) + CSP unsafe-inline' });
    } else {
      record('R2-01', 'Frontend Security / Stored XSS Privilege Escalation', 'P0-Critical', 'PASS', 'knowledgePoint XSS did not execute', xssResult);
    }

    if (xssResult.xssSub === 1) {
      record('R2-02', 'Frontend Security / Stored XSS in SVG Charts', 'P1-High', 'BUG',
        'renderBoxPlot 与 renderRadarChart 直接将学科名拼接进 SVG innerHTML（未调用 esc），导致学科名含 HTML 标签时触发存储型 XSS',
        { xssSubExecuted: xssResult.xssSub, sink: 'public/index.html:3038/3044/3071/3075' });
    } else {
      record('R2-02', 'Frontend Security / Stored XSS in SVG Charts', 'P1-High', 'PASS', 'subject SVG XSS did not execute', xssResult);
    }

    // Delayed result from old query must not reinsert stale records after clearing the palette.
    const staleSearch = await browser.evalJs(`(async()=>{const original=window.app.searchRemote;let resolveResult;try{window.app.searchRemote=()=>new Promise(resolve=>{resolveResult=resolve});window.fluid.openCommandPalette();window.fluid.renderCommandResults('旧搜索');await new Promise(r=>setTimeout(r,220));if(!resolveResult)throw Error('search never started');window.fluid.renderCommandResults('');resolveResult({students:[{student_uid:'old-id',real_name:'旧查询虚构学生',class_name:'虚构班',compositeRate:30}]});await new Promise(r=>setTimeout(r,120));return document.getElementById('cmd-results').textContent.includes('旧查询虚构学生')}finally{window.app.searchRemote=original;window.fluid.closeCommandPalette()}})()`);
    assert.equal(staleSearch,false,'older asynchronous search result must be discarded');
    record('R2-10','Frontend stale search race','P2-Medium','PASS','Old search result ignored after query clear',{staleSearch});

    // ===== TEST R2-03: AI Chat real UI flow -> "从回答创建待办" fails with HTTP 400 on >1000-char reply =====
    // Configure local mock profile via real Settings UI
    await browser.evalJs(`document.querySelector('#nav-list .nav-btn[data-view="settings"]').click()`);
    await browser.waitFor(`Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('添加模型配置'))`, 8000);
    await browser.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('添加模型配置'));
      btn.click();
    })()`);
    await browser.waitFor(`Boolean(document.querySelector('.ai5-profile-form'))`, 6000);
    await browser.evalJs(`(() => {
      const form = document.querySelector('.ai5-profile-form');
      const inputs = form.querySelectorAll('input.input');
      const set = (el, val) => { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
      set(inputs[0], '本地模拟模型');
      set(inputs[1], 'http://127.0.0.1:${mockLlm.port}/v1');
      const cb = form.querySelector('input[type="checkbox"]');
      cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
      const ta = form.querySelector('textarea.input');
      set(ta, 'mock-ui-model');
      form.querySelector('button[type="submit"]').click();
    })()`);
    await browser.waitFor(`document.querySelector('.ai5-profile-card')?.textContent?.includes('本地模拟模型')`, 8000);

    // Navigate to AI Chat, send a prompt that produces a 1,500+ char reply
    await browser.evalJs(`document.querySelector('#nav-list .nav-btn[data-view="ai-chat"]').click()`);
    await browser.waitFor(`Boolean(document.querySelector('.ai5-prompt')) && Boolean(document.querySelector('.ai5-send-button[type="submit"]')) && !document.querySelector('.ai5-send-button[type="submit"]').disabled`, 8000);
    await browser.evalJs(`(() => {
      const ta = document.querySelector('.ai5-prompt');
      ta.value = '请给出高一数学期中复习分层建议';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.ai5-send-button[type="submit"]').click();
    })()`);
    try {
      await browser.waitFor(`Array.from(document.querySelectorAll('.ai5-message-actions button')).some(b => b.textContent.includes('从回答创建待办'))`, 10000);
    } catch (e) {
      const diag = await browser.evalJs(`({
        feedback: document.querySelector('.ai5-feedback')?.textContent,
        phase: document.querySelector('.ai5-root')?.dataset?.aiPhase,
        messagesHtml: document.querySelector('.ai5-messages')?.innerText?.slice(0, 500),
        selectVal: document.querySelector('.ai5-model-select')?.value,
        sendDisabled: document.querySelector('.ai5-send-button')?.disabled
      })`);
      console.error('AI waitFor diagnostic:', JSON.stringify({ diag, failedRequests: browser.failedRequests.slice(-8), consoleErrors: browser.consoleErrors.slice(-5) }));
      throw e;
    }

    // Click "从回答创建待办" and submit the modal with valid class, subject, due date!
    await browser.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('.ai5-message-actions button')).find(b => b.textContent.includes('从回答创建待办'));
      btn.click();
    })()`);
    await browser.waitFor(`Boolean(document.querySelector('dialog[open].ai5-draft-dialog form'))`, 6000);
    const todoPrefillLen = await browser.evalJs(`document.querySelector('dialog[open].ai5-draft-dialog textarea')?.value?.length || 0`);
    await browser.evalJs(`(() => {
      const form = document.querySelector('dialog[open].ai5-draft-dialog form');
      const due = form.querySelector('input[type="date"]');
      due.value = '2026-12-20';
      due.dispatchEvent(new Event('input', { bubbles: true }));
      due.dispatchEvent(new Event('change', { bubbles: true }));
      form.requestSubmit();
    })()`);
    await new Promise((r) => setTimeout(r, 900));
    const todoDialogError = await browser.evalJs(`(() => {
      const d = document.querySelector('dialog[open].ai5-draft-dialog');
      if (!d) return { closed: true, error: null };
      return { closed: false, error: d.querySelector('.ai5-error')?.textContent || '' };
    })()`);
    await browser.evalJs(`document.querySelector('dialog[open].ai5-draft-dialog')?.close()`);

    if (!todoDialogError.closed && todoDialogError.error) {
      record('R2-03', 'Frontend-Backend Contract / AI Todo Flow', 'P1-High', 'BUG',
        'AI 助手「从回答创建待办」预填上限为 2000 字符，但后端 POST /api/todos 限制 priority_reason 为 1000 字符，导致长回答一键建待办直接报 400 且暴露英文字段名 priority_reason',
        { todoPrefillLen, dialogError: todoDialogError.error });
    } else {
      record('R2-03', 'Frontend-Backend Contract / AI Todo Flow', 'P1-High', 'PASS', 'AI createTodo succeeded on long reply', { todoPrefillLen, todoDialogError });
    }

    // ===== TEST R2-04: ai-ui.js requests missing X-ClassLens-Actor header (cross-tab account switch vulnerability) =====
    {
      const aiPostReqs = browser.apiRequests.filter((r) => r.method === 'POST' && (r.url.includes('/api/ai/') || r.url.includes('/api/todos')));
      const missingActor = aiPostReqs.filter((r) => !Object.keys(r.headers).some((k) => k.toLowerCase() === 'x-classlens-actor'));
      const businessGetReqs = browser.apiRequests.filter((r) => r.url.includes('/api/bootstrap'));
      const withActor = businessGetReqs.filter((r) => Object.keys(r.headers).some((k) => k.toLowerCase() === 'x-classlens-actor'));
      if (missingActor.length > 0 && withActor.length > 0) {
        record('R2-04', 'Frontend Auth / Cross-Tab Account Safety', 'P1-High', 'BUG',
          'public/ai-ui.js 所有 fetch 请求均未携带 X-ClassLens-Actor 请求头（与 business-ui.js 不一致），多标签切换账号后 AI 助手发消息/建待办/存草稿可能静默以另一账号身份提交',
          {
            businessRequestsWithActorHeader: withActor.length,
            aiRequestsMissingActorHeader: missingActor.length,
            sampleMissingUrls: missingActor.slice(0, 4).map((x) => `${x.method} ${new URL(x.url).pathname}`)
          });
      } else {
        record('R2-04', 'Frontend Auth / Cross-Tab Account Safety', 'P1-High', 'PASS', 'All AI requests include X-ClassLens-Actor', { missing: missingActor.length });
      }
    }

    // ===== TEST R2-05: Real AI Stop Generation mid-stream + Page Reload Persistence =====
    {
      mockLlm.setMode('slow');
      await browser.waitFor(`!document.querySelector('.ai5-send-button[type="submit"]')?.disabled`, 8000);
      await browser.evalJs(`(() => {
        const ta = document.querySelector('.ai5-prompt');
        ta.value = '请详细展开教学设计，测试中途停止';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.ai5-send-button[type="submit"]').click();
      })()`);
      await browser.waitFor(`!document.querySelector('.ai5-stop-button')?.hidden && document.querySelector('.ai5-messages')?.textContent?.includes('慢速流式首段输出')`, 8000);
      await browser.evalJs(`document.querySelector('.ai5-stop-button').click()`);
      await browser.waitFor(`document.querySelector('.ai5-stop-button')?.hidden && document.querySelector('.ai5-messages')?.textContent?.includes('已停止')`, 8000);
      // Reload and confirm stopped message persisted
      await browser.send('Page.reload', { ignoreCache: true });
      await browser.waitFor(`document.body.classList.contains('cl-workspace-ready') && (document.getElementById('cl-current-user')?.textContent || '').includes('界面校管')`, 10000);
      await browser.evalJs(`document.querySelector('#nav-list .nav-btn[data-view="ai-chat"]').click()`);
      await browser.waitFor(`document.querySelector('.ai5-messages')?.textContent?.includes('慢速流式首段输出')`, 10000);
      mockLlm.setMode('long1500');
      record('R2-05', 'AI Streaming & Stop UI Chain', 'P1-High', 'PASS', '真实浏览器中 AI 流式输出、点击停止按钮及刷新恢复均正常', {});
    }

    // ===== TEST R2-06: Frontend CSV formula injection check (downloadTableCsv) =====
    {
      await browser.evalJs(`(() => {
        const origCreate = URL.createObjectURL;
        URL.createObjectURL = (blob) => {
          window.__lastBlob = blob;
          return origCreate.call(URL, blob);
        };
        return true;
      })()`);
      await browser.evalJs(`document.querySelector('#nav-list .nav-btn[data-view="class-analysis"]').click()`);
      await browser.waitFor(`Boolean(window.__lastHeatmap && window.__lastHeatmap.rows?.length)`, 8000);
      const exportCheck = await browser.evalJs(`(async () => {
        const btn = document.querySelector('button[data-heatmap-export]');
        if (btn) btn.click();
        else throw Error('visible heatmap export button missing');
        for(let i=0;i<50&&!window.__lastBlob;i++)await new Promise(r=>setTimeout(r,100));
        if (!window.__lastBlob) return { btnInDom: Boolean(btn), captured: false };
        const txt = await window.__lastBlob.text();
        return { btnInDom: Boolean(btn), captured: true, hasRawFormula: txt.includes('"=1+1测试"'), snippet: txt.slice(0, 260) };
      })()`);
      if (!exportCheck.captured || exportCheck.hasRawFormula || !exportCheck.snippet.includes("'=1+1测试")) {
        record('R2-06', 'Frontend Security / CSV Formula Injection', 'P2-Medium', 'BUG',
          '前端热力图导出 downloadTableCsv 未转义以 =/+/-/@ 开头的单元格，导出学生姓名 "=1+1测试" 时未加单引号防护，存在表格公式注入风险（与服务端 exportReportToCsv 策略不一致）',
          exportCheck);
      } else {
        record('R2-06', 'Frontend Security / CSV Formula Injection', 'P2-Medium', 'PASS', 'Frontend CSV formula check', exportCheck);
      }
    }

    // ===== TEST R2-07: Report Export <a href> navigates entire window to raw JSON error when session expires =====
    {
      // Simulate session expired (logout via fetch without UI reload) and click a real report export link
      await browser.evalJs(`window.app.navigate('reports')`);
      await new Promise((r) => setTimeout(r, 600));
      const exportHref = await browser.evalJs(`document.querySelector('button[data-cl-download*="/api/reports/export"]')?.getAttribute('data-cl-download') || null`);
      let rawJsonScreen = null;
      assert.ok(exportHref,'real report download button is required');
      if (exportHref) {
        await browser.evalJs(`window.__lastBlob=null;document.querySelector('button[data-cl-download*="/api/reports/export"]').click()`);
        await browser.waitFor(`Boolean(window.__lastBlob && window.__lastBlob.size > 0)`,5000);
        assert.ok(await browser.evalJs(`(async()=>{const b=new Uint8Array(await window.__lastBlob.arrayBuffer());return b[0]===80&&b[1]===75})()`),'successful Word download must produce real DOCX zip bytes');
        await browser.evalJs(`window.__oldDownloadFetch=window.classlensFetch;window.classlensFetch=(url,opts)=>{if(String(url).includes('/api/reports/export')){const err=Error('隐私校验已拦截');err.status=422;throw err}return window.__oldDownloadFetch(url,opts)};document.querySelector('button[data-cl-download*="/api/reports/export"]').click()`);
        await browser.waitFor(`document.getElementById('toast').textContent.includes('隐私校验已拦截')`,5000);
        assert.equal(await browser.evalJs(`location.pathname`),'/');
        await browser.evalJs(`window.classlensFetch=window.__oldDownloadFetch;delete window.__oldDownloadFetch`);
        // Logout server-side via cookie-authenticated call, then click the anchor link like a teacher whose session timed out!
        await browser.evalJs(`fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })`);
        await browser.evalJs(`document.querySelector('button[data-cl-download*="/api/reports/export"]').click()`);
        await new Promise((r) => setTimeout(r, 800));
        rawJsonScreen = await browser.evalJs(`({ href: location.href, text: document.body.innerText.slice(0, 200) })`);
      }
      if (!rawJsonScreen || rawJsonScreen.href.includes('/api/') || rawJsonScreen.text.includes('"AUTH_REQUIRED"')) {
        record('R2-07', 'Desktop WebView2 UX / Export Navigation Trap', 'P2-Medium', 'BUG',
          '报告导出与数据备份使用裸 <a href="/api/..."> 跳转；当登录失效或隐私检查 422 拦截时，整个窗口（含无返回栏的 WebView2 桌面端）直接跳到原始 JSON 报错页面且无法返回工作台',
          { exportHref, navigatedTo: rawJsonScreen });
      } else {
        record('R2-07', 'Desktop WebView2 UX / Export Navigation Trap', 'P2-Medium', 'PASS', 'Export link handled gracefully', { exportHref, rawJsonScreen });
      }
    }

    // ===== TEST R2-08: Subject Teacher UI Full Click-Through (Menu Isolation + Error Check) =====
    {
      await browser.send('Page.navigate', { url: srv.url + '/' });
      await browser.waitFor(`Boolean(document.querySelector('#cl-auth-form[data-auth-mode="login"]'))`, 10000);
      const beforeFailCount = browser.failedRequests.length;
      const beforeConsoleErrCount = browser.consoleErrors.length;
      const beforePageExcCount = browser.pageExceptions.length;

      await browser.evalJs(`(() => {
        const f = document.querySelector('#cl-auth-form');
        const set = (n, v) => { const el = f.querySelector('[name="' + n + '"]'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
        set('username', 'uit1');
        set('password', 'UiT1!Pass#2026');
        f.querySelector('button[type="submit"]').click();
      })()`);
      await browser.waitFor(`document.body.classList.contains('cl-authenticated') && (document.getElementById('cl-current-user')?.textContent || '').includes('数学老师')`, 10000);

      const tViews = await browser.evalJs(`Array.from(document.querySelectorAll('#nav-list .nav-btn[data-view]')).filter(b => !b.hidden && getComputedStyle(b).display !== 'none').map(b => b.dataset.view)`);
      const hiddenBlocked = !tViews.includes('class-affairs') && !tViews.includes('communications');
      for (const v of tViews) {
        await browser.evalJs(`document.querySelector('#nav-list .nav-btn[data-view="${v}"]')?.click()`);
        await new Promise((r) => setTimeout(r, 400));
      }
      const newApiFails = browser.failedRequests.slice(beforeFailCount);
      const newConsoleErrs = browser.consoleErrors.slice(beforeConsoleErrCount);
      const newPageExcs = browser.pageExceptions.slice(beforePageExcCount);

      if (!hiddenBlocked || newApiFails.length > 0 || newPageExcs.length > 0) {
        record('R2-08', 'Subject Teacher UI Walk-Through', 'P1-High', 'BUG',
          '学科教师遍历全部可见页面时触发异常接口报错或菜单隔离异常',
          { visibleViews: tViews, hiddenBlocked, newApiFails, newConsoleErrs, newPageExcs });
      } else {
        record('R2-08', 'Subject Teacher UI Walk-Through', 'P1-High', 'PASS',
          `学科教师 ${tViews.length} 个可见视图全部零报错遍历（班级事务/家校沟通已隐藏）`,
          { visibleViews: tViews, hiddenBlocked });
      }
    }

    // ===== TEST R2-09: Non-customer copy, replay button, localStorage business leak summary =====
    {
      const ok = copyHits.length === 0 && replayCount === 0 && xssResult.lsKeys.length === 0;
      record('R2-09', 'Customer Copy / Replay Button / Browser Storage Hygiene', 'P2-Medium', ok ? 'PASS' : 'BUG',
        ok ? `全视图实机渲染非正式文案 0 处、重播动画按钮 0 处、localStorage 业务残留 0 项` : '发现非正式文案、重播按钮或浏览器本地存储残留',
        { viewsScanned: views.length, copyHits, replayCount, lsKeys: xssResult.lsKeys, ssKeys: xssResult.ssKeys });
    }

    console.log('\n=== ROUND 2 SUMMARY ===');
    const bugs = results.filter((r) => r.status === 'BUG');
    console.log(`Total probes: ${results.length} | BUGS reproduced: ${bugs.length} | PASS: ${results.length - bugs.length}`);
    console.log('Console errors total:', browser.consoleErrors.length, 'Page exceptions total:', browser.pageExceptions.length);
    assert.equal(bugs.length,0,'Confirmed frontend regression remains');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) await srv.stop().catch(() => {});
    await mockLlm.close().catch(() => {});
    // Edge may release its temporary Crashpad files just after the browser exits.
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

run().catch((e) => {
  console.error('Fatal Round 2 error:', e);
  process.exit(1);
});
