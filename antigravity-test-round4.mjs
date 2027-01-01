import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync } from 'node:zlib';

const AUDIT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.join(AUDIT_ROOT, 'server', 'server.cjs');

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

function startProtocolMockServer() {
  return new Promise((resolve) => {
    let mode = 'empty_finish_reason';
    const srv = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      if (req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'proto-model-1' }] }));
        return;
      }
      if (mode === 'redirect302') {
        res.writeHead(302, { Location: 'http://127.0.0.1:80/secret' });
        res.end();
        return;
      }
      if (mode === 'empty_finish_reason') {
        // Real-world pattern emitted by OneAPI / NewAPI / DashScope / LiteLLM / Qianfan gateways:
        // intermediate chunks carry finish_reason: "" instead of null, final chunk carries finish_reason: "stop".
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '连接' }, finish_reason: '' }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '成功' }, finish_reason: 'stop' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (mode === 'trailing_empty_finish_reason') {
        // Some gateways emit a final usage chunk with finish_reason: "" after finish_reason: "stop"
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '回答完成' }, finish_reason: 'stop' }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: '' }], usage: { total_tokens: 12 } }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (mode === 'split_utf8_crlf') {
        // Split a 3-byte Chinese char '镜' (E9 95 9C) & CRLF across TCP writes, with no space after 'data:'
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        const frame1 = Buffer.from('data:' + JSON.stringify({ choices: [{ delta: { content: '班镜测试' } }] }) + '\r\n\r\n', 'utf8');
        const idx = frame1.indexOf(Buffer.from('镜', 'utf8'));
        res.write(frame1.subarray(0, idx + 1)); // split inside 3-byte UTF-8!
        await new Promise((r) => setTimeout(r, 15));
        res.write(frame1.subarray(idx + 1, frame1.length - 3)); // split right after \r!
        await new Promise((r) => setTimeout(r, 15));
        res.write(frame1.subarray(frame1.length - 3));
        res.write('data:' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\r\n\r\n');
        res.write('data:[DONE]\r\n\r\n');
        res.end();
        return;
      }
      if (mode === 'tool_bad_date') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: ' + JSON.stringify({
          choices: [{
            delta: { tool_calls: [{ index: 0, type: 'function', function: { name: 'classlens_draft_todo', arguments: '{"title":"测试待办","dueDate":"2026-02-' } }] }
          }]
        }) + '\n\n');
        res.write('data: ' + JSON.stringify({
          choices: [{
            delta: { tool_calls: [{ index: 0, function: { arguments: '30","priority":"HIGH"}' } }] },
            finish_reason: 'tool_calls'
          }]
        }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (mode === 'tool_valid') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: ' + JSON.stringify({
          choices: [{
            delta: { tool_calls: [{ index: 0, type: 'function', function: { name: 'classlens_draft_todo', arguments: '{"title":"整理错题","dueDate":"2026-12-28","priority":"MEDIUM"}' } }] },
            finish_reason: 'tool_calls'
          }]
        }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '正常回复' }, finish_reason: 'stop' }] }) + '\n\n');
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
    await new Promise((r) => setTimeout(r, 60));
  }
  child.kill('SIGKILL');
  throw new Error('Server start timeout: ' + stderr);
}

class Client {
  constructor(baseUrl) { this.baseUrl = baseUrl; this.cookie = ''; }
  async req(method, urlPath, body = undefined, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (this.cookie) headers.Cookie = this.cookie;
    if (method !== 'GET' && method !== 'HEAD' && !Object.prototype.hasOwnProperty.call(headers, 'Origin')) {
      headers.Origin = this.baseUrl;
    }
    let payload;
    if (body !== undefined && !(body instanceof Buffer) && typeof body !== 'string') {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      payload = JSON.stringify(body);
    } else if (body !== undefined) {
      payload = body;
    }
    const res = await fetch(this.baseUrl + urlPath, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) { const m = sc.match(/classlens_session=([^;]*)/); if (m) this.cookie = m[1] ? `classlens_session=${m[1]}` : ''; }
    const text = await res.text();
    let json = null;
    if ((res.headers.get('content-type') || '').includes('application/json')) { try { json = JSON.parse(text); } catch {} }
    return { status: res.status, headers: res.headers, text, json };
  }
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'classlens-agy-r4-'));
  const dataDir = path.join(tmpRoot, 'data');
  const mockLlm = await startProtocolMockServer();
  let srv = null;

  try {
    srv = await startServer(dataDir, { CLASSLENS_ALLOWED_LOCAL_MODEL_PORTS: String(mockLlm.port) });
    const admin = new Client(srv.url);

    // Bootstrap school with 2 classes in 高一
    assert.equal((await admin.req('POST', '/api/auth/setup', {
      username: 'r4admin', password: 'R4!AdminPass#2026', confirmPassword: 'R4!AdminPass#2026',
      displayName: '四轮校管', organization: '明德实验中学', gradeName: '高一',
      classNames: ['高一(1)班', '高一(2)班']
    })).status, 200);

    // Create grade_lead -> homeroom1 & homeroom2 -> subject teachers math1, math2 (same class+subject), math_both (2 classes)
    assert.equal((await admin.req('POST', '/api/auth/users', {
      username: 'r4gl', password: 'R4!GlPass#2026', confirmPassword: 'R4!GlPass#2026',
      displayName: '高一组长', role_code: 'grade_lead', allowed_grades: ['高一']
    })).status, 200);
    const gl = new Client(srv.url);
    assert.equal((await gl.req('POST', '/api/auth/login', { username: 'r4gl', password: 'R4!GlPass#2026' })).status, 200);

    assert.equal((await gl.req('POST', '/api/auth/users', {
      username: 'r4hr1', password: 'R4!Hr1Pass#2026', confirmPassword: 'R4!Hr1Pass#2026',
      displayName: '一班班管', role_code: 'homeroom_teacher', allowed_classes: ['高一(1)班']
    })).status, 200);
    const hr1 = new Client(srv.url);
    assert.equal((await hr1.req('POST', '/api/auth/login', { username: 'r4hr1', password: 'R4!Hr1Pass#2026' })).status, 200);

    assert.equal((await hr1.req('POST', '/api/auth/users', {
      username: 'r4math1', password: 'R4!M1Pass#2026', confirmPassword: 'R4!M1Pass#2026',
      displayName: '数学教师甲', role_code: 'subject_teacher', allowed_classes: ['高一(1)班'], allowed_subjects: ['数学']
    })).status, 200);
    assert.equal((await hr1.req('POST', '/api/auth/users', {
      username: 'r4math2', password: 'R4!M2Pass#2026', confirmPassword: 'R4!M2Pass#2026',
      displayName: '数学教师乙', role_code: 'subject_teacher', allowed_classes: ['高一(1)班'], allowed_subjects: ['数学']
    })).status, 200);

    const m1 = new Client(srv.url);
    const m2 = new Client(srv.url);
    assert.equal((await m1.req('POST', '/api/auth/login', { username: 'r4math1', password: 'R4!M1Pass#2026' })).status, 200);
    assert.equal((await m2.req('POST', '/api/auth/login', { username: 'r4math2', password: 'R4!M2Pass#2026' })).status, 200);

    // Register students: Class 1 has 虚构甲, Class 2 has 极罕见姓名学生 '欧阳星河' (unauthorized to m1!)
    const st1 = (await hr1.req('POST', '/api/students/roster', { name: '林子轩', no: '00123', className: '高一(1)班' })).json.student;
    const st1b = (await hr1.req('POST', '/api/students/roster', { name: '林子轩', no: '123', className: '高一(1)班' })).json.student;
    const st2 = (await admin.req('POST', '/api/students/roster', { name: '欧阳星河', no: '20001', className: '高一(2)班' })).json.student;

    // Create a baseline exam across Class 1 & Class 2
    const baseEx = (await admin.req('POST', '/api/v45/intake/save', {
      title: '十月摸底考', date: '2026-10-12', type: '月考',
      classes: ['高一(1)班', '高一(2)班'],
      subjects: [{ name: '数学', full: 120 }, { name: '语文', full: 120 }],
      scores: [
        { uid: st1.student_uid, subject: '数学', status: 'PRESENT', score: 0 }, // Zero score edge case!
        { uid: st1.student_uid, subject: '语文', status: 'ABSENT', score: null },
        { uid: st1b.student_uid, subject: '数学', status: 'PRESENT', score: 96 },
        { uid: st1b.student_uid, subject: '语文', status: 'PRESENT', score: 105 },
        { uid: st2.student_uid, subject: '数学', status: 'PRESENT', score: 112 },
        { uid: st2.student_uid, subject: '语文', status: 'PRESENT', score: 108 }
      ]
    })).json.exam;

    // ===== R4-01: Regression in v0.0.4 — grade_lead CANNOT upload an exam paper for a multi-class joint exam =====
    {
      const tinyPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64');
      // Try empty className first (blocked by v0.0.4 R1-04 fix)
      const upEmpty = await gl.req('POST', '/api/files', {
        name: 'joint-math.pdf', type: 'application/pdf', className: '', subject: '数学', data: tinyPdf
      });
      // Try ALL className (also blocked!)
      const upAll = await gl.req('POST', '/api/files', {
        name: 'joint-math.pdf', type: 'application/pdf', className: 'ALL', subject: '数学', data: tinyPdf
      });
      // Upload bound to one class of the grade (only way allowed by POST /api/files)
      const upOne = await gl.req('POST', '/api/files', {
        name: 'joint-math.pdf', type: 'application/pdf', className: '高一(1)班', subject: '数学', data: tinyPdf
      });
      assert.equal(upOne.status, 200, upOne.text);
      const fid = upOne.json.file.id;
      // Now grade_lead creates a multi-class exam across 高一(1)班 & 高一(2)班 attaching that paper!
      const saveJoint = await gl.req('POST', '/api/v45/intake/save', {
        title: '高一年级联考', date: '2026-10-20', type: '月考',
        classes: ['高一(1)班', '高一(2)班'],
        subjects: [{ name: '数学', full: 120 }],
        scores: [
          { uid: st1.student_uid, subject: '数学', status: 'PRESENT', score: 88 },
          { uid: st2.student_uid, subject: '数学', status: 'PRESENT', score: 92 }
        ],
        papers: [{ id: fid, name: 'joint-math.pdf', size: upOne.json.file.size, type: 'application/pdf', subject: '数学' }]
      });
      // v0.0.5 explicit authorized class set: the old unsafe paths must remain rejected.
      await gl.req('DELETE', `/api/files/${fid}`);
      const unauthorized = await m1.req('POST', '/api/files', {
        name: 'joint-math.pdf', type: 'application/pdf', classes: ['高一(1)班', '高一(2)班'], subject: '数学', data: tinyPdf
      });
      const duplicate = await gl.req('POST','/api/files', { name:'joint-math.pdf',type:'application/pdf',classes:['高一(1)班','高一(1)班'],subject:'数学',data:tinyPdf });
      const upJoint = await gl.req('POST','/api/files', { name:'joint-math.pdf',type:'application/pdf',classes:['高一(1)班','高一(2)班'],subject:'数学',data:tinyPdf });
      let saved = {status:0};
      if (upJoint.status === 200) {
        saved = await gl.req('POST','/api/v45/intake/save', {
          title:'高一年级联考', date:'2026-10-20', type:'月考', classes:['高一(1)班','高一(2)班'], subjects:[{name:'数学',full:120}],
          scores:[{uid:st1.student_uid,subject:'数学',status:'PRESENT',score:88},{uid:st2.student_uid,subject:'数学',status:'PRESENT',score:92}],
          papers:[{id:upJoint.json.file.id,name:'joint-math.pdf',size:upJoint.json.file.size,type:'application/pdf',subject:'数学'}]
        });
      }
      const ok=upEmpty.status===403 && upAll.status===403 && saveJoint.status===400 && unauthorized.status===403 && duplicate.status>=400 && upJoint.status===200 && saved.status===200;
      record('R4-01','Explicit scoped multi-class exam papers','P1-High',ok?'PASS':'BUG',ok?'Authorized multi-class paper accepted; empty, ALL, duplicate, single-bound multi-class and out-of-scope paths rejected':'Multi-class attachment contract or negative scope regression',{upEmpty:upEmpty.status,upAll:upAll.status,saveSingleAsJoint:saveJoint.status,unauthorized:unauthorized.status,duplicate:duplicate.status,upJoint:upJoint.status,saved:saved.status});
    }

    // ===== R4-02: Cross-Class PII Existence Oracle via resource reuse & comm audit =====
    {
      // m1 is ONLY authorized for 高一(1)班; st2 ('欧阳星河') is in unauthorized 高一(2)班!
      const resCreate = await m1.req('POST', '/api/resources', {
        title: '探针文档', class_name: '高一(1)班', subject: '数学', category: '教案',
        content: '名单核对：欧阳星河、不存在甲乙丙'
      });
      assert.equal(resCreate.status, 200, resCreate.text);
      const reuse = await m1.req('POST', `/api/resources/${resCreate.json.resource.resource_id}/reuse`, {
        className: '高一(1)班', examTitle: '十月摸底考'
      });
      assert.equal(reuse.status, 200, reuse.text);
      const leakedViaReuse = reuse.json.result.stripped_old_names > 0 && !reuse.json.result.content.includes('欧阳星河') && reuse.json.result.content.includes('不存在甲乙丙');

      // Channel B: POST /api/comms/draft audits against ALL students in the school, including unauthorized Class 2!
      const commProbeReal = await m1.req('POST', '/api/comms/draft', {
        examId: baseEx.exam_id, className: '高一(1)班', studentUid: st1.student_uid,
        scenario: 'post_exam', style: 'warm', content: '本段正文提及了欧阳星河的例题思路'
      });
      const commProbeFake = await m1.req('POST', '/api/comms/draft', {
        examId: baseEx.exam_id, className: '高一(1)班', studentUid: st1.student_uid,
        scenario: 'post_exam', style: 'warm', content: '本段正文提及了不存在甲乙丙的例题思路'
      });
      const leakedViaAudit = commProbeReal.json?.audit?.passed === false && commProbeFake.json?.audit?.passed === true;

      if (leakedViaReuse || leakedViaAudit) {
        record('R4-02', 'RBAC / Cross-Class PII Existence Side-Channel', 'P1-High', 'BUG',
          '低权限单班教师可通过知识库安全复用(reuseResourceWithBinding)与家校沟通审核(auditCommunicationText)跨班探测全校任意未授权班级的真实学生姓名是否存在，且跨班重名会误拦截合法报告导出',
          {
            teacherAllowedClasses: ['高一(1)班'],
            unauthorizedStudentClass: '高一(2)班',
            leakedViaReuse,
            reuseStrippedCount: reuse.json.result.stripped_old_names,
            reuseReturnedContent: reuse.json.result.content,
            leakedViaAudit,
            auditWithOtherClassRealName: commProbeReal.json?.audit?.passed,
            auditWithNonExistentName: commProbeFake.json?.audit?.passed
          });
      } else {
        record('R4-02', 'RBAC / Cross-Class PII Existence Side-Channel', 'P1-High', 'PASS', 'No cross-class PII existence oracle', {});
      }
    }

    // ===== R4-03: Horizontal Peer Tampering on PUT /api/interventions/:id (omitted from v0.0.4 ownership list) =====
    {
      const ivCreate = await m1.req('POST', '/api/interventions', {
        class_name: '高一(1)班', subject: '数学', baseline_exam_id: baseEx.exam_id,
        student_uids: [st1.student_uid], measures: '教师甲制定的基础巩固措施', expected_goal: '及格'
      });
      assert.equal(ivCreate.status, 200, ivCreate.text);
      const ivId = ivCreate.json.intervention.intervention_id;
      // Peer subject teacher m2 (same class & subject, NOT creator, NOT supervisor) mutates m1's intervention!
      const ivTamper = await m2.req('PUT', `/api/interventions/${ivId}`, {
        status: 'CANCELLED', measures: '被同级教师乙篡改的措施', teacher_note: '越权覆盖'
      });
      // Compare with todo (which v0.0.4 fixed!)
      const tdCreate = await m1.req('POST', '/api/todos', {
        title: '教师甲待办', class_name: '高一(1)班', subject: '数学', due_date: '2026-12-20'
      });
      const tdTamper = await m2.req('DELETE', `/api/todos/${tdCreate.json.todo.todo_id}`);
      if (ivTamper.status === 200) {
        record('R4-03', 'RBAC / Horizontal Authorization Gap', 'P1-High', 'BUG',
          'v0.0.4 同级创建者归属校验遗漏了 interventions 集合，同班同学科的另一名普通教师仍可通过 PUT /api/interventions/:id 篡改或取消他人教学干预记录',
          {
            peerTamperInterventionStatus: ivTamper.status,
            tamperedMeasures: ivTamper.json?.intervention?.measures,
            tamperedStatus: ivTamper.json?.intervention?.status,
            peerDeleteTodoStatusForComparison: tdTamper.status
          });
      } else {
        record('R4-03', 'RBAC / Horizontal Authorization Gap', 'P1-High', 'PASS', 'Interventions peer tampering blocked', { status: ivTamper.status });
      }
    }

    // ===== R4-04: Rejected / Disabled user on a newly added class/subject PERMANENTLY bricks restoring earlier signed backups! =====
    {
      // Step 1: Export a completely valid, locally signed backup BEFORE adding 高一(3)班
      const backupBefore = await admin.req('GET', '/api/data/backup');
      assert.equal(backupBefore.status, 200);
      const backupJson = backupBefore.json;
      assert.ok(backupJson.authentication?.mac, 'backup missing local HMAC');

      // Step 2: Later, school adds 高一(3)班 to 高一, and a teacher submits a registration for 高一(3)班 which gets REJECTED (never enabled!)
      assert.equal((await admin.req('POST', '/api/classes', { name: '高一(3)班' })).status, 200);
      assert.equal((await admin.req('PUT', '/api/auth/grades', { grade_name: '高一', classes: ['高一(1)班', '高一(2)班', '高一(3)班'] })).status, 200);
      // Re-login gl & admin (grade update revokes non-admin sessions)
      assert.equal((await gl.req('POST', '/api/auth/login', { username: 'r4gl', password: 'R4!GlPass#2026' })).status, 200);
      // Admin grants gl the new grade scope so gl can reject the applicant
      const glUid = (await admin.req('GET', '/api/auth/users')).json.users.find((u) => u.username === 'r4gl').user_id;
      assert.equal((await admin.req('PUT', `/api/auth/users/${glUid}`, { allowed_grades: ['高一'] })).status, 200);
      assert.equal((await gl.req('POST', '/api/auth/login', { username: 'r4gl', password: 'R4!GlPass#2026' })).status, 200);

      const regApplicant = await new Client(srv.url).req('POST', '/api/auth/register', {
        username: 'rejected_c3', password: 'Rej!Pass#2026', confirmPassword: 'Rej!Pass#2026',
        displayName: '被驳回申请人', role_code: 'homeroom_teacher', allowed_classes: ['高一(3)班']
      });
      assert.equal(regApplicant.status, 200, regApplicant.text);
      const rejRes = await gl.req('PUT', `/api/auth/users/${regApplicant.json.user_id}`, {
        status: 'rejected', approval_reason: '未任教该班'
      });
      assert.equal(rejRes.status, 200, rejRes.text);

      // Step 3: Even after admin removes 高一(3)班 from grade, admin tries to restore the legitimate earlier signed backup!
      const restoreEarlier = await admin.req('POST', '/api/data/restore', backupJson);
      if (restoreEarlier.status !== 200) {
        record('R4-04', 'Backup & Disaster Recovery Blocker', 'P1-High', 'BUG',
          '学校新增班级/学科后只要存在任何一条关联该班级/学科的账号记录（即便只是已被驳回的注册申请或已停用账号），此前的全部合法本机签名历史备份将永久无法通过 POST /api/data/restore 恢复',
          {
            backupExportedClasses: backupJson.analytics.classes,
            rejectedApplicantStatus: 'rejected',
            restoreStatus: restoreEarlier.status,
            restoreError: restoreEarlier.json
          });
      } else {
        record('R4-04', 'Backup & Disaster Recovery Blocker', 'P1-High', 'PASS', 'Earlier signed backup restored cleanly', restoreEarlier.json);
      }
    }

    // ===== R4-05: AI Connection Test & Stream breaks on OpenAI-compatible gateways emitting finish_reason: "" =====
    {
      const prof = (await admin.req('POST', '/api/ai/profiles', {
        name: '兼容网关测试', baseUrl: `http://localhost:${mockLlm.port}/v1`, allowLocal: true,
        models: ['proto-model-1'], activeModel: 'proto-model-1', responseMode: 'stream'
      })).json.profile;
      assert.ok(prof?.id, 'localhost profile failed');

      mockLlm.setMode('empty_finish_reason');
      const testConn = await admin.req('POST', `/api/ai/profiles/${prof.id}/test`, { model: 'proto-model-1' });
      const chat = (await admin.req('POST', '/api/ai/chats', { title: '兼容测试' })).json.chat;
      const streamRes = await admin.req('POST', `/api/ai/chats/${chat.id}/stream`, {
        profileId: prof.id, model: 'proto-model-1', text: '测试空字符串 finish_reason'
      });
      mockLlm.setMode('trailing_empty_finish_reason');
      const streamTrailingRes = await admin.req('POST', `/api/ai/chats/${chat.id}/stream`, {
        profileId: prof.id, model: 'proto-model-1', text: '测试尾部空字符串 finish_reason'
      });

      if (testConn.status !== 200 || !streamTrailingRes.text.includes('event: done')) {
        record('R4-05', 'AI Protocol Compatibility (OpenAI Gateways)', 'P1-High', 'BUG',
          '国内常见 OpenAI 兼容网关（OneAPI/NewAPI/DashScope/LiteLLM/千帆等）在流式中间块返回 finish_reason: ""（空串而非 null）时，POST /api/ai/profiles/:id/test 因严格判断 finish_reason != null && !== "stop" 直接报 502 OUTPUT_INCOMPLETE 失败（而 /stream 对空串宽容，形成前后行为不一致）',
          {
            testConnStatus: testConn.status,
            testConnBody: testConn.json,
            streamIntermediateSucceeded: streamRes.text.includes('event: done'),
            streamTrailingUsageSucceeded: streamTrailingRes.text.includes('event: done')
          });
      } else {
        record('R4-05', 'AI Protocol Compatibility (OpenAI Gateways)', 'P1-High', 'PASS', 'finish_reason="" handled cleanly', { testConn: testConn.status });
      }

      // ===== R4-06: AI Protocol Deep Check (split UTF-8 + split CRLF + redirect block + tool proposal bad date) =====
      mockLlm.setMode('split_utf8_crlf');
      const splitChat = (await admin.req('POST', '/api/ai/chats', { title: 'UTF8切分测试' })).json.chat;
      const splitRes = await admin.req('POST', `/api/ai/chats/${splitChat.id}/stream`, {
        profileId: prof.id, model: 'proto-model-1', text: '测试跨包 UTF-8 与 CRLF'
      });
      const splitOk = splitRes.text.includes('班镜测试') && splitRes.text.includes('event: done');

      mockLlm.setMode('redirect302');
      const redirRes = await admin.req('POST', `/api/ai/profiles/${prof.id}/test`, { model: 'proto-model-1' });
      const redirBlocked = redirRes.status === 502 && redirRes.json?.code === 'UPSTREAM_REDIRECT';

      mockLlm.setMode('tool_bad_date');
      const toolBadRes = await admin.req('POST', `/api/ai/chats/${splitChat.id}/stream`, {
        profileId: prof.id, model: 'proto-model-1', text: '生成非法日期待办', useTools: true
      });
      const badDateRejected = toolBadRes.text.includes('INVALID_TOOL_PROPOSAL');

      mockLlm.setMode('tool_valid');
      const toolOkRes = await admin.req('POST', `/api/ai/chats/${splitChat.id}/stream`, {
        profileId: prof.id, model: 'proto-model-1', text: '生成合法待办', useTools: true
      });
      const validToolOk = toolOkRes.text.includes('event: proposal') && toolOkRes.text.includes('整理错题');

      record('R4-06', 'AI Protocol Hardening (Split UTF-8 / Redirect / Tool Proposals)', 'P1-High',
        (splitOk && redirBlocked && badDateRejected && validToolOk) ? 'PASS' : 'BUG',
        (splitOk && redirBlocked && badDateRejected && validToolOk)
          ? '跨 TCP 包切分 3 字节 UTF-8 与 CRLF、302 SSRF 重定向拦截、2026-02-30 非法工具日期拦截及合法工具草稿均通过'
          : 'AI 协议深层边界存在异常',
        { splitOk, redirBlocked, badDateRejected, validToolOk });
    }

    // ===== R4-07: Import with all-UNRECORDED subject creates a phantom 0-student subject in exam.subjects =====
    {
      const impRes = await admin.req('POST', '/api/import/commit', {
        fileName: 'partial-unrecorded.csv',
        examTitle: '半科未录入测试考',
        examDate: '2026-10-25',
        subjectsMeta: [{ subject: '数学', fullScore: 120 }, { subject: '英语', fullScore: 120 }],
        rows: [
          {
            include: true, studentNo: '00123', realName: '林子轩', className: '高一(1)班',
            examTitle: '半科未录入测试考', examDate: '2026-10-25',
            subjectCells: {
              '数学': { status: 'PRESENT', score: 90, fullScore: 120 },
              '英语': { status: 'UNRECORDED', score: null, fullScore: 120 }
            }
          },
          {
            include: true, studentNo: '123', realName: '林子轩', className: '高一(1)班',
            examTitle: '半科未录入测试考', examDate: '2026-10-25',
            subjectCells: {
              '数学': { status: 'PRESENT', score: 84, fullScore: 120 },
              '英语': { status: 'UNRECORDED', score: null, fullScore: 120 }
            }
          }
        ]
      });
      assert.equal(impRes.status, 200, impRes.text);
      const importedExam = impRes.json.importedExams[0];
      const ana = await admin.req('GET', `/api/analysis/class?examId=${importedExam.exam_id}&subject=ALL&className=${encodeURIComponent('高一(1)班')}`);
      const engStat = ana.json?.subjectStats?.find((x) => x.subject === '英语');
      if (Object.hasOwn(importedExam.subjects, '英语') && engStat && engStat.presentCount === 0) {
        record('R4-07', 'Data Integrity / Import UNRECORDED Phantom Subject', 'P2-Medium', 'BUG',
          '批量导入时某学科全班单元格均为 UNRECORDED（空白未录入），后端虽未写入成绩记录，但仍将该学科写入 exam.subjects，导致班级分析出现 0 实考的幽灵学科指标',
          { examSubjects: importedExam.subjects, importedScoreCount: impRes.json.totalScoreRecords, phantomEnglishStat: engStat });
      } else {
        record('R4-07', 'Data Integrity / Import UNRECORDED Phantom Subject', 'P2-Medium', 'PASS', 'No phantom subject created', { subjects: importedExam.subjects });
      }
    }

    // ===== R4-08: POST /api/auth/register increments localhost rate-limit BEFORE validating bad input & never clears on success =====
    {
      const regClient = new Client(srv.url);
      let bad400Count = 0;
      let hit429At = -1;
      for (let i = 1; i <= 13; i++) {
        const r = await regClient.req('POST', '/api/auth/register', { username: 'x', password: '123', confirmPassword: '456' }); // invalid!
        if (r.status === 400) bad400Count += 1;
        else if (r.status === 429) { hit429At = i; break; }
      }
      // Now a real teacher tries to submit a valid registration -> blocked 429 for 10 min!
      const validReg = await regClient.req('POST', '/api/auth/register', {
        username: 'valid_teacher_r4', password: 'Val!RegPass#2026', confirmPassword: 'Val!RegPass#2026',
        displayName: '正常注册老师', role_code: 'subject_teacher',
        allowed_classes: ['高一(1)班'], allowed_subjects: ['语文']
      });
      if (validReg.status === 429) {
        record('R4-08', 'Auth / Registration Rate-Limit Accounting', 'P3-Low', 'BUG',
          'POST /api/auth/register 在校验表单前即无条件累加本机回环 IP 限流计数且成功后不清除：此前 1 次合法注册加上 11 次表单填错即触顶，导致后续正常注册被锁死 10 分钟（HTTP 429）',
          { priorSuccessRegs: 1, bad400BeforeLock: bad400Count, hit429AtBadAttempt: hit429At, validRegStatus: validReg.status, body: validReg.json });
      } else {
        record('R4-08', 'Auth / Registration Rate-Limit Accounting', 'P3-Low', 'PASS', 'Registration rate limit handled cleanly', { status: validReg.status });
      }
    }

    // ===== R4-09: Transactional Rollback on Tampered Local Backup + Restore After Clear =====
    {
      const freshDir = path.join(tmpRoot, 'tx-data');
      const txSrv = await startServer(freshDir);
      try {
        const txAdmin = new Client(txSrv.url);
        assert.equal((await txAdmin.req('POST', '/api/auth/setup', {
          username: 'txadmin', password: 'Tx!AdminPass#2026', confirmPassword: 'Tx!AdminPass#2026',
          displayName: '事务校管', organization: '事务中学', gradeName: '高一', classNames: ['高一(1)班']
        })).status, 200);
        const st = (await txAdmin.req('POST', '/api/students/roster', { name: '事务甲', no: 'TX01', className: '高一(1)班' })).json.student;
        const ex = (await txAdmin.req('POST', '/api/v45/intake/save', {
          title: '事务测试考', date: '2026-11-01', type: '月考', classes: ['高一(1)班'],
          subjects: [{ name: '数学', full: 100 }], scores: [{ uid: st.student_uid, subject: '数学', status: 'PRESENT', score: 85 }]
        })).json.exam;

        const bkp = (await txAdmin.req('GET', '/api/data/backup')).json;
        // Tamper 1 score in local-signed backup -> MUST reject with 400 and leave DB untouched
        const tampered = structuredClone(bkp);
        tampered.analytics.scores[0].score = 100;
        const tamRes = await txAdmin.req('POST', '/api/data/restore', tampered);
        // Strip authentication (simulate foreign backup) with incoherent questionScores -> MUST reject!
        const foreignBadQ = structuredClone(bkp);
        delete foreignBadQ.authentication;
        foreignBadQ.analytics.questionScores = [{
          exam_id: ex.exam_id, student_uid: st.student_uid, subject: '数学',
          question_no: 'Q1', question_type: '解答', knowledge_point: '函数', score: 99, full_score: 100
        }];
        const badQRes = await txAdmin.req('POST', '/api/data/restore', foreignBadQ);
        // Clear then restore authentic local backup -> MUST succeed with sourceVerified: true
        assert.equal((await txAdmin.req('POST', '/api/data/clear')).status, 200);
        const restoreOk = await txAdmin.req('POST', '/api/data/restore', bkp);

        const ok = tamRes.status === 400 && badQRes.status === 400 && restoreOk.status === 200 && restoreOk.json?.sourceVerified === true;
        record('R4-09', 'Transactionality / Backup HMAC & Clear-Restore Roundtrip', 'P1-High', ok ? 'PASS' : 'BUG',
          ok ? '篡改本机签名备份拦截(400)、伪造不一致小题外来备份拦截(400)、清空后恢复本机签名备份成功(sourceVerified=true)' : '备份完整性或清空恢复存在异常',
          { tamStatus: tamRes.status, badQStatus: badQRes.status, restoreStatus: restoreOk.status, restoreJson: restoreOk.json });
      } finally {
        await txSrv.stop();
      }
    }

    // ===== R4-10: Office Parser (ai-office.cjs) — Valid XLSX with relative "./worksheets/sheet1.xml" rejected + XXE/VBA/nested DOCX =====
    {
      // 10a. Nested <w:p> DOCX (regression check for R1-13) + XML comment hiding fake </w:p>
      const docxXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>外层开始</w:t></w:r><!-- </w:p> --><w:r><w:pict><w:txbxContent><w:p><w:r><w:t>文本框</w:t></w:r></w:p></w:txbxContent></w:pict></w:r><w:r><w:t>外层结束</w:t></w:r></w:p>
  </w:body>
</w:document>`;
      const docxBuf = makeZipBuffer({
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        'word/document.xml': docxXml
      });
      const rDocx = await admin.req('POST', '/api/ai/attachments/prepare', { name: 'nested.docx', data: docxBuf.toString('base64') });
      const docxOk = rDocx.status === 200 && rDocx.json?.text?.includes('外层开始') && rDocx.json?.text?.includes('文本框') && rDocx.json?.text?.includes('外层结束');

      // 10b. XXE DOCTYPE blocked & VBA macro blocked
      const xxeBuf = makeZipBuffer({
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE foo [<!ENTITY xxe "pwn">]><Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>hi</w:t></w:r></w:p></w:body></w:document>'
      });
      const rXxe = await admin.req('POST', '/api/ai/attachments/prepare', { name: 'xxe.docx', data: xxeBuf.toString('base64') });

      // 10c. Valid XLSX using standard relative Target="./worksheets/sheet1.xml" (generated by some Excel/WPS/Java POI exporters)
      const relXlsxBuf = makeZipBuffer({
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
        'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="./worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>数学成绩</t></is></c></row></sheetData></worksheet>'
      });
      const rRelXlsx = await admin.req('POST', '/api/ai/attachments/prepare', { name: 'rel.xlsx', data: relXlsxBuf.toString('base64') });
      record('R4-10', 'Office Parser / OOXML Compatibility & Security', 'P3-Low',
        (docxOk && rXxe.status === 400 && rRelXlsx.status === 200) ? 'PASS' : 'BUG',
        rRelXlsx.status !== 200
          ? 'DOCX 嵌套段落与 XXE 防护已修复通过；但合规 XLSX 中使用相对路径 Target="./worksheets/sheet1.xml" 会被 ai-office.cjs 误拒(400)'
          : 'Office 解析安全与兼容性全通过',
        { docxOk, xxeStatus: rXxe.status, relXlsxStatus: rRelXlsx.status, relXlsxBody: rRelXlsx.json });
    }

    // ===== R4-11: Preferences Encryption, Validation & Tampered Ciphertext Recovery =====
    {
      const badPref = await admin.req('PUT', '/api/auth/preferences', {
        key: 'appearance',
        expectedUserId: (await admin.req('GET', '/api/auth/status')).json.user.user_id,
        value: { theme: 'blue', wallKind: 'custom', wall: 'data:image/png;base64,' + Buffer.from('NOT_A_PNG_HEADER_AT_ALL_12345678901234567890').toString('base64') }
      });
      const adminUid = (await admin.req('GET', '/api/auth/status')).json.user.user_id;
      const goodPref = await admin.req('PUT', '/api/auth/preferences', {
        key: 'density', expectedUserId: adminUid, value: 'compact'
      });
      const mismatchPref = await admin.req('PUT', '/api/auth/preferences', {
        key: 'density', expectedUserId: 'someone-else', value: 'comfortable'
      });
      const ok = badPref.status === 400 && goodPref.status === 200 && mismatchPref.status === 409;
      record('R4-11', 'Preferences / Validation & Actor Isolation', 'P2-Medium', ok ? 'PASS' : 'BUG',
        ok ? '伪造 PNG 头壁纸拦截(400)、合法偏好加密保存(200)、跨账号 expectedUserId 拦截(409)均通过' : '偏好校验存在异常',
        { badPref: badPref.status, goodPref: goodPref.status, mismatchPref: mismatchPref.status });
    }

    // R4-12: Test empty lock and PID reuse recovery independently.
    {
      const lockDir = path.join(tmpRoot, 'pid-reuse-data');
      const lockSrv = await startServer(lockDir);
      await lockSrv.stop();

      // Case A: 0-byte truncated server.lock (R1-17 fix check — should recover when no other server.cjs runs for lockDir!)
      // Wait: our main `srv` IS running on `dataDir` (different --data-dir!), so noOtherLegacyServer() should still see lockDir is free!
      fs.writeFileSync(path.join(lockDir, 'server.lock'), '', 'utf8');
      let zeroByteRecovered = false;
      let zeroByteErr = '';
      try {
        const s2 = await startServer(lockDir);
        zeroByteRecovered = true;
        await s2.stop();
      } catch (e) { zeroByteErr = e.message; }

      // Case B: Crashed server.lock whose PID was reused by Windows for an unrelated alive process (e.g., current test runner process.pid!)
      fs.writeFileSync(path.join(lockDir, 'server.lock'), JSON.stringify({ pid: process.pid, token: 'dead-crashed-token-1234' }), 'utf8');
      let pidReuseErr = '';
      let pidReuseRecovered = false;
      try {
        const s3 = await startServer(lockDir);
        pidReuseRecovered = true;
        await s3.stop();
      } catch (e) { pidReuseErr = e.message; }

      if (!pidReuseRecovered || !zeroByteRecovered) {
        record('R4-12', 'Exception Recovery / Windows Lock & PID Reuse Deadlock', 'P1-High', 'BUG',
          [!zeroByteRecovered?'空锁文件未自动恢复':'',!pidReuseRecovered?'进程号复用后未恢复':''].filter(Boolean).join('，'),
          {
            zeroByteRecovered,
            zeroByteErr: zeroByteErr.split(/\r?\n/).filter(s=>s.includes('Error:')).join(' ').slice(0, 400),
            pidReuseRecovered,
            pidReuseErr: pidReuseErr.split(/\r?\n/).filter(s=>s.includes('Error:')).join(' ').slice(0, 400)
          });
      } else {
        record('R4-12', 'Exception Recovery / Windows Lock & PID Reuse Deadlock', 'P1-High', 'PASS',
          '0 字节损坏锁与 PID 复用陈旧锁均可自动恢复', { zeroByteRecovered, pidReuseRecovered });
      }
    }

    // ===== R4-13: Score Quarantine After Direct Edit + Question Supplement Guard =====
    {
      // The new class is outside this teacher's assigned classes.
      const revokedCheck = await m1.req('GET', '/api/auth/status');
      assert.equal(revokedCheck.json?.authenticated, true, 'Unchanged teacher scope must retain its session');
      assert.equal((await m1.req('POST', '/api/auth/login', { username: 'r4math1', password: 'R4!M1Pass#2026' })).status, 200);
      assert.equal((await hr1.req('POST', '/api/auth/login', { username: 'r4hr1', password: 'R4!Hr1Pass#2026' })).status, 200);
      // Add a valid question score matching st1b's Math=96
      const qAdd = await m1.req('POST', '/api/v45/intake/questions', {
        examId: baseEx.exam_id,
        items: [{ uid: st1b.student_uid, subject: '数学', questionNo: 'Q1', questionType: '综合题', knowledgePoint: '函数单调性', score: 16, fullScore: 20 }]
      });
      assert.equal(qAdd.status, 200, qAdd.text);
      // Homeroom directly edits st1b's Math score from 96 to 10 -> now existing question score (16) > total score (10)!
      const editSc = await hr1.req('PUT', '/api/scores', {
        examId: baseEx.exam_id, studentUid: st1b.student_uid, subject: '数学',
        status: 'PRESENT', score: 10, reason: '复核更正总分'
      });
      assert.equal(editSc.status, 200, editSc.text);
      // Now check class analysis knowledgePoints (must quarantine inconsistent question row!) & try adding another question (must reject 400/409!)
      const anaAfter = await hr1.req('GET', `/api/analysis/class?examId=${baseEx.exam_id}&subject=${encodeURIComponent('数学')}&className=${encodeURIComponent('高一(1)班')}`);
      const qAddAfter = await m1.req('POST', '/api/v45/intake/questions', {
        examId: baseEx.exam_id,
        items: [{ uid: st1b.student_uid, subject: '数学', questionNo: 'Q2', questionType: '填空题', knowledgePoint: '集合', score: 11, fullScore: 12 }]
      });
      const quarantined = (anaAfter.json?.knowledgePoints || []).length === 0;
      const blockedAppend = qAddAfter.status === 400 || qAddAfter.status === 409;
      record('R4-13', 'Data Integrity / Score-Question Quarantine Consistency', 'P1-High', (quarantined && blockedAppend) ? 'PASS' : 'BUG',
        (quarantined && blockedAppend)
          ? '正式总分修改致既有小题与总分矛盾后，班级分析自动隔离脏小题且拒绝高于新总分的小题'
          : '总分修改后矛盾小题未被正确隔离或仍允许追加超分小题',
        { quarantined, kpCount: anaAfter.json?.knowledgePoints?.length, appendStatus: qAddAfter.status, appendBody: qAddAfter.json });
    }

    // ===== R4-14: Zero Score vs Absent & Same-Name Different-No ('00123' vs '123') Analytics Integrity =====
    {
      const ana = await hr1.req('GET', `/api/analysis/class?examId=${baseEx.exam_id}&subject=ALL&className=${encodeURIComponent('高一(1)班')}`);
      const mathStat = ana.json?.subjectStats?.find((s) => s.subject === '数学');
      const chiStat = ana.json?.subjectStats?.find((s) => s.subject === '语文');
      // st1 has Math=0 (PRESENT), Chinese=ABSENT; st1b has Math=10 (edited above, PRESENT), Chinese=105 (PRESENT)
      const zeroCountedAsPresent = mathStat?.presentCount === 2 && mathStat?.absentCount === 0 && mathStat?.min === 0 && mathStat?.avg === 5;
      const absentExcluded = chiStat?.presentCount === 1 && chiStat?.absentCount === 1 && chiStat?.avg === 105;
      const twoDistinctStudents = (ana.json?.heatmap || []).length === 2;
      const ok = zeroCountedAsPresent && absentExcluded && twoDistinctStudents;
      record('R4-14', 'Data Integrity / Zero-Score vs Absent & 00123/123 Identity', 'P1-High', ok ? 'PASS' : 'BUG',
        ok ? '0 分严格计入实考(avg=5, min=0)、缺考严格剔除(avg=105)、同班同名不同文本学号 00123/123 独立保留' : '0分/缺考或同名学号统计异常',
        { mathStat: { present: mathStat?.presentCount, absent: mathStat?.absentCount, min: mathStat?.min, avg: mathStat?.avg }, chiStat: { present: chiStat?.presentCount, absent: chiStat?.absentCount, avg: chiStat?.avg }, heatmapCount: ana.json?.heatmap?.length });
    }

    console.log('\n=== ROUND 4 SUMMARY ===');
    const bugs = results.filter((r) => r.status === 'BUG');
    console.log(`Total probes: ${results.length} | NEW BUGS reproduced: ${bugs.length} | PASS: ${results.length - bugs.length}`);
  } finally {
    if (srv) await srv.stop().catch(() => {});
    await mockLlm.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((e) => {
  console.error('Fatal Round 4 error:', e);
  process.exit(1);
});
