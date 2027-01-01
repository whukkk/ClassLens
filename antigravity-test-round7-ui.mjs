import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const AUDIT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.join(AUDIT_ROOT, 'server', 'server.cjs');
const EDGE_EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const require = createRequire(import.meta.url);
const aiOffice = require(path.join(AUDIT_ROOT, 'server', 'ai-office.cjs'));

const results = [];
function record(id, area, severity, status, title, details) {
  results.push({ id, area, severity, status, title, details });
  console.log(`[${status}] ${id} (${severity}) ${title}`);
  console.log('   ->', JSON.stringify(details));
}

function makeZipBuffer(entries) {
  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : (n >>> 1);
    return n >>> 0;
  });
  const crc32 = (b) => {
    let crc = 0xffffffff;
    for (const n of b) crc = (crc >>> 8) ^ crcTable[(crc ^ n) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  };
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const n = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    local.push(h, n, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += h.length + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

function makeSimpleXlsx({ sheetXml, sharedStringsXml = null, workbookPr = '', stylesXml = null }) {
  const ctParts = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
  ];
  const rels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
  ];
  const files = {
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${workbookPr}<sheets><sheet name="成绩表" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/worksheets/sheet1.xml': sheetXml
  };
  if (sharedStringsXml) {
    ctParts.push('<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>');
    rels.push('<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>');
    files['xl/sharedStrings.xml'] = sharedStringsXml;
  }
  if (stylesXml) {
    ctParts.push('<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>');
    rels.push('<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>');
    files['xl/styles.xml'] = stylesXml;
  }
  files['[Content_Types].xml'] = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${ctParts.join('')}</Types>`;
  files['xl/_rels/workbook.xml.rels'] = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`;
  return makeZipBuffer(files);
}

function startDualMockLlms() {
  const mk = (tag) => new Promise((resolve) => {
    const requests = [];
    const srv = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = JSON.parse(rawBody); } catch {}
      requests.push({ url: req.url, body });
      if (req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: `mock-${tag}` }] }));
        return;
      }
      const lastUser = (body?.messages || []).filter((m) => m.role === 'user').at(-1)?.content || '';
      const lastText = typeof lastUser === 'string' ? lastUser : JSON.stringify(lastUser);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      if (lastText.includes('TRIGGER_TODO_PROPOSAL')) {
        const args = JSON.stringify({ title: '期中压轴题错因复盘', description: '整理函数与导数典型错题并在周三讲评', dueDate: '2026-12-28', priority: 'HIGH' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '已为您整理了一条待确认待办草稿。', tool_calls: [{ index: 0, type: 'function', function: { name: 'classlens_draft_todo', arguments: args } }] }, finish_reason: 'tool_calls' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (lastText.includes('TRIGGER_SLOW_STREAM')) {
        let closed = false;
        req.on('close', () => { closed = true; });
        for (let i = 1; i <= 40; i++) {
          if (closed || res.writableEnded) break;
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: `慢流片段${i}、` } }] }) + '\n\n');
          await new Promise((r) => setTimeout(r, 140));
        }
        if (!closed && !res.writableEnded) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        }
        return;
      }
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: `[${tag}] 已收到问题并回复。` }, finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => resolve({
      port: srv.address().port,
      requests,
      close: () => new Promise((r) => srv.close(r))
    }));
  });
  return Promise.all([mk('A'), mk('B')]);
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
  const deadline = Date.now() + 25000;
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
            const t = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 6000);
            child.once('exit', () => { clearTimeout(t); resolve(); });
          });
        }
      };
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Server start timeout: ' + stderr);
}

class EdgeBrowser {
  constructor(proc, debugPort, userDataDir) {
    this.proc = proc; this.debugPort = debugPort; this.userDataDir = userDataDir;
  }
  static async launch(userDataDir) {
    const proc = spawn(EDGE_EXE, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900', 'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Edge launch timeout: ' + stderr)), 15000);
      proc.stderr.on('data', (d) => {
        stderr += d.toString();
        const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Edge exited (${code}): ${stderr}`)); });
    });
    return new EdgeBrowser(proc, port, userDataDir);
  }
  async newPage(url = 'about:blank') {
    const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
    const target = await res.json();
    return CdpPage.connect(target.webSocketDebuggerUrl, target.id, this.debugPort);
  }
  async close() {
    try { this.proc.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
}

class CdpPage {
  constructor(ws, targetId, debugPort) {
    this.ws = ws; this.targetId = targetId; this.debugPort = debugPort;
    this.seq = 0; this.pending = new Map(); this.errors = []; this.dialogs = []; this.dialogAccept = true;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const txt = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.errors.push('console.error: ' + txt);
      } else if (msg.method === 'Page.javascriptDialogOpening') {
        this.dialogs.push({ type: msg.params.type, message: msg.params.message });
        this.send('Page.handleJavaScriptDialog', { accept: this.dialogAccept }).catch(() => {});
      }
    });
  }
  static async connect(wsUrl, targetId, debugPort) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', (e) => reject(new Error('WS error: ' + e.message)), { once: true });
    });
    const p = new CdpPage(ws, targetId, debugPort);
    await p.send('Page.enable');
    await p.send('Runtime.enable');
    await p.send('DOM.enable');
    return p;
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 25000);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor(() => document.readyState === 'complete', 12000);
  }
  async eval(fnOrExpr) {
    const expr = typeof fnOrExpr === 'function' ? `(${fnOrExpr.toString()})()` : fnOrExpr;
    const res = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error('Eval exception: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    return res.result?.value;
  }
  async waitFor(fnOrExpr, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try { const val = await this.eval(fnOrExpr); if (val) return val; } catch {}
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error('waitFor timeout: ' + String(fnOrExpr).slice(0, 140));
  }
  async close() {
    try { this.ws.close(); } catch {}
    await fetch(`http://127.0.0.1:${this.debugPort}/json/close/${this.targetId}`).catch(() => {});
  }
}

class Client {
  constructor(baseUrl) { this.baseUrl = baseUrl; this.cookie = ''; }
  async req(method, urlPath, body = undefined) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && method !== 'HEAD') headers.Origin = this.baseUrl;
    let payload;
    if (body !== undefined && typeof body !== 'string') { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    else payload = body;
    const res = await fetch(this.baseUrl + urlPath, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) { const m = sc.match(/classlens_session=([^;]*)/); if (m) this.cookie = m[1] ? `classlens_session=${m[1]}` : ''; }
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null;
    if ((res.headers.get('content-type') || '').includes('application/json')) { try { json = JSON.parse(text); } catch {} }
    return { status: res.status, headers: res.headers, buf, text, json };
  }
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'classlens-agy-r7ui-'));
  const dataDir = path.join(tmpRoot, 'data');
  const edgeDir = path.join(tmpRoot, 'edge-profile');
  const [llmA, llmB] = await startDualMockLlms();
  let srv = null, browser = null;

  try {
    srv = await startServer(dataDir, { CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS: `${llmA.port},${llmB.port}` });
    const admin = new Client(srv.url);

    // Setup school, 2 classes, proper RBAC chain (admin -> grade_lead -> homeroom_teacher -> subject_teacher)
    assert.equal((await admin.req('POST', '/api/auth/setup', {
      username: 'r7admin', password: 'R7!AdminPass#2026', confirmPassword: 'R7!AdminPass#2026',
      displayName: '七轮校管', organization: '启明中学', gradeName: '高一',
      classNames: ['高一(1)班', '高一(2)班']
    })).status, 200);
    assert.equal((await admin.req('POST', '/api/auth/users', {
      username: 'r7gl', password: 'R7!GlPass#2026', confirmPassword: 'R7!GlPass#2026',
      displayName: '高一组长', role_code: 'grade_lead', allowed_grades: ['高一']
    })).status, 200);
    const gl = new Client(srv.url);
    assert.equal((await gl.req('POST', '/api/auth/login', { username: 'r7gl', password: 'R7!GlPass#2026' })).status, 200);
    assert.equal((await gl.req('POST', '/api/auth/users', {
      username: 'r7hr1', password: 'R7!Hr1Pass#2026', confirmPassword: 'R7!Hr1Pass#2026',
      displayName: '一班班管', role_code: 'homeroom_teacher', allowed_classes: ['高一(1)班']
    })).status, 200);
    const hr1 = new Client(srv.url);
    assert.equal((await hr1.req('POST', '/api/auth/login', { username: 'r7hr1', password: 'R7!Hr1Pass#2026' })).status, 200);
    assert.equal((await hr1.req('POST', '/api/auth/users', {
      username: 'r7t1', password: 'R7!T1Pass#2026', confirmPassword: 'R7!T1Pass#2026',
      displayName: '一班数学师', role_code: 'subject_teacher', allowed_classes: ['高一(1)班'], allowed_subjects: ['数学']
    })).status, 200);

    // Seed tricky formula-like student name (valid chars, no control chars!) + regular student in class 2
    const st1 = (await admin.req('POST', '/api/students/roster', { name: '=SUM(1,2)&<测试>', no: '7001', className: '高一(1)班' })).json.student;
    const st2 = (await admin.req('POST', '/api/students/roster', { name: '林清远', no: '7002', className: '高一(1)班' })).json.student;
    const stC2 = (await admin.req('POST', '/api/students/roster', { name: '二班保密生', no: '7003', className: '高一(2)班' })).json.student;

    // Seed 2 exams for class 1 + 1 exclusive exam for class 2
    const ex1 = (await admin.req('POST', '/api/v45/intake/save', {
      title: '七轮第一次月考', date: '2026-09-20', type: '月考', classes: ['高一(1)班'],
      subjects: [{ name: '数学', full: 120 }],
      scores: [
        { uid: st1.student_uid, subject: '数学', status: 'PRESENT', score: 92 },
        { uid: st2.student_uid, subject: '数学', status: 'PRESENT', score: 108 }
      ]
    })).json.exam;
    assert.equal((await admin.req('POST', '/api/v45/intake/questions', {
      examId: ex1.exam_id,
      items: [{ uid: st1.student_uid, subject: '数学', questionNo: '18', questionType: '解答题', knowledgePoint: '函数单调性', score: 6, fullScore: 12 }]
    })).status, 200);
    const ex2 = (await admin.req('POST', '/api/v45/intake/save', {
      title: '七轮第二次月考', date: '2026-10-25', type: '月考', classes: ['高一(1)班'],
      subjects: [{ name: '数学', full: 120 }],
      scores: [
        { uid: st1.student_uid, subject: '数学', status: 'PRESENT', score: 104 },
        { uid: st2.student_uid, subject: '数学', status: 'PRESENT', score: 112 }
      ]
    })).json.exam;
    await admin.req('POST', '/api/v45/intake/save', {
      title: '高一二班专属物理测验', date: '2026-10-28', type: '周测', classes: ['高一(2)班'],
      subjects: [{ name: '物理', full: 100 }],
      scores: [{ uid: stC2.student_uid, subject: '物理', status: 'PRESENT', score: 88 }]
    });

    // Seed 2 local AI profiles (A & B) via API
    assert.equal((await admin.req('POST', '/api/ai/profiles', {
      name: '模拟服务A', baseUrl: `http://127.0.0.1:${llmA.port}/v1`, allowLocal: true,
      apiKey: 'sk-r7-mock-a', models: ['mock-A'], activeModel: 'mock-A', responseMode: 'stream'
    })).status, 201);
    assert.equal((await admin.req('POST', '/api/ai/profiles', {
      name: '模拟服务B', baseUrl: `http://127.0.0.1:${llmB.port}/v1`, allowLocal: true,
      apiKey: 'sk-r7-mock-b', models: ['mock-B'], activeModel: 'mock-B', responseMode: 'stream'
    })).status, 201);

    browser = await EdgeBrowser.launch(edgeDir);
    const page = await browser.newPage(srv.url);
    await page.waitFor(() => document.querySelector('#cl-login-form, #auth-username, form input[type="password"]'));

    // Login in real browser as r7admin
    await page.eval(`(async () => {
      const u = document.querySelector('input[autocomplete="username"], input[name="username"], #cl-login-user, input[type="text"]');
      const p = document.querySelector('input[type="password"]');
      u.value = 'r7admin'; u.dispatchEvent(new Event('input', { bubbles: true }));
      p.value = 'R7!AdminPass#2026'; p.dispatchEvent(new Event('input', { bubbles: true }));
      u.closest('form').requestSubmit();
    })()`);
    await page.waitFor(() => document.body.classList.contains('cl-authenticated') && window.app?.navigate);

    // =========================================================================
    // R7-UI-01: AI Chat Full Interactive Flow (Tool Proposal + Confirm + Idempotency
    //           + Mid-Stream Stop + Provider Switch Dialog History Isolation)
    // =========================================================================
    {
      await page.eval(() => window.app.navigate('ai-chat'));
      await page.waitFor(() => document.querySelector('.ai5-root textarea'));

      // 1. Explicitly select 模拟服务A (mock-A), enable tool toggle & trigger classlens_draft_todo proposal
      await page.waitFor(() => [...document.querySelectorAll('select.ai5-model-select option')].some(o=>o.textContent.includes('mock-A')));
      await page.eval(() => {
        const sel = document.querySelector('select.ai5-model-select');
        const optA = [...sel.options].find((o) => o.textContent.includes('mock-A'));
        sel.value = optA.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
        const chk = document.querySelector('.ai5-root input[type="checkbox"]');
        if (chk && !chk.checked) chk.click();
        const ta = document.querySelector('.ai5-root textarea');
        ta.value = '请帮我整理待办 TRIGGER_TODO_PROPOSAL';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.closest('form').requestSubmit();
      });
      await page.waitFor(() => !!document.querySelector('.ai5-tool-proposal button'));
      const todosBeforeConfirm = (await admin.req('GET', '/api/todos?scope=all')).json.todos.length;

      // 2. Open proposal confirmation modal -> pick class, subject, submit
      await page.eval(() => document.querySelector('.ai5-tool-proposal button').click());
      await page.waitFor(() => !!document.querySelector('dialog.ai5-draft-dialog[open]'));
      await page.eval(() => {
        const dlg = document.querySelector('dialog.ai5-draft-dialog[open]');
        const selects = [...dlg.querySelectorAll('select')];
        // cls & subject
        selects[0].value = '高一(1)班'; selects[0].dispatchEvent(new Event('change', { bubbles: true }));
        selects[1].value = '数学'; selects[1].dispatchEvent(new Event('change', { bubbles: true }));
        dlg.querySelector('form').requestSubmit();
      });
      await page.waitFor(() => !document.querySelector('dialog.ai5-draft-dialog[open]'));
      const todosAfter1 = (await admin.req('GET', '/api/todos?scope=all')).json.todos;

      // 3. Re-click same proposal confirm -> MUST deduplicate via ai_action_id!
      await page.eval(() => document.querySelector('.ai5-tool-proposal button').click());
      await page.waitFor(() => !!document.querySelector('dialog.ai5-draft-dialog[open]'));
      await page.eval(() => {
        const dlg = document.querySelector('dialog.ai5-draft-dialog[open]');
        const selects = [...dlg.querySelectorAll('select')];
        selects[0].value = '高一(1)班'; selects[1].value = '数学';
        dlg.querySelector('form').requestSubmit();
      });
      await page.waitFor(() => !document.querySelector('dialog.ai5-draft-dialog[open]'));
      const todosAfter2 = (await admin.req('GET', '/api/todos?scope=all')).json.todos;

      // 4. Slow stream -> click Stop Generation mid-stream
      await page.eval(() => {
        const ta = document.querySelector('.ai5-root textarea');
        ta.value = '请详细展开 TRIGGER_SLOW_STREAM';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.closest('form').requestSubmit();
      });
      await page.waitFor(() => {
        const btn = document.querySelector('.ai5-stop-button');
        const txt = document.querySelector('.ai5-root')?.textContent || '';
        return btn && !btn.hidden && txt.includes('慢流片段2');
      });
      await page.eval(() => document.querySelector('.ai5-stop-button').click());
      await page.waitFor(() => {
        const btn = document.querySelector('.ai5-stop-button');
        return btn && btn.hidden;
      });
      const stoppedShown = await page.eval(() => (document.querySelector('.ai5-root')?.textContent || '').includes('已停止'));

      // 5. Switch model dropdown to 模拟服务B -> send -> MUST pop confirmation dialog -> click 新建会话 -> old chat NOT leaked to llmB!
      const llmBCountBefore = llmB.requests.length;
      await page.eval(() => {
        const sel = document.querySelector('.ai5-root select');
        const optB = [...sel.options].find((o) => o.textContent.includes('mock-B') || o.textContent.includes('模拟服务B'));
        sel.value = optB.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
        const ta = document.querySelector('.ai5-root textarea');
        ta.value = '问服务B的新问题';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.closest('form').requestSubmit();
      });
      await page.waitFor(() => [...document.querySelectorAll('dialog[open]')].some((d) => d.textContent.includes('切换模型服务')));
      await page.eval(() => {
        const dlg = [...document.querySelectorAll('dialog[open]')].find((d) => d.textContent.includes('切换模型服务'));
        const okBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.includes('新建会话'));
        okBtn.click();
      });
      await page.waitFor(() => (document.querySelector('.ai5-root')?.textContent || '').includes('[B] 已收到问题并回复'));
      const bChatReqs = llmB.requests.slice(llmBCountBefore).filter((r) => r.url.includes('/chat/completions'));
      const oldHistoryLeakedToB = bChatReqs.some((r) => JSON.stringify(r.body).includes('TRIGGER_TODO_PROPOSAL') || JSON.stringify(r.body).includes('慢流片段'));

      const ok = todosBeforeConfirm === 0 && todosAfter1.length === 1 && todosAfter2.length === 1 && stoppedShown && bChatReqs.length === 1 && !oldHistoryLeakedToB;
      record('R7-UI-01', 'E2E UI / AI Chat Tool Proposal, Stop & Provider Isolation', 'P1-High', ok ? 'PASS' : 'BUG',
        ok ? 'AI 助手工具草稿确认、幂等去重、流式中断停止及跨模型商切换防历史串传全链路正常' : 'AI 助手端到端交互存在异常',
        { todosBeforeConfirm, todosAfter1: todosAfter1.length, todosAfter2: todosAfter2.length, stoppedShown, bChatReqs: bChatReqs.length, oldHistoryLeakedToB });
    }

    // =========================================================================
    // R7-UI-02: Teaching Center Full Lifecycle (Plan + Assignment + Assessment
    //           Mismatch Gate -> Auto Align Total -> Teacher Approve)
    // =========================================================================
    {
      await page.eval(() => window.app.navigate('teaching'));
      await page.waitFor(() => !!document.getElementById('pln-unit'));

      // Create teaching plan via UI form
      await page.eval(() => {
        document.getElementById('pln-cls').value = '高一(1)班';
        document.getElementById('pln-sub').value = '数学';
        document.getElementById('pln-unit').value = '函数单调性与最值专题';
        document.getElementById('pln-hrs').value = '4';
        document.getElementById('pln-obj').value = '掌握定义法证明单调性';
        document.getElementById('pln-unit').closest('form').requestSubmit();
      });
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('函数单调性与最值专题'));

      // Switch to assignments tab via real tab button click & create assignment
      await page.eval(() => [...document.querySelectorAll('.seg-tab')].find((b) => b.textContent.includes('分层作业')).click());
      await page.waitFor(() => !!document.getElementById('asg-title'));
      await page.eval(() => {
        document.getElementById('asg-cls').value = '高一(1)班';
        document.getElementById('asg-sub').value = '数学';
        document.getElementById('asg-title').value = '函数单调性分层作业';
        document.getElementById('asg-tasks').value = '【基础】课本习题1-3\n【提升】含参单调区间讨论';
        document.getElementById('asg-title').closest('form').requestSubmit();
      });
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('函数单调性分层作业'));

      // Create mismatched assessment (total=50, items sum=30) via API then exercise UI review/align/approve buttons!
      const asmRes = await admin.req('POST', '/api/teaching/assessments', {
        class_name: '高一(1)班', subject: '数学', title: '函数单调性小测', scope: '函数单调性',
        total_score: 50, duration_min: 20,
        items: [
          { no: '1', type: '解答题', points: 15, stem: '证明 f(x)=x^2 在 [0,+∞) 单调递增', answer: '设 0<=x1<x2...', analysis: '定义法作差', source_kind: '教师原创' },
          { no: '2', type: '解答题', points: 15, stem: '求 f(x)=2x+1 在 [1,3] 上的最大值', answer: '7', analysis: '单调递增端点取最值', source_kind: '教师原创' }
        ]
      });
      assert.equal(asmRes.status, 200, asmRes.text);
      await page.eval(() => [...document.querySelectorAll('.seg-tab')].find((b) => b.textContent.includes('出题与试卷审核')).click());
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('函数单调性小测'));

      const stateBeforeAlign = await page.eval(() => {
        const approveBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('教师人工审核通过'));
        const alignBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('一键对齐总分为 30 分'));
        return { approveDisabled: !!approveBtn?.disabled, hasAlignBtn: !!alignBtn };
      });
      await page.eval(() => {
        const alignBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('一键对齐总分为 30 分'));
        alignBtn.click();
      });
      await page.waitFor(() => {
        const approveBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('教师人工审核通过'));
        return approveBtn && !approveBtn.disabled;
      });
      await page.eval(() => {
        const approveBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('教师人工审核通过'));
        approveBtn.click();
      });
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('教师已审定 ✓'));
      const approvedInApi = (await admin.req('GET', '/api/teaching/assessments?className=' + encodeURIComponent('高一(1)班'))).json.assessments.some((a) => a.title === '函数单调性小测' && a.teacher_approved === true && a.total_score === 30);

      const ok = stateBeforeAlign.approveDisabled && stateBeforeAlign.hasAlignBtn && approvedInApi;
      record('R7-UI-02', 'E2E UI / Teaching Center Plan, Assignment & Assessment Review Gate', 'P1-High', ok ? 'PASS' : 'BUG',
        ok ? '教学中心计划/分层作业/测评总分冲突拦截 → 一键对齐 → 人工审定全流程正常' : '教学中心审定或交互存在异常',
        { stateBeforeAlign, approvedInApi });
    }

    // =========================================================================
    // R7-UI-03: Multi-Exam Analysis + Frontend v43OpenExport (xlsx/docx/csv/html)
    //           + Server /api/reports/export Roundtrip & Formula/XSS Safety
    // =========================================================================
    {
      await page.eval(() => window.app.navigate('class-analysis'));
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('班级成绩分析'));

      // Switch to multi-exam mode -> open picker -> pick both exams
      await page.eval(() => window.app.v44SetMode('multi'));
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('多次考试综合分析'));
      await page.eval(() => window.app.v44OpenPicker());
      await page.waitFor(() => !!document.querySelector('dialog[open] input[type="checkbox"]'));
      await page.eval(() => {
        const dlg = document.querySelector('dialog[open]');
        for (const box of dlg.querySelectorAll('input[type="checkbox"]')) {
          if (!box.checked) box.click();
        }
        const okBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.includes('应用') || b.textContent.includes('确认') || b.classList.contains('btn-primary'));
        okBtn.click();
      });
      await page.waitFor(() => !!document.querySelector('#v44-papers'));

      // Intercept Blob URLs created by v43OpenExport for xlsx, docx, csv, html with real-name detail
      const exportResults = await page.eval(`(async () => {
        const captured = {};
        const origCreate = URL.createObjectURL;
        const origClick = HTMLAnchorElement.prototype.click;
        let lastBlob = null;
        URL.createObjectURL = (b) => { lastBlob = b; return origCreate.call(URL, b); };
        HTMLAnchorElement.prototype.click = function() {};
        try {
          for (const fmt of ['xlsx', 'docx', 'csv', 'html']) {
            lastBlob = null;
            window.app.v43OpenExport();
            await new Promise((r) => setTimeout(r, 80));
            const dlg = document.querySelector('dialog.v43-export[open]');
            const fmtBtns = [...dlg.querySelectorAll('.v43-format')];
            const idxMap = { html: 0, xlsx: 1, docx: 2, pdf: 3, csv: 4 };
            fmtBtns[idxMap[fmt]].click();
            const privacySel = dlg.querySelector('select[aria-label="学生明细导出范围"]');
            privacySel.value = 'name'; privacySel.dispatchEvent(new Event('change', { bubbles: true }));
            const saveBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.includes('确认导出'));
            saveBtn.click();
            const deadline = Date.now() + 8000;
            while (!lastBlob && Date.now() < deadline) await new Promise((r) => setTimeout(r, 60));
            if (!lastBlob) throw new Error('No blob captured for ' + fmt);
            const ab = await lastBlob.arrayBuffer();
            const u8 = new Uint8Array(ab);
            let b64 = '';
            for (let i = 0; i < u8.length; i += 8192) b64 += String.fromCharCode(...u8.subarray(i, i + 8192));
            captured[fmt] = { size: ab.byteLength, b64: btoa(b64) };
          }
          // Roundtrip test: parse our own v43Xlsx through window.v45Spreadsheet!
          const rawXlsx = Uint8Array.from(atob(captured.xlsx.b64), (c) => c.charCodeAt(0));
          const parsedSheets = await window.v45Spreadsheet(new File([rawXlsx], 'multi-export.xlsx'));
          captured.xlsxSheetNames = parsedSheets.map((s) => s.name);
          captured.xlsxStudentSheetFound = parsedSheets.some((s) => s.rows.some((r) => r.some((cell) => String(cell).includes('=SUM(1,2)&<测试>'))));
          return captured;
        } finally {
          URL.createObjectURL = origCreate;
          HTMLAnchorElement.prototype.click = origClick;
        }
      })()`);

      const feXlsxBuf = Buffer.from(exportResults.xlsx.b64, 'base64');
      const feDocxBuf = Buffer.from(exportResults.docx.b64, 'base64');
      const feCsvTxt = Buffer.from(exportResults.csv.b64, 'base64').toString('utf8');
      const feHtmlTxt = Buffer.from(exportResults.html.b64, 'base64').toString('utf8');

      // Validate frontend v43Xlsx & v43Docx through backend strict OOXML parser ai-office.cjs!
      const feXlsxOffice = aiOffice.extractOffice(feXlsxBuf, 'xlsx');
      const feDocxOffice = aiOffice.extractOffice(feDocxBuf, 'docx');
      const feCsvFormulaNeutralized = feCsvTxt.includes(`"'=SUM(1,2)&<测试>"`);
      const feHtmlEscaped = feHtmlTxt.includes('&lt;测试&gt;') && !feHtmlTxt.includes('<测试>');

      // Also validate server /api/reports/export for all 4 formats (excel/word/csv/html) on student_report!
      const qs = `type=student_report&examId=${encodeURIComponent(ex2.exam_id)}&studentUid=${encodeURIComponent(st1.student_uid)}&className=${encodeURIComponent('高一(1)班')}`;
      const srvXlsx = await admin.req('GET', `/api/reports/export?${qs}&format=excel`);
      const srvDocx = await admin.req('GET', `/api/reports/export?${qs}&format=word`);
      const srvCsv = await admin.req('GET', `/api/reports/export?${qs}&format=csv`);
      const srvHtml = await admin.req('GET', `/api/reports/export?${qs}&format=html`);
      const srvXlsxOffice = aiOffice.extractOffice(srvXlsx.buf, 'xlsx');
      const srvDocxOffice = aiOffice.extractOffice(srvDocx.buf, 'docx');
      const srvCsvNeutralized = srvCsv.text.includes(`'=SUM(1,2)&<测试>`) || !srvCsv.text.includes(`"=SUM(1,2)&<测试>"`);
      const srvHtmlEscaped = srvHtml.text.includes('&lt;测试&gt;') && !srvHtml.text.includes('<测试>');

      const ok = exportResults.xlsxSheetNames.length >= 7 && exportResults.xlsxStudentSheetFound &&
        feXlsxOffice.text.includes('=SUM(1,2)&<测试>') && feDocxOffice.text.includes('=SUM(1,2)&<测试>') &&
        feCsvFormulaNeutralized && feHtmlEscaped &&
        srvXlsx.status === 200 && srvDocx.status === 200 && srvCsv.status === 200 && srvHtml.status === 200 &&
        srvXlsxOffice.text.includes('=SUM(1,2)&<测试>') && srvDocxOffice.text.includes('=SUM(1,2)&<测试>') &&
        srvCsvNeutralized && srvHtmlEscaped;

      record('R7-UI-03', 'E2E Export & OOXML Roundtrip / Multi-Exam & Report Center (4 Formats)', 'P1-High', ok ? 'PASS' : 'BUG',
        ok ? '多考综合分析与报告中心 4 种导出格式（XLSX/DOCX/CSV/HTML）均通过 OOXML 结构回环、公式注入中和与 HTML 转义校验' : '导出文件结构、公式中和或 XSS 转义存在问题',
        {
          feSheets: exportResults.xlsxSheetNames,
          feCsvFormulaNeutralized, feHtmlEscaped,
          srvStatuses: [srvXlsx.status, srvDocx.status, srvCsv.status, srvHtml.status],
          srvCsvNeutralized, srvHtmlEscaped
        });
    }

    // =========================================================================
    // R7-UI-04: Student Profile E2E (Growth Note Forbidden Label Gate + Local
    //           Approved Assessment Matcher + Practice URL Guard + Paper CRUD)
    // =========================================================================
    {
      await page.eval(`(async () => { await window.app.setActiveExam(${JSON.stringify(ex1.exam_id)}); await window.app.navigate('students', { studentUid: ${JSON.stringify(st1.student_uid)} }); })()`);
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('个性化成长记录时间轴'));

      // 1. Forbidden derogatory word '笨' MUST be rejected on growth-notes!
      const badGrowth = await admin.req('POST', `/api/students/${st1.student_uid}/growth-notes`, { category: '课堂表现', content: '这名学生太笨了学不会' });
      const goodGrowth = await admin.req('POST', `/api/students/${st1.student_uid}/growth-notes`, { category: '课堂表现', content: '本节函数单调性定义推导清晰，能独立完成板演。' });
      // 2. Practice with javascript: URL MUST be rejected; https: accepted
      const badPrac = await admin.req('POST', `/api/students/${st1.student_uid}/practices`, { title: '测试', questionType: '解答题', subject: '数学', content: '内容', sourceUrl: 'javascript:alert(1)' });
      // 3. Re-render student profile & click '在本地试卷中查找' -> MUST match the approved assessment from R7-UI-02!
      await page.eval(() => window.app.renderCurrentView());
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('函数单调性定义推导清晰'));
      await page.eval(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '在本地试卷中查找');
        btn.click();
      });
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('函数单调性小测 · 第 1 题'));
      await page.eval(() => {
        const addBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '加入学生练习记录');
        addBtn.click();
      });
      await page.waitFor(() => (document.getElementById('page-root')?.textContent || '').includes('函数单调性小测 第 1 题'));

      const ok = badGrowth.status === 400 && goodGrowth.status === 200 && badPrac.status === 400;
      record('R7-UI-04', 'E2E UI / Student Profile Growth Guard & Local Assessment Practice Matching', 'P2-Medium', ok ? 'PASS' : 'BUG',
        ok ? '学生档案成长观察贬损词拦截、本地已审试卷同题型匹配加入练习与危险来源 URL 拦截全部正常' : '学生档案交互或安全门禁异常',
        { badGrowthStatus: badGrowth.status, goodGrowthStatus: goodGrowth.status, badPracStatus: badPrac.status });
    }

    // =========================================================================
    // R7-UI-05: Spreadsheet Compatibility Matrix in Real Edge — Microsoft Excel
    //           Chinese Pinyin Phonetic Run (<rPh><t>) Corruption Probe +
    //           date1904 / richText / CSV Multiline / Hidden / Formula Rejection
    // =========================================================================
    {
      // 1. REAL Microsoft Excel Windows Chinese IME <rPh><t> phonetic annotation in sharedStrings & inlineStr!
      const phoneticXlsx = makeSimpleXlsx({
        sharedStringsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
          <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
            <si><t>学号</t><rPh sb="0" eb="2"><t>XUEHAO</t></rPh><phoneticPr fontId="1" type="noConversion"/></si>
            <si><t>姓名</t><rPh sb="0" eb="2"><t>XINGMING</t></rPh><phoneticPr fontId="1" type="noConversion"/></si>
            <si><t>张三</t><rPh sb="0" eb="2"><t>ZHANGSAN</t></rPh><phoneticPr fontId="1" type="noConversion"/></si>
            <si><r><t>数学</t></r><r><t>(120)</t></r><rPh sb="0" eb="2"><t>SHUXUE</t></rPh><phoneticPr fontId="1" type="noConversion"/></si>
          </sst>`,
        sheetXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
          <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <sheetData>
              <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="inlineStr"><is><t>班级</t><rPh sb="0" eb="2"><t>BANJI</t></rPh></is></c></row>
              <row r="2"><c r="A2" t="inlineStr"><is><t>7009</t></is></c><c r="B2" t="s"><v>2</v></c><c r="C2"><v>98</v></c><c r="D2" t="inlineStr"><is><t>高一(1)班</t><rPh sb="0" eb="4"><t>GAOYIBAN</t></rPh></is></c></row>
            </sheetData>
          </worksheet>`
      });
      // Compare backend ai-office.cjs (extractWorkbook) vs frontend window.v45Spreadsheet on the EXACT SAME Excel file!
      const backendParsed = aiOffice.extractWorkbook(phoneticXlsx);

      // 2. Date1904 + valid rich text + negative guards (hidden row, hidden col, formula, error cell, dup coord, DOCTYPE)
      const date1904Xlsx = makeSimpleXlsx({
        workbookPr: '<workbookPr date1904="1"/>',
        stylesXml: `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
        sheetXml: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="1"><v>1</v></c><c r="B1"><v>95</v></c></row></sheetData></worksheet>`
      });
      const hiddenRowXlsx = makeSimpleXlsx({
        sheetXml: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1" hidden="1"><c r="A1"><v>100</v></c></row></sheetData></worksheet>`
      });
      const formulaXlsx = makeSimpleXlsx({
        sheetXml: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>SUM(B1:C1)</f><v>90</v></c></row></sheetData></worksheet>`
      });
      const dupCoordXlsx = makeSimpleXlsx({
        sheetXml: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="B1"><v>1</v></c><c r="A1"><v>2</v></c></row></sheetData></worksheet>`
      });

      const matrix = await page.eval(`(async () => {
        const b64ToFile = (b64, name) => new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name);
        const tryParse = async (b64, name) => {
          try { return { ok: true, sheets: await window.v45Spreadsheet(b64ToFile(b64, name)) }; }
          catch (e) { return { ok: false, error: e.message }; }
        };
        const phonetic = await tryParse(${JSON.stringify(phoneticXlsx.toString('base64'))}, 'phonetic.xlsx');
        const date1904 = await tryParse(${JSON.stringify(date1904Xlsx.toString('base64'))}, 'date1904.xlsx');
        const hiddenRow = await tryParse(${JSON.stringify(hiddenRowXlsx.toString('base64'))}, 'hidden.xlsx');
        const formula = await tryParse(${JSON.stringify(formulaXlsx.toString('base64'))}, 'formula.xlsx');
        const dupCoord = await tryParse(${JSON.stringify(dupCoordXlsx.toString('base64'))}, 'dup.xlsx');
        const csvMulti = window.v45CsvRead('\uFEFF学号,姓名,备注\\r\\n7001,"张""三""","第一行\\n第二行"\\r\\n');
        let csvUnclosedErr = '';
        try { window.v45CsvRead('学号,姓名\\n7001,"未闭合'); } catch (e) { csvUnclosedErr = e.message; }
        return { phonetic, date1904, hiddenRow, formula, dupCoord, csvMulti, csvUnclosedErr };
      })()`);

      const fePhoneticRows = matrix.phonetic.sheets?.[0]?.rows || [];
      const bePhoneticRows = backendParsed.sheets?.[0]?.rows || [];
      const feCorruptedPinyin = JSON.stringify(fePhoneticRows).includes('ZHANGSAN') || JSON.stringify(fePhoneticRows).includes('XUEHAO') || JSON.stringify(fePhoneticRows).includes('GAOYIBAN');
      const beClean = bePhoneticRows[0]?.[0] === '学号' && bePhoneticRows[1]?.[1] === '张三' && bePhoneticRows[0]?.[2] === '数学(120)' && bePhoneticRows[1]?.[3] === '高一(1)班';
      const otherMatrixOk = matrix.date1904.ok && matrix.date1904.sheets[0].rows[0][0] === '1904-01-02' &&
        !matrix.hiddenRow.ok && !matrix.formula.ok && !matrix.dupCoord.ok &&
        matrix.csvMulti[1][1] === '张"三"' && matrix.csvMulti[1][2] === '第一行\n第二行' && !!matrix.csvUnclosedErr;

      if (feCorruptedPinyin) {
        record('R7-UI-05', 'File Compatibility / Excel Chinese IME Phonetic Run (<rPh><t>) Corruption in v45Spreadsheet', 'P1-High', 'BUG',
          '前端成绩表解析器 window.v45Spreadsheet (public/index.html:7257, 7288) 使用 getElementsByTagNameNS("*","t") 递归读取所有后代 <t>，未排除微软中文 Excel 拼音注音节点 <rPh><t>，导致教师导入真实中文 Excel 时表头、姓名、班级与学科全部被拼入拼音乱码（如 "张三ZHANGSAN"、"高一(1)班GAOYIBAN"），与后端 server/ai-office.cjs 行为不一致',
          { frontendParsedRows: fePhoneticRows, backendParsedRows: bePhoneticRows, backendClean: beClean, otherMatrixChecksPassed: otherMatrixOk });
      } else {
        record('R7-UI-05', 'File Compatibility / Spreadsheet & CSV Compatibility Matrix', 'P1-High', otherMatrixOk ? 'PASS' : 'BUG',
          'Spreadsheet compatibility matrix verified', { fePhoneticRows, bePhoneticRows, otherMatrixOk });
      }
    }

    // =========================================================================
    // R7-UI-06: Global Search (Ctrl+K) RBAC Isolation in Browser as subject_teacher
    //           (Verify Class 2 Exam & Student Never Leak via Search API/UI)
    // =========================================================================
    {
      const t1 = new Client(srv.url);
      assert.equal((await t1.req('POST', '/api/auth/login', { username: 'r7t1', password: 'R7!T1Pass#2026' })).status, 200);
      const searchC2Exam = await t1.req('GET', '/api/search?q=' + encodeURIComponent('二班'));
      const searchC1Exam = await t1.req('GET', '/api/search?q=' + encodeURIComponent('七轮'));
      const leakedC2 = (searchC2Exam.json?.exams || []).length > 0 || (searchC2Exam.json?.students || []).length > 0 || (searchC2Exam.json?.alerts || []).length > 0;
      const foundC1 = (searchC1Exam.json?.exams || []).length >= 2;
      const ok = searchC2Exam.status === 200 && !leakedC2 && foundC1 && page.errors.length === 0;
      record('R7-UI-06', 'E2E RBAC & Console Health / Global Search Isolation & Zero Uncaught Browser Errors', 'P1-High', ok ? 'PASS' : 'BUG',
        ok ? '全局搜索严守班级/学科范围隔离（任课教师搜索「二班」返回 0 条跨班考试与学生），且整轮浏览器全链路操作 0 条未捕获异常' : '全局搜索隔离或前端控制台报错异常',
        { leakedC2, foundC1, c2Counts: { exams: searchC2Exam.json?.exams?.length, students: searchC2Exam.json?.students?.length }, browserErrors: page.errors });
    }

    // =========================================================================
    // R7-UI-07: Student Goal Full-Score Mismatch on 150-Point Exam (public/index.html:6964)
    //           UI validates against global subjectRules.fullScore instead of actual exam.subjects[sub]!
    // =========================================================================
    {
      const ex150 = (await admin.req('POST', '/api/v45/intake/save', {
        title: '高中150分制数学联考', date: '2026-11-10', type: '联考', classes: ['高一(1)班'],
        subjects: [{ name: '数学', full: 150 }],
        scores: [{ uid: st1.student_uid, subject: '数学', status: 'PRESENT', score: 126 }]
      })).json.exam;
      assert.ok(ex150?.exam_id);
      await page.goto(srv.url);
      await page.waitFor(() => document.body.classList.contains('cl-authenticated') && window.app?.navigate);
      await page.eval(`(async () => {
        await window.app.setActiveExam(${JSON.stringify(ex150.exam_id)});
        await window.app.navigate('students', { studentUid: ${JSON.stringify(st1.student_uid)} });
      })()`);
      await page.waitFor(() => !!document.getElementById('goal-target'));

      const goalsBeforeUi = ((await admin.req('GET', `/api/students/${st1.student_uid}?examId=${ex150.exam_id}`)).json.goals || []).length;
      const uiAttempt = await page.eval(`(async () => {
        const sub = document.getElementById('goal-sub');
        const tgt = document.getElementById('goal-target');
        const note = document.getElementById('goal-note');
        sub.value = '数学';
        tgt.value = '138';
        note.value = '冲刺138分';
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '添加目标');
        btn.click();
        await new Promise((r) => setTimeout(r, 120));
        const toastText = document.getElementById('toast')?.textContent?.trim() || '';
        await new Promise((r) => setTimeout(r, 400));
        return {
          selectedSub: sub.value,
          toastText,
          goalRenderedInUi: document.body.innerText.includes('冲刺138分')
        };
      })()`);
      const goalsAfterUi = ((await admin.req('GET', `/api/students/${st1.student_uid}?examId=${ex150.exam_id}`)).json.goals || []).length;

      const apiDirect = await admin.req('POST', `/api/students/${st1.student_uid}/goals`, {
        subject: '数学', baseline_exam_id: ex150.exam_id, target_value: 138, note: '后端允许的138分目标'
      });

      if (goalsAfterUi === goalsBeforeUi && !uiAttempt.goalRenderedInUi && apiDirect.status === 200) {
        record('R7-UI-07', 'E2E UI Contract / Student Goal Max-Score Uses Global Rule Instead of Actual Exam Full Score', 'P2-Medium', 'BUG',
          '学生档案添加阶段目标 addStudentGoal (public/index.html:6964) 前端校验错误使用全局 subjectRules.fullScore（默认 100/120）而非本次考试实际满分 exam.subjects[subject]（如高中 150 分制数学），导致教师在 UI 为 150 分制考试设置 138 分目标被前端直接拦截，而后端 API (server/business.cjs:364) 正常允许',
          { selectedSub: uiAttempt.selectedSub, uiToast: uiAttempt.toastText, goalsBeforeUi, goalsAfterUi, apiDirectStatus: apiDirect.status });
      } else {
        record('R7-UI-07', 'E2E UI Contract / Student Goal Max-Score on 150-Point Exam', 'P2-Medium', 'PASS',
          '150 分制考试阶段目标设置前后端一致', { uiAttempt, goalsBeforeUi, goalsAfterUi, apiDirectStatus: apiDirect.status });
      }
    }

    console.log('\n=== ROUND 7 UI SUMMARY ===');
    const bugs = results.filter((r) => r.status === 'BUG');
    console.log(`Total probes: ${results.length} | NEW BUGS reproduced: ${bugs.length} | PASS: ${results.length - bugs.length}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) await srv.stop().catch(() => {});
    await llmA.close().catch(() => {});
    await llmB.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((e) => {
  console.error('Fatal Round 7 UI error:', e);
  process.exit(1);
});
