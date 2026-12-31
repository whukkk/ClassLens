import { api, authHref, esc, navigate, refreshBootstrap, renderCurrentView, state, toast } from './app.js';

/* ==================== 学情提醒中心 ==================== */
export async function renderAlertsView(root) {
  if (!state.activeExamId) {
    root.innerHTML = `
      <div class="card" style="text-align:center;padding:36px;">
        <h2 class="section-title">暂无考试数据</h2>
        <p class="section-sub" style="margin-bottom:14px;">录入考试成绩后，系统将依据规则自动识别需要关注的成绩波动与阶段进步。</p>
        <button class="btn btn-primary btn-sm" onclick="window.app.navigate('scores')">前往成绩管理</button>
      </div>`;
    return;
  }
  const data = await api(`/api/alerts?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`);
  const th = data.thresholds;
  const activeKeys = data.alerts.filter((a) => a.actionStatus === 'ACTIVE').map((a) => a.alertKey);

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
          <div>
            <h2 class="section-title">需要关注的学习情况与待办（共 ${data.summary.total} · 活跃 ${data.summary.active}）</h2>
            <p class="section-sub">依据实际成绩趋势提示关注对象，每条均标明触发规则与有效期，支持延后、处理或忽略</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${activeKeys.length ? `<button class="btn btn-green btn-sm" onclick="window.extra.batchHandleAlerts('FOLLOWED')">全部标为已处理 (${activeKeys.length})</button>` : ''}
            <span class="pill pill-danger tabular">高关注 ${data.summary.high}</span>
            <span class="pill pill-warn tabular">中等 ${data.summary.medium}</span>
            <span class="pill pill-green tabular">进步 ${data.summary.positive}</span>
          </div>
        </div>
        <div class="inset" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:12px;">
          <label>连降降幅≥(%) <input id="th-cdrop" class="input tabular" style="width:60px;" type="number" step="0.5" value="${th.continuousDropRate}"/></label>
          <label>单科降幅≥(%) <input id="th-sdrop" class="input tabular" style="width:60px;" type="number" step="0.5" value="${th.singleSubjectDropRate}"/></label>
          <label>学科极差≥(%) <input id="th-spread" class="input tabular" style="width:60px;" type="number" step="1" value="${th.imbalanceSpreadRate}"/></label>
          <label>知识点失分≥(%) <input id="th-kp" class="input tabular" style="width:60px;" type="number" step="1" value="${th.kpConcentrationLossRate || 38}"/></label>
          <button class="btn btn-primary btn-sm" onclick="window.extra.saveAlertThresholds()">保存规则并重算</button>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px;">
        ${
          data.alerts
            .map(
              (a) => `
          <div class="card" style="${a.actionStatus === 'DISMISSED' || a.actionStatus === 'SNOOZED' ? 'opacity:0.58;' : ''}border-left:4px solid ${a.severity === 'high' ? 'var(--danger)' : a.severity === 'positive' ? 'var(--green)' : 'var(--warn)'};">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong style="font-size:14.5px;">${esc(a.real_name)}</strong>
                <span class="pill ${a.severity === 'high' ? 'pill-danger' : a.severity === 'positive' ? 'pill-green' : 'pill-warn'}">${esc(a.typeLabel)}</span>
                <span style="font-size:11.5px;color:var(--ink-3);">有效期至 ${esc(a.expiresAt)}</span>
                ${a.actionStatus !== 'ACTIVE' ? `<span class="pill pill-blue">${a.actionStatus === 'FOLLOWED' ? '已处理' : a.actionStatus === 'SNOOZED' ? '已延后至 ' + esc(a.snoozeUntil || '待确认') : '已忽略'}</span>` : ''}
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                ${a.student_uid ? `<button class="btn btn-green btn-sm" onclick="window.app.navigate('communications',{commStudentUid:'${esc(a.student_uid)}',commScenario:'${a.severity === 'positive' ? 'praise_progress' : 'after_decline'}'})">写家校沟通</button>` : ''}
                <button class="btn btn-ghost btn-sm" onclick="window.extra.updateAlertAction('${esc(a.alertKey)}','${a.actionStatus === 'FOLLOWED' ? 'ACTIVE' : 'FOLLOWED'}')">${a.actionStatus === 'FOLLOWED' ? '恢复' : '标已处理'}</button>
                <button class="btn btn-ghost btn-sm" onclick="window.extra.updateAlertAction('${esc(a.alertKey)}','SNOOZED')">选择延后日期</button>
                <button class="btn btn-ghost btn-sm" onclick="window.extra.updateAlertAction('${esc(a.alertKey)}','${a.actionStatus === 'DISMISSED' ? 'ACTIVE' : 'DISMISSED'}')">${a.actionStatus === 'DISMISSED' ? '取消忽略' : '忽略'}</button>
              </div>
            </div>
            <div class="inset" style="font-size:12.5px;margin-bottom:6px;">
              <strong>触发规则：</strong>${esc(a.triggerRule)}（时间范围：${esc(a.timeWindow)}）<br/>
              <strong>数据依据：</strong>${esc(a.evidence)}
            </div>
            <div style="font-size:12.5px;color:var(--ink-2);"><strong>建议措施：</strong>${a.measures.map((m) => esc(m)).join('；')}</div>
          </div>
        `
            )
            .join('') || '<div class="card" style="color:var(--ink-3);">当前阈值下暂无活跃学情提醒。</div>'
        }
      </div>
    </div>
  `;
  window.__activeAlertKeys = activeKeys;
}

async function saveAlertThresholds() {
  const cur = state.bootstrap.settings.alertThresholds;
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        alertThresholds: {
          ...cur,
          continuousDropRate: Number(document.getElementById('th-cdrop').value),
          singleSubjectDropRate: Number(document.getElementById('th-sdrop').value),
          imbalanceSpreadRate: Number(document.getElementById('th-spread').value),
          kpConcentrationLossRate: Number(document.getElementById('th-kp').value)
        }
      })
    });
    await refreshBootstrap();
    await renderCurrentView();
    toast('提醒规则已更新并重算');
  } catch (err) {
    toast(err.message);
  }
}

async function updateAlertAction(alertKey, status) {
  let until = '';
  if (status === 'SNOOZED') {
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const suggested = new Date(Date.now() + 7 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const res = await window.v4Form('延后学情提醒', [['until', '重新提醒日期', suggested, 'date']]);
    if (!res) return;
    if (!res.until || res.until <= today) {
      toast('请选择今天之后的日期');
      return;
    }
    until = res.until;
  }
  await api('/api/alerts/action', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alertKey, status, snooze_until: until, className: state.activeClass })
  });
  await refreshBootstrap();
  await renderCurrentView();
  toast('提醒状态已更新');
}

async function batchHandleAlerts(status) {
  const keys = window.__activeAlertKeys || [];
  if (!keys.length) return;
  await api('/api/alerts/action', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alertKeys: keys, status, className: state.activeClass })
  });
  await refreshBootstrap();
  await renderCurrentView();
  toast(`已批量更新 ${keys.length} 条提醒`);
}

/* ==================== 家校沟通（AI 真实生成 + 手动起草 + 合规审计） ==================== */
export async function renderCommunicationsView(root) {
  if (!state.activeExamId) {
    root.innerHTML = `
      <div class="card" style="text-align:center;padding:36px;">
        <h2 class="section-title">暂无考试数据</h2>
        <p class="section-sub" style="margin-bottom:14px;">录入考试成绩后，可结合学生真实学情起草或调用 AI 生成家校沟通内容。</p>
        <button class="btn btn-primary btn-sm" onclick="window.app.navigate('scores')">前往成绩管理</button>
      </div>`;
    return;
  }
  const [{ students }, commRes] = await Promise.all([
    api(`/api/students?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/comms?examId=${encodeURIComponent(state.activeExamId)}`)
  ]);
  const scenarios = state.bootstrap.scenarios;
  const styles = state.bootstrap.styles;
  const statuses = state.bootstrap.workflowStatuses;
  const comms = (commRes.communications || []).filter((c) => state.activeClass === 'ALL' || c.class_name === state.activeClass);
  if (!students.some((s) => s.student_uid === state.commStudentUid)) state.commStudentUid = students[0]?.student_uid || null;

  const curSc = scenarios.find((s) => s.id === state.commScenario) || scenarios[0];
  const activeComm = comms.find((c) => c.comm_id === state.selectedCommId) || comms[0] || null;
  const opts = state.commOptions;
  const hasModel = (state.bootstrap.llmProfiles || []).some((p) => p.is_enabled);

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
          <div>
            <h2 class="section-title">家校沟通</h2>
            <p class="section-sub">支持调用已配置大模型脱敏生成草稿或手动起草；内置隐私与合规审核，不自动发送微信或短信</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <a class="btn btn-ghost btn-sm" href="${authHref(`/api/reports/export?type=comm_log&examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}&format=xlsx`)}">导出记录 Excel</a>
            <a class="btn btn-ghost btn-sm" href="${authHref(`/api/reports/export?type=comm_log&examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}&format=docx`)}">批量导出 Word</a>
            <button id="batch-comm-btn" class="btn btn-green btn-sm" onclick="window.extra.batchGenerateComms()">AI 批量生成 (${students.length}人)</button>
          </div>
        </div>

        ${
          !hasModel
            ? `<div class="ai-error-box" style="margin-bottom:10px;">
                <span>尚未配置 AI 大模型：当前可使用「手动新建草稿」，如需 AI 自动起草请先配置模型。</span>
                <button class="btn btn-primary btn-sm" onclick="window.app.navigate('settings')">前往配置模型</button>
              </div>`
            : ''
        }

        <div class="inset" style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12.5px;">
            <label>场景 <select class="select" onchange="window.extra.onScenarioChange(this.value)">${scenarios.map((s) => `<option value="${esc(s.id)}" ${s.id === state.commScenario ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
            <label>风格 <select class="select" onchange="window.extra.onStyleChange(this.value)">${styles.map((s) => `<option value="${esc(s.id)}" ${s.id === state.commStyle ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
            <label style="${curSc.scope === 'class' ? 'opacity:0.5;' : ''}">对象 <select class="select" ${curSc.scope === 'class' ? 'disabled' : ''} onchange="window.extra.onCommStudentChange(this.value)">${students.map((st) => `<option value="${esc(st.student_uid)}" ${st.student_uid === state.commStudentUid ? 'selected' : ''}>${esc(st.real_name)} (${st.compositeRate ?? '—'}%)</option>`).join('')}</select></label>
            <label>字数 <select class="select" onchange="window.extra.setCommOpt('length',this.value)"><option value="short" ${opts.length === 'short' ? 'selected' : ''}>简洁短版</option><option value="medium" ${opts.length === 'medium' ? 'selected' : ''}>适中标准</option><option value="long" ${opts.length === 'long' ? 'selected' : ''}>细致长版</option></select></label>
            <button id="gen-one-comm-btn" class="btn btn-primary btn-sm" onclick="window.extra.generateOneComm()">AI 生成草稿</button>
            <button class="btn btn-ghost btn-sm" onclick="window.extra.createManualComm()">+ 手动新建草稿</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--ink-2);">
            <label><input type="checkbox" ${opts.includeData ? 'checked' : ''} onchange="window.extra.setCommOpt('includeData',this.checked)"/> 包含数据</label>
            <label><input type="checkbox" ${opts.includeGoal ? 'checked' : ''} onchange="window.extra.setCommOpt('includeGoal',this.checked)"/> 包含阶段目标</label>
            <label><input type="checkbox" ${opts.includeHomeAction ? 'checked' : ''} onchange="window.extra.setCommOpt('includeHomeAction',this.checked)"/> 包含家庭配合</label>
            <label><input type="checkbox" ${opts.hideExactScore ? 'checked' : ''} onchange="window.extra.setCommOpt('hideExactScore',this.checked)"/> 隐藏具体分数</label>
            <label><input type="checkbox" ${opts.colloquial ? 'checked' : ''} onchange="window.extra.setCommOpt('colloquial',this.checked)"/> 口语化表达</label>
          </div>
        </div>
      </div>

      <div class="grid grid-roster-split" style="align-items:start;">
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong style="font-size:13px;">草稿列表 (${comms.length})</strong>
            <span class="pill pill-green tabular">已审 ${comms.filter((c) => c.approved).length}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;max-height:520px;overflow-y:auto;">
            ${
              comms
                .map(
                  (c) => `
              <button onclick="window.extra.selectComm('${esc(c.comm_id)}')" class="nav-btn ${activeComm?.comm_id === c.comm_id ? 'active' : ''}" style="padding:8px 10px;">
                <div style="min-width:0;"><div style="font-weight:700;font-size:13px;">${esc(c.student_name)}</div><div style="font-size:11px;color:var(--ink-3);">${esc(c.scenario_label)} · ${esc(c.style_label)}</div></div>
                <span class="pill ${c.approved ? 'pill-green' : 'pill-warn'}" style="font-size:11px;">${esc(c.workflow_status)}</span>
              </button>
            `
                )
                .join('') || '<div class="inset" style="font-size:12px;color:var(--ink-3);">暂无沟通草稿，点击上方按钮新建或由 AI 生成。</div>'
            }
          </div>
        </div>

        <div class="card">
          ${
            activeComm
              ? `
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding-bottom:10px;border-bottom:1px solid var(--border);margin-bottom:12px;">
              <div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong style="font-size:15.5px;">${esc(activeComm.student_name)}</strong>
                  <span class="pill pill-blue">${esc(activeComm.scenario_label)}</span>
                  <span class="pill ${activeComm.audit?.passed ? 'pill-green' : 'pill-danger'}">${activeComm.audit?.passed ? '隐私与合规通过' : '合规告警'}</span>
                  <span class="pill pill-muted">${activeComm.generation_mode === 'AI_MODEL' ? 'AI 模型生成(已脱敏)' : '教师手动起草'}</span>
                </div>
                <div style="font-size:11.5px;color:var(--ink-3);margin-top:3px;">${esc(activeComm.llm_notice || '')}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center;">
                <select class="select" style="font-size:12px;padding:4px 8px;" onchange="window.extra.updateCommWorkflow('${esc(activeComm.comm_id)}',this.value)">
                  ${statuses.map((st) => `<option value="${esc(st)}" ${st === activeComm.workflow_status ? 'selected' : ''}>状态: ${esc(st)}</option>`).join('')}
                </select>
                <input type="date" class="input" style="font-size:12px;padding:4px 8px;" title="设置后续跟进时间" value="${esc(activeComm.follow_up_date || '')}" onchange="window.extra.updateCommFollowUp('${esc(activeComm.comm_id)}',this.value)" />
              </div>
            </div>

            ${activeComm.audit?.warnings?.length ? `<div style="margin-bottom:10px;display:flex;flex-direction:column;gap:5px;">${activeComm.audit.warnings.map((w) => `<div class="pill ${w.level === 'error' ? 'pill-danger' : 'pill-warn'}">${esc(w.message)}</div>`).join('')}</div>` : ''}

            <div class="wx-box" style="margin-bottom:10px;">
              <div style="font-size:12px;color:#2e5b47;margin-bottom:6px;display:flex;justify-content:space-between;">
                <span>沟通内容编辑（保存时自动复查隐私与措辞合规）</span>
                <span id="comm-len" class="tabular">${activeComm.content.length} 字</span>
              </div>
              <div class="wx-bubble">
                <textarea id="comm-editor" class="textarea" rows="9" style="border:0;padding:0;box-shadow:none;" oninput="document.getElementById('comm-len').textContent=this.value.length+' 字'">${esc(activeComm.content)}</textarea>
              </div>
            </div>

            ${
              activeComm.versions?.length > 1
                ? `
              <details class="inset" style="margin-bottom:10px;font-size:12px;">
                <summary style="cursor:pointer;font-weight:600;color:var(--blue);">历史版本对比（共 ${activeComm.versions.length} 个版本）</summary>
                <div class="grid grid-2" style="gap:8px;margin-top:8px;">
                  ${activeComm.versions.slice(0, 2).map((v) => `<div style="background:#fff;padding:8px;border-radius:8px;border:1px solid var(--border);"><div style="font-weight:700;margin-bottom:4px;">版本 v${v.version} · ${esc(v.style)}</div><div style="white-space:pre-wrap;color:var(--ink-2);max-height:150px;overflow-y:auto;">${esc(v.content)}</div></div>`).join('')}
                </div>
              </details>
            `
                : ''
            }

            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
              <button class="btn btn-ghost btn-sm" onclick="window.extra.saveCommEdit('${esc(activeComm.comm_id)}')">保存修改并复查合规</button>
              <button class="btn btn-primary btn-sm" onclick="window.extra.copyCommText('${esc(activeComm.comm_id)}')">复制正文并标为已复制</button>
            </div>
          `
              : '<div style="text-align:center;padding:38px;color:var(--ink-3);">创建或生成沟通草稿后，可在此编辑、合规复查并复制发送。</div>'
          }
        </div>
      </div>
    </div>
  `;
}

async function generateOneComm() {
  const btn = document.getElementById('gen-one-comm-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '模型生成中…';
  }
  try {
    const rec = await api('/api/comms/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: state.activeExamId,
        className: state.activeClass,
        studentUid: state.commStudentUid,
        scenario: state.commScenario,
        style: state.commStyle,
        options: state.commOptions
      })
    });
    state.selectedCommId = rec.comm_id;
    await renderCurrentView();
    toast(`已生成「${rec.student_name}」的${rec.scenario_label}`);
  } catch (err) {
    toast(err.message);
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'AI 生成草稿';
    }
  }
}

async function createManualComm() {
  try {
    const rec = await api('/api/comms/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: state.activeExamId,
        className: state.activeClass,
        studentUid: state.commStudentUid,
        scenario: state.commScenario,
        style: state.commStyle
      })
    });
    state.selectedCommId = rec.comm_id;
    await renderCurrentView();
    toast('已新建沟通草稿');
  } catch (err) {
    toast(err.message);
  }
}

async function batchGenerateComms() {
  const btn = document.getElementById('batch-comm-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '批量生成中…';
  }
  try {
    const sc = state.bootstrap.scenarios.find((s) => s.id === state.commScenario)?.scope === 'class' ? 'post_exam' : state.commScenario;
    const res = await api('/api/comms/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: state.activeExamId,
        className: state.activeClass,
        scenario: sc,
        style: state.commStyle,
        options: state.commOptions
      })
    });
    state.selectedCommId = res.communications[0]?.comm_id || null;
    await renderCurrentView();
    toast(`已生成 ${res.count} 份沟通草稿`);
  } catch (err) {
    toast(err.message);
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'AI 批量生成';
    }
  }
}

async function saveCommEdit(commId) {
  await api(`/api/comms/${encodeURIComponent(commId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: document.getElementById('comm-editor')?.value || '' })
  });
  await renderCurrentView();
  toast('已保存并完成隐私合规复查');
}
async function updateCommWorkflow(commId, workflow_status) {
  await api(`/api/comms/${encodeURIComponent(commId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workflow_status })
  });
  await renderCurrentView();
  toast(`沟通状态已更新为「${workflow_status}」`);
}
async function updateCommFollowUp(commId, follow_up_date) {
  await api(`/api/comms/${encodeURIComponent(commId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ follow_up_date })
  });
  toast(`已设置后续跟进日期：${follow_up_date}`);
}
async function copyCommText(commId) {
  const txt = document.getElementById('comm-editor')?.value || '';
  if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(txt).catch(() => {});
  await api(`/api/comms/${encodeURIComponent(commId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: txt, workflow_status: '已复制' })
  }).catch(() => {});
  await renderCurrentView();
  toast('已复制正文并标记为「已复制」');
}

/* ==================== 真实多轮流式 AI 助手（会话持久化 + 流式输出 + 停止生成） ==================== */
const QUICK_QUESTIONS = [
  '帮我分析当前班级最近一次考试的整体表现，给出下周讲评重点。',
  '请设计一份 45 分钟的错题讲评课教案框架。',
  '针对近期成绩出现波动的学生，怎么和家长做温和有效的电话沟通？',
  '帮我把当前未完成待办按轻重缓急排个优先顺序。'
];

let activeStreamAbort = null;
let isStreaming = false;
let activeConvData = null;

function renderMarkdownSafe(raw) {
  const text = String(raw || '');
  const blocks = [];
  let escaped = esc(text);
  // Preserve fenced code blocks
  escaped = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
    const idx = blocks.length;
    blocks.push(`<pre><code>${code}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });
  escaped = escaped
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^### (.+)$/gm, '<h4 style="margin:8px 0 4px;font-size:14px;">$1</h4>')
    .replace(/^## (.+)$/gm, '<h3 style="margin:10px 0 5px;font-size:15px;">$1</h3>')
    .replace(/^# (.+)$/gm, '<h2 style="margin:10px 0 6px;font-size:16px;">$1</h2>')
    .replace(/\n/g, '<br/>');
  return escaped.replace(/@@CODEBLOCK_(\d+)@@/g, (_m, i) => blocks[Number(i)] || '');
}

export async function renderAiChatView(root) {
  const res = await api('/api/ai/conversations');
  const conversations = res.conversations || [];
  const profiles = (res.profiles || []).filter((p) => p.is_enabled);
  state.aiConversations = conversations;

  if (!state.activeConversationId && conversations.length) {
    state.activeConversationId = conversations[0].conversation_id;
  }
  if (state.activeConversationId && !conversations.some((c) => c.conversation_id === state.activeConversationId)) {
    state.activeConversationId = conversations[0]?.conversation_id || null;
  }

  activeConvData = state.activeConversationId
    ? await api(`/api/ai/conversations/${encodeURIComponent(state.activeConversationId)}`).then((r) => r.conversation).catch(() => null)
    : null;

  const selectedProfileId = state.aiProfileId || activeConvData?.profile_id || profiles.find((p) => p.is_default)?.profile_id || profiles[0]?.profile_id || '';
  const attachContext = state.aiAttachContext !== undefined ? state.aiAttachContext : (activeConvData ? activeConvData.attach_context : true);
  const messages = activeConvData?.messages || [];

  root.innerHTML = `
    <div class="ai-studio">
      <!-- 左侧历史会话列表 -->
      <aside class="card ai-sidebar" aria-label="历史会话列表">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:14px;">历史会话</strong>
          <button class="btn btn-primary btn-sm" onclick="window.extra.newAiConversation()">+ 新建会话</button>
        </div>
        <div class="ai-conv-list" id="ai-conv-list">
          ${
            conversations.length
              ? conversations
                  .map(
                    (c) => `
                <div class="ai-conv-item ${c.conversation_id === state.activeConversationId ? 'active' : ''}">
                  <button class="ai-conv-main" type="button" onclick="window.extra.selectAiConversation('${esc(c.conversation_id)}')">
                    <div class="ai-conv-title">${esc(c.title)}</div>
                    <div class="ai-conv-meta">${c.message_count} 条消息 · ${esc(String(c.updated_at || '').slice(5, 16).replace('T', ' '))}</div>
                  </button>
                  <button class="btn btn-ghost btn-sm" style="padding:3px 6px;" title="重命名" onclick="window.extra.renameAiConversation('${esc(c.conversation_id)}','${esc(c.title)}')">改名</button>
                  <button class="btn btn-ghost btn-sm" style="padding:3px 6px;color:var(--danger);" title="删除会话" onclick="window.extra.deleteAiConversation('${esc(c.conversation_id)}')">删</button>
                </div>
              `
                  )
                  .join('')
              : '<div class="inset" style="font-size:12px;color:var(--ink-3);text-align:center;">暂无历史会话，直接提问将自动创建新会话。</div>'
          }
        </div>
      </aside>

      <!-- 右侧对话流与输入区 -->
      <section class="card ai-main" aria-label="AI 智能助手对话">
        <div class="ai-header">
          <div>
            <h2 class="section-title" id="ai-conv-heading">${esc(activeConvData?.title || 'AI 教学助手')}</h2>
            <p class="section-sub">支持自由提问、连续追问、上下文记忆与实时流式生成；学生姓名在服务端脱敏保护。</p>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <select id="ai-model-select" class="select" aria-label="选择大模型" onchange="window.extra.setAiProfile(this.value)">
              ${
                profiles.length
                  ? profiles.map((p) => `<option value="${esc(p.profile_id)}" ${p.profile_id === selectedProfileId ? 'selected' : ''}>${esc(p.name)} · ${esc(p.model_name)}</option>`).join('')
                  : '<option value="">尚未配置大模型</option>'
              }
            </select>
            <label style="font-size:12px;color:var(--ink-2);display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
              <input id="ai-attach-ctx" type="checkbox" ${attachContext ? 'checked' : ''} onchange="window.extra.setAiAttachContext(this.checked)"/>
              结合当前班级/考试数据
            </label>
            <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('settings')">模型设置</button>
          </div>
        </div>

        ${
          !profiles.length
            ? `<div class="ai-error-box">
                <span>尚未配置可用大模型 API。请先在「系统设置 → 大模型配置」填写 API Base URL、模型名称与 API Key。</span>
                <button class="btn btn-primary btn-sm" onclick="window.app.navigate('settings')">立即配置模型</button>
              </div>`
            : ''
        }

        <div id="ai-stream-box" class="ai-stream-box">
          ${
            messages.length
              ? messages.map((m) => renderAiMessageHtml(m)).join('')
              : `
                <div class="inset" style="margin:auto 0;text-align:center;padding:28px 20px;">
                  <div style="font-size:15px;font-weight:700;color:var(--ink-1);margin-bottom:6px;">开始一段新对话</div>
                  <div style="font-size:12.5px;color:var(--ink-3);margin-bottom:14px;">可以自由咨询教研设计、作业命题、家校沟通策略，或在勾选「结合当前班级/考试数据」后直接追问学情细节。</div>
                  <div class="ai-prompt-chips" style="justify-content:center;">
                    ${QUICK_QUESTIONS.map((q) => `<button type="button" class="btn btn-ghost btn-sm" onclick="window.extra.askAgent('${esc(q)}')">${esc(q)}</button>`).join('')}
                  </div>
                </div>
              `
          }
        </div>

        <form class="ai-composer" onsubmit="event.preventDefault();window.extra.submitChatInput();">
          <div class="ai-composer-row">
            <textarea id="chat-input" class="textarea" rows="2" placeholder="输入你的问题（Enter 发送，Shift+Enter 换行）…" onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();window.extra.submitChatInput();}"></textarea>
            <button id="ai-send-btn" class="btn btn-primary" type="submit">发送</button>
            <button id="ai-stop-btn" class="btn btn-danger" type="button" style="display:none;" onclick="window.extra.stopAiGeneration()">停止生成</button>
          </div>
        </form>
      </section>
    </div>
  `;

  const box = document.getElementById('ai-stream-box');
  if (box) box.scrollTop = box.scrollHeight;
}

function renderAiMessageHtml(m) {
  if (m.role === 'user') {
    return `
      <div class="ai-msg-row user">
        <div class="ai-bubble user">${esc(m.content).replace(/\n/g, '<br/>')}</div>
        <div class="ai-bubble-meta">${esc(String(m.created_at || '').slice(11, 19))}</div>
      </div>`;
  }
  if (m.status === 'error') {
    return `
      <div class="ai-msg-row assistant">
        <div class="ai-error-box" style="max-width:88%;">
          <span>调用失败：${esc(m.error_message || '模型接口返回错误')}</span>
          <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('settings')">检查模型配置</button>
        </div>
      </div>`;
  }
  return `
    <div class="ai-msg-row assistant">
      <div class="ai-bubble assistant">${renderMarkdownSafe(m.content || (m.status === 'stopped' ? '（已停止生成）' : ''))}</div>
      <div class="ai-bubble-meta">
        ${m.model_used ? `<span>模型：${esc(m.provider_name ? `${m.provider_name} / ${m.model_used}` : m.model_used)}</span>` : ''}
        ${m.context_summary ? `<span>上下文：${esc(m.context_summary)}</span>` : ''}
        ${m.status === 'stopped' ? '<span style="color:var(--warn);">已手动停止</span>' : ''}
      </div>
    </div>`;
}

async function newAiConversation() {
  if (isStreaming) stopAiGeneration();
  const res = await api('/api/ai/conversations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '新对话',
      className: state.activeClass,
      examId: state.activeExamId || '',
      profileId: state.aiProfileId || '',
      attachContext: state.aiAttachContext !== false
    })
  });
  state.activeConversationId = res.conversation.conversation_id;
  await renderCurrentView();
  document.getElementById('chat-input')?.focus();
}

async function selectAiConversation(id) {
  if (isStreaming) stopAiGeneration();
  state.activeConversationId = id;
  await renderCurrentView();
}

async function renameAiConversation(id, currentTitle) {
  const res = await window.v4Form('重命名会话', [['title', '会话标题', currentTitle]]);
  if (!res?.title?.trim()) return;
  await api(`/api/ai/conversations/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: res.title.trim() })
  });
  await renderCurrentView();
}

async function deleteAiConversation(id) {
  if (!confirm('确定删除该对话及其历史消息？此操作不可恢复。')) return;
  await api(`/api/ai/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (state.activeConversationId === id) state.activeConversationId = null;
  await renderCurrentView();
  toast('已删除会话');
}

function setAiProfile(id) {
  state.aiProfileId = id;
}

function setAiAttachContext(checked) {
  state.aiAttachContext = !!checked;
}

async function stopAiGeneration() {
  if (activeStreamAbort) {
    activeStreamAbort.abort();
    activeStreamAbort = null;
  }
  if (state.activeConversationId) {
    fetch(`/api/ai/conversations/${encodeURIComponent(state.activeConversationId)}/stop`, {
      method: 'POST',
      credentials: 'same-origin'
    }).catch(() => {});
  }
}

async function askAgent(question) {
  const q = String(question || '').trim();
  if (!q) return;
  if (isStreaming) {
    toast('当前正在生成回答，可点击「停止生成」中断后再提问');
    return;
  }

  // Ensure a conversation exists in SQLite
  if (!state.activeConversationId) {
    const created = await api('/api/ai/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: q.slice(0, 28),
        className: state.activeClass,
        examId: state.activeExamId || '',
        profileId: state.aiProfileId || '',
        attachContext: state.aiAttachContext !== false
      })
    });
    state.activeConversationId = created.conversation.conversation_id;
  }

  const convId = state.activeConversationId;
  const profileId = document.getElementById('ai-model-select')?.value || state.aiProfileId || '';
  const attachContext = document.getElementById('ai-attach-ctx')?.checked ?? (state.aiAttachContext !== false);

  const box = document.getElementById('ai-stream-box');
  if (box && box.querySelector('.ai-prompt-chips')) box.innerHTML = '';

  // Append user bubble immediately
  const userRow = document.createElement('div');
  userRow.className = 'ai-msg-row user';
  userRow.innerHTML = `<div class="ai-bubble user">${esc(q).replace(/\n/g, '<br/>')}</div>`;
  box?.appendChild(userRow);

  // Append streaming assistant bubble
  const aiRow = document.createElement('div');
  aiRow.className = 'ai-msg-row assistant';
  const bubble = document.createElement('div');
  bubble.className = 'ai-bubble assistant';
  bubble.innerHTML = '<span style="color:var(--ink-3);">正在连接模型</span><span class="ai-cursor"></span>';
  const meta = document.createElement('div');
  meta.className = 'ai-bubble-meta';
  aiRow.append(bubble, meta);
  box?.appendChild(aiRow);
  if (box) box.scrollTop = box.scrollHeight;

  isStreaming = true;
  activeStreamAbort = new AbortController();
  const sendBtn = document.getElementById('ai-send-btn');
  const stopBtn = document.getElementById('ai-stop-btn');
  if (sendBtn) sendBtn.style.display = 'none';
  if (stopBtn) stopBtn.style.display = 'inline-flex';

  let accumulated = '';
  let gotError = false;

  try {
    const resp = await fetch(`/api/ai/conversations/${encodeURIComponent(convId)}/messages/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      signal: activeStreamAbort.signal,
      body: JSON.stringify({
        content: q,
        profileId,
        className: state.activeClass,
        examId: state.activeExamId || '',
        attachContext
      })
    });

    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}));
      throw new Error(errJson.error || `请求失败（HTTP ${resp.status}）`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let sseBuf = '';
    let eventName = 'message';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split(/\r?\n/);
      sseBuf = lines.pop() || '';

      for (const rawLine of lines) {
        if (rawLine.startsWith('event:')) {
          eventName = rawLine.slice(6).trim();
          continue;
        }
        if (!rawLine.startsWith('data:')) continue;
        const dataStr = rawLine.slice(5).trim();
        if (!dataStr) continue;
        let payload;
        try { payload = JSON.parse(dataStr); } catch { continue; }

        if (eventName === 'delta' && payload.content) {
          accumulated += payload.content;
          bubble.innerHTML = renderMarkdownSafe(accumulated) + '<span class="ai-cursor"></span>';
          if (box) box.scrollTop = box.scrollHeight;
        } else if (eventName === 'done') {
          bubble.innerHTML = renderMarkdownSafe(accumulated || payload.content || (payload.status === 'stopped' ? '（已停止生成）' : ''));
          meta.innerHTML = [
            payload.model_used ? `<span>模型：${esc(payload.provider_name ? `${payload.provider_name} / ${payload.model_used}` : payload.model_used)}</span>` : '',
            payload.context_summary ? `<span>上下文：${esc(payload.context_summary)}</span>` : '',
            payload.replaced_count ? `<span>已脱敏保护 ${payload.replaced_count} 处学生信息</span>` : '',
            payload.status === 'stopped' ? '<span style="color:var(--warn);">已手动停止</span>' : ''
          ].filter(Boolean).join('');
        } else if (eventName === 'error') {
          gotError = true;
          aiRow.innerHTML = `
            <div class="ai-error-box" style="max-width:88%;">
              <span>${esc(payload.error || '模型调用失败')}</span>
              ${payload.needsConfig ? `<button class="btn btn-primary btn-sm" onclick="window.app.navigate('settings')">前往配置模型</button>` : ''}
            </div>`;
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      bubble.innerHTML = renderMarkdownSafe(accumulated || '（已停止生成）');
      meta.innerHTML = '<span style="color:var(--warn);">已手动停止生成</span>';
    } else if (!gotError) {
      aiRow.innerHTML = `
        <div class="ai-error-box" style="max-width:88%;">
          <span>${esc(err?.message || '网络连接异常，未能收到模型回复')}</span>
          <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('settings')">检查模型配置</button>
        </div>`;
    }
  } finally {
    isStreaming = false;
    activeStreamAbort = null;
    if (sendBtn?.isConnected) sendBtn.style.display = 'inline-flex';
    if (stopBtn?.isConnected) stopBtn.style.display = 'none';
    if (state.view === 'ai-chat') {
      // Refresh conversation list sidebar without disrupting the just-finished view
      api('/api/ai/conversations')
        .then((r) => {
          state.aiConversations = r.conversations || [];
          const listEl = document.getElementById('ai-conv-list');
          const heading = document.getElementById('ai-conv-heading');
          const cur = state.aiConversations.find((c) => c.conversation_id === state.activeConversationId);
          if (heading && cur) heading.textContent = cur.title;
          if (listEl) {
            listEl.innerHTML = state.aiConversations
              .map(
                (c) => `
              <div class="ai-conv-item ${c.conversation_id === state.activeConversationId ? 'active' : ''}">
                <button class="ai-conv-main" type="button" onclick="window.extra.selectAiConversation('${esc(c.conversation_id)}')">
                  <div class="ai-conv-title">${esc(c.title)}</div>
                  <div class="ai-conv-meta">${c.message_count} 条消息 · ${esc(String(c.updated_at || '').slice(5, 16).replace('T', ' '))}</div>
                </button>
                <button class="btn btn-ghost btn-sm" style="padding:3px 6px;" title="重命名" onclick="window.extra.renameAiConversation('${esc(c.conversation_id)}','${esc(c.title)}')">改名</button>
                <button class="btn btn-ghost btn-sm" style="padding:3px 6px;color:var(--danger);" title="删除会话" onclick="window.extra.deleteAiConversation('${esc(c.conversation_id)}')">删</button>
              </div>
            `
              )
              .join('');
          }
        })
        .catch(() => {});
    }
  }
}

function submitChatInput() {
  const inp = document.getElementById('chat-input');
  if (!inp?.value.trim()) return;
  const q = inp.value.trim();
  inp.value = '';
  askAgent(q);
}

/* ==================== 报告中心 ==================== */
export async function renderReportsView(root) {
  if (!state.activeExamId) {
    root.innerHTML = `
      <div class="card" style="text-align:center;padding:36px;">
        <h2 class="section-title">暂无考试数据</h2>
        <p class="section-sub" style="margin-bottom:14px;">录入成绩后即可生成并导出 Word、Excel、PDF 与 CSV 专业学情报告。</p>
        <button class="btn btn-primary btn-sm" onclick="window.app.navigate('scores')">前往成绩管理</button>
      </div>`;
    return;
  }
  const [{ students }, analysis] = await Promise.all([
    api(`/api/students?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/analysis/class?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`)
  ]);
  const types = state.bootstrap.reportTypes;
  const subjects = (analysis.subjectStats || []).map((s) => s.subject);
  if (!students.some((s) => s.student_uid === state.reportStudentUid)) state.reportStudentUid = students[0]?.student_uid || null;
  if (!subjects.includes(state.reportSubject)) state.reportSubject = subjects[0] || null;

  const activeType = types.find((t) => t.id === state.reportType) || types[0];
  const qs = `type=${encodeURIComponent(activeType.id)}&examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}&studentUid=${encodeURIComponent(state.reportStudentUid || '')}&subject=${encodeURIComponent(state.reportSubject || '')}&customTitle=${encodeURIComponent(state.reportCustomTitle)}&hideExactScore=${state.reportHideScore}&showSignature=${state.reportShowSig}`;
  const preview = await api(`/api/reports/preview?${qs}`);

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <h2 class="section-title">报告中心</h2>
        <p class="section-sub" style="margin-bottom:10px;">每次导出前自动执行隐私合规校验，防止个体或家长报告误包含其他学生信息</p>
        <div class="grid grid-4" style="gap:8px;">
          ${types
            .map(
              (t) => `
            <button class="inset" style="text-align:left;cursor:pointer;padding:10px;${t.id === activeType.id ? 'border-color:var(--blue);background:var(--blue-soft);' : ''}" onclick="window.extra.selectReportType('${esc(t.id)}')">
              <div style="font-weight:700;font-size:12.5px;color:${t.id === activeType.id ? 'var(--blue)' : 'var(--ink-1)'};">${esc(t.title)}</div>
              <div style="font-size:11px;color:var(--ink-3);margin-top:2px;">${esc(t.desc)}</div>
            </button>
          `
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--border);margin-bottom:12px;">
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12.5px;">
            ${activeType.needsStudent ? `<select class="select" onchange="window.extra.setReportStudent(this.value)">${students.map((s) => `<option value="${esc(s.student_uid)}" ${s.student_uid === state.reportStudentUid ? 'selected' : ''}>${esc(s.real_name)}</option>`).join('')}</select>` : ''}
            ${activeType.needsSubject ? `<select class="select" onchange="window.extra.setReportSubject(this.value)">${subjects.map((sub) => `<option value="${esc(sub)}" ${sub === state.reportSubject ? 'selected' : ''}>${esc(sub)}</option>`).join('')}</select>` : ''}
            <input class="input" style="width:180px;" placeholder="自定义报告标题（可选）" value="${esc(state.reportCustomTitle)}" onchange="window.extra.setReportTitle(this.value)" />
            <label><input type="checkbox" ${state.reportHideScore ? 'checked' : ''} onchange="window.extra.setReportOpt('reportHideScore',this.checked)"/> 隐藏具体分数</label>
            <label><input type="checkbox" ${state.reportShowSig ? 'checked' : ''} onchange="window.extra.setReportOpt('reportShowSig',this.checked)"/> 含教师签字区</label>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <a class="btn btn-primary btn-sm" href="${authHref(`/api/reports/export?${qs}&format=docx`)}">Word (.docx)</a>
            <a class="btn btn-green btn-sm" href="${authHref(`/api/reports/export?${qs}&format=xlsx`)}">Excel (.xlsx)</a>
            <a class="btn btn-ghost btn-sm" href="${authHref(`/api/reports/export?${qs}&format=pdf`)}">PDF (.pdf)</a>
            <a class="btn btn-ghost btn-sm" href="${authHref(`/api/reports/export?${qs}&format=csv`)}">CSV</a>
            <button class="btn btn-ghost btn-sm" onclick="window.print()">打印预览</button>
          </div>
        </div>

        <div class="inset" style="margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;${preview.privacyCheck?.passed ? 'border-color:rgba(45,138,104,0.3);background:var(--green-soft);' : 'border-color:var(--danger);background:var(--danger-soft);'}">
          <div style="font-size:12.5px;font-weight:600;color:${preview.privacyCheck?.passed ? '#1c5a42' : 'var(--danger)'};">
            导出前隐私与合规检查：${preview.privacyCheck?.passed ? '通过（未检测到未授权学生信息或违规排名暴露）' : '发现隐私风险，已阻止导出'}
          </div>
          <span style="font-size:11.5px;color:var(--ink-3);">${esc(preview.privacyCheck?.note || '个体与家长报告强隔离检查')}</span>
        </div>

        <h3 style="margin:0 0 4px;font-size:16px;">${esc(preview.title)}</h3>
        <div style="font-size:12px;color:var(--ink-3);margin-bottom:14px;">${esc(preview.subtitle)}</div>
        <div style="display:flex;flex-direction:column;gap:14px;">
          ${preview.sections
            .map(
              (sec) => `
            <div>
              <h4 style="font-size:14px;color:var(--blue);margin:0 0 6px;">${esc(sec.heading)}</h4>
              ${(sec.paragraphs || []).map((p) => `<p style="margin:0 0 6px;font-size:13px;color:var(--ink-2);">${esc(p)}</p>`).join('')}
              ${sec.table?.headers?.length ? `<div class="table-wrap"><table class="data-table"><thead><tr>${sec.table.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${sec.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
}

/* ==================== 系统设置（服务端加密大模型管理 + 学校班级与学科规则 + 数据主权） ==================== */
let editingLlmId = '';
let discoveredModels = [];

export async function renderSettingsView(root) {
  const { subjectRules, analysisRules } = state.bootstrap.settings;
  const org = state.bootstrap.organization || {};
  const llmData = await api('/api/settings/llm/profiles');
  const profiles = llmData.profiles || [];
  const providerTypes = llmData.providerTypes || state.bootstrap.providerTypes || [];
  const canEdit = state.bootstrap.currentUser.perms.canEditSettings || state.bootstrap.currentUser.perms.canManageUsers;
  const isAdmin = state.bootstrap.currentUser.perms.canManageUsers;
  const editing = profiles.find((p) => p.profile_id === editingLlmId) || null;

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <!-- 1. 大模型接入配置（服务端加密保管 API Key） -->
      <section class="card" id="llm-settings-card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
          <div>
            <h2 class="section-title">大模型接入与密钥管理</h2>
            <p class="section-sub">支持 OpenAI 兼容接口（DeepSeek / 通义千问 / 智谱 / Kimi / OpenAI）、Anthropic、Gemini 与本地 Ollama；API Key 由服务端采用 AES-256-GCM 加密存储，永不向前端明文返回。</p>
          </div>
          ${canEdit ? `<button class="btn btn-primary btn-sm" onclick="window.extra.startNewLlmProfile()">+ 新增模型配置</button>` : ''}
        </div>

        <div class="v48-model-list" style="margin-bottom:14px;">
          ${
            profiles.length
              ? profiles
                  .map(
                    (p) => `
                <article class="v48-model-item" data-active="${p.is_default}" data-editing="${p.profile_id === editingLlmId}">
                  <div class="v48-model-item-head">
                    <strong>${esc(p.name)}</strong>
                    <span class="pill ${p.is_default ? 'pill-green' : 'pill-muted'}">${p.is_default ? '默认使用' : '已保存'}</span>
                  </div>
                  <div class="v48-model-id">${esc(p.model_name)} · 密钥：${p.has_api_key ? esc(p.api_key_masked || '已加密存储') : '未设置'}</div>
                  <small class="v48-model-url">${esc(p.base_url)}</small>
                  <div class="v48-model-actions" style="margin-top:8px;">
                    ${!p.is_default ? `<button class="btn btn-primary btn-sm" onclick="window.extra.setDefaultLlm('${esc(p.profile_id)}')">设为默认</button>` : ''}
                    <button class="btn btn-ghost btn-sm" onclick="window.extra.testSavedLlm('${esc(p.profile_id)}')">测试连接</button>
                    ${canEdit ? `<button class="btn btn-ghost btn-sm" onclick="window.extra.editLlmProfile('${esc(p.profile_id)}')">编辑</button>` : ''}
                    ${canEdit ? `<button class="btn btn-danger btn-sm" onclick="window.extra.deleteLlmProfile('${esc(p.profile_id)}','${esc(p.name)}')">删除</button>` : ''}
                  </div>
                </article>
              `
                  )
                  .join('')
              : '<div class="inset" style="color:var(--ink-3);grid-column:1/-1;">尚未添加模型配置。请在下方填写您的模型服务地址、模型名称与 API Key 并保存。</div>'
          }
        </div>

        ${
          canEdit
            ? `
          <form class="inset" style="display:flex;flex-direction:column;gap:10px;" onsubmit="event.preventDefault();window.extra.saveLlmProfile();">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong style="font-size:13px;">${editing ? `正在编辑：${esc(editing.name)}` : '添加新的模型配置'}</strong>
              ${editing ? `<button type="button" class="btn btn-ghost btn-sm" onclick="window.extra.startNewLlmProfile()">切换为新建</button>` : ''}
            </div>
            <div class="grid grid-2" style="gap:10px;font-size:12.5px;">
              <label>配置名称
                <input id="llm-name" class="input" style="width:100%;margin-top:4px;" value="${esc(editing?.name || '')}" placeholder="例如：DeepSeek 日常教研 / 本地 Ollama" required/>
              </label>
              <label>接口协议类型
                <select id="llm-provider-type" class="select" style="width:100%;margin-top:4px;" onchange="window.extra.onProviderTypeChange(this.value)">
                  ${providerTypes.map((t) => `<option value="${esc(t.id)}" ${(editing?.provider_type || 'openai_compatible') === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
                </select>
              </label>
              <label>API Base URL
                <input id="llm-url" class="input" style="width:100%;margin-top:4px;" value="${esc(editing?.base_url || '')}" placeholder="例如：https://api.deepseek.com/v1" required/>
              </label>
              <label>模型名称
                <input id="llm-model" class="input" style="width:100%;margin-top:4px;" value="${esc(editing?.model_name || '')}" placeholder="例如：deepseek-chat / qwen-plus / gpt-4o-mini" required/>
              </label>
              <label>API Key（保存后服务端加密保管）
                <input id="llm-key" class="input" type="password" autocomplete="new-password" style="width:100%;margin-top:4px;" placeholder="${editing?.has_api_key ? `已加密保存（${editing.api_key_masked}），留空保持原密钥` : '请粘贴您的模型 API Key（本地 Ollama 可留空）'}"/>
              </label>
              <div class="grid grid-2" style="gap:8px;">
                <label>温度 (0–2)
                  <input id="llm-temp" class="input tabular" type="number" step="0.05" min="0" max="2" style="width:100%;margin-top:4px;" value="${editing?.temperature ?? 0.45}"/>
                </label>
                <label>最大输出 Token
                  <input id="llm-maxtok" class="input tabular" type="number" min="64" max="32768" style="width:100%;margin-top:4px;" value="${editing?.max_tokens ?? 2048}"/>
                </label>
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:14px;font-size:12.5px;align-items:center;">
              <label><input id="llm-desens" type="checkbox" ${editing ? (editing.desensitize_pii ? 'checked' : '') : 'checked'}/> 调用模型前在服务端自动脱敏学生姓名与学号（推荐开启）</label>
              <label><input id="llm-default" type="checkbox" ${editing ? (editing.is_default ? 'checked' : '') : !profiles.length ? 'checked' : ''}/> 设为默认模型</label>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <button class="btn btn-primary btn-sm" type="submit">保存模型配置</button>
              <button class="btn btn-ghost btn-sm" type="button" onclick="window.extra.testDraftLlm()">测试当前填写的连接</button>
              <button class="btn btn-ghost btn-sm" type="button" onclick="window.extra.fetchServerModels()">获取可用模型列表</button>
              <select id="llm-discovered-select" class="select" style="display:none;max-width:240px;" onchange="if(this.value)document.getElementById('llm-model').value=this.value"></select>
              <span id="llm-test-status" class="section-sub"></span>
            </div>
          </form>
        `
            : ''
        }
      </section>

      <!-- 2. 学校信息、班级与学科规则 -->
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
          <div>
            <h2 class="section-title">学校信息、班级与学科规则</h2>
            <p class="section-sub">配置各科满分、及格线、优秀线与综合折算权重；系统按实考成绩核算，缺考/免考不按 0 分计入</p>
          </div>
          ${
            canEdit
              ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="btn btn-ghost btn-sm" onclick="window.app.promptCreateClass()">+ 新增班级</button>
                  <button class="btn btn-ghost btn-sm" onclick="window.extra.v4AddSubject()">+ 添加学科</button>
                  <button class="btn btn-primary btn-sm" onclick="window.extra.saveAllSubjectRules()">保存学校与学科规则</button>
                </div>`
              : ''
          }
        </div>
        <div class="inset" style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:12px;font-size:12.5px;align-items:center;">
          <label>学校名称 <input id="org-name" class="input" style="width:170px;" ${!canEdit ? 'disabled' : ''} value="${esc(org.name || '')}"/></label>
          <label>学期 <input id="org-sem" class="input" style="width:140px;" ${!canEdit ? 'disabled' : ''} value="${esc(org.semester || '')}"/></label>
          <label>阶段目标得分率(%) <input id="ar-target" class="input tabular" style="width:68px;" type="number" ${!canEdit ? 'disabled' : ''} value="${analysisRules.targetScoreRate || 80}"/></label>
          <label>数据保留天数 <input id="ar-retain" class="input tabular" style="width:74px;" type="number" ${!canEdit ? 'disabled' : ''} value="${analysisRules.retentionDays || 365}"/></label>
          <span style="font-size:12px;color:var(--ink-3);">当前已建班级：${(state.bootstrap.classes || []).length ? esc(state.bootstrap.classes.join('、')) : '暂无（点击右上角新增班级）'}</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>学科</th><th class="num">满分</th><th class="num">及格线</th><th class="num">优秀线</th><th class="num">低分线</th><th class="num">权重</th></tr></thead>
            <tbody>
              ${Object.entries(subjectRules)
                .map(
                  ([sub, r]) => `
                <tr>
                  <td><strong>${esc(sub)}</strong></td>
                  <td class="num"><input data-sub="${esc(sub)}" data-k="fullScore" class="input tabular" style="width:70px;text-align:right;" type="number" ${!canEdit ? 'disabled' : ''} value="${r.fullScore}"/></td>
                  <td class="num"><input data-sub="${esc(sub)}" data-k="passScore" class="input tabular" style="width:70px;text-align:right;" type="number" ${!canEdit ? 'disabled' : ''} value="${r.passScore}"/></td>
                  <td class="num"><input data-sub="${esc(sub)}" data-k="excellentScore" class="input tabular" style="width:70px;text-align:right;" type="number" ${!canEdit ? 'disabled' : ''} value="${r.excellentScore}"/></td>
                  <td class="num"><input data-sub="${esc(sub)}" data-k="lowScore" class="input tabular" style="width:70px;text-align:right;" type="number" ${!canEdit ? 'disabled' : ''} value="${r.lowScore}"/></td>
                  <td class="num"><input data-sub="${esc(sub)}" data-k="weight" class="input tabular" style="width:64px;text-align:right;" type="number" step="0.1" ${!canEdit ? 'disabled' : ''} value="${r.weight ?? 1.0}"/></td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </section>

      <!-- 3. 数据备份与恢复 -->
      ${
        isAdmin
          ? `
        <section class="card">
          <h2 class="section-title">数据备份、迁移与清理</h2>
          <p class="section-sub" style="margin-bottom:12px;">全部业务数据持久化在独立 SQLite 数据库中。备份文件不含登录密码与模型 API Key，确保迁移过程安全可控。</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <a class="btn btn-ghost btn-sm" href="${authHref('/api/data/backup')}">导出全量 JSON 备份</a>
            <label class="btn btn-ghost btn-sm" style="cursor:pointer;">从 JSON 备份恢复<input type="file" accept=".json" style="display:none;" onchange="window.extra.restoreJsonBackup(this.files[0])"/></label>
            <button class="btn btn-danger btn-sm" onclick="window.extra.clearAllLocalData()">清空全部业务数据</button>
          </div>
        </section>
      `
          : ''
      }
    </div>
  `;
}

function onProviderTypeChange(val) {
  const urlEl = document.getElementById('llm-url');
  const modelEl = document.getElementById('llm-model');
  if (!urlEl || !modelEl) return;
  if (val === 'ollama' && !urlEl.value) {
    urlEl.value = 'http://127.0.0.1:11434/v1';
    modelEl.value = modelEl.value || 'qwen2.5:7b';
  } else if (val === 'anthropic' && !urlEl.value) {
    urlEl.value = 'https://api.anthropic.com';
    modelEl.value = modelEl.value || 'claude-sonnet-4-20250514';
  } else if (val === 'gemini' && !urlEl.value) {
    urlEl.value = 'https://generativelanguage.googleapis.com';
    modelEl.value = modelEl.value || 'gemini-2.5-flash';
  }
}

function startNewLlmProfile() {
  editingLlmId = '';
  renderCurrentView();
}

function editLlmProfile(profileId) {
  editingLlmId = profileId;
  renderCurrentView();
}

async function saveLlmProfile() {
  try {
    const payload = {
      profile_id: editingLlmId || undefined,
      name: document.getElementById('llm-name').value.trim(),
      provider_type: document.getElementById('llm-provider-type').value,
      base_url: document.getElementById('llm-url').value.trim(),
      model_name: document.getElementById('llm-model').value.trim(),
      api_key: document.getElementById('llm-key').value.trim(),
      temperature: Number(document.getElementById('llm-temp').value),
      max_tokens: Number(document.getElementById('llm-maxtok').value),
      desensitize_pii: document.getElementById('llm-desens').checked,
      is_default: document.getElementById('llm-default').checked
    };
    const res = await api('/api/settings/llm/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    editingLlmId = res.profile.profile_id;
    await refreshBootstrap();
    await renderCurrentView();
    toast(`已安全保存模型配置「${res.profile.name}」`);
  } catch (err) {
    toast(err.message);
  }
}

async function setDefaultLlm(profileId) {
  try {
    await api(`/api/settings/llm/profiles/${encodeURIComponent(profileId)}/default`, { method: 'POST' });
    await refreshBootstrap();
    await renderCurrentView();
    toast('已切换默认大模型');
  } catch (err) {
    toast(err.message);
  }
}

async function deleteLlmProfile(profileId, name) {
  if (!confirm(`确定删除模型配置「${name}」？`)) return;
  try {
    await api(`/api/settings/llm/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
    if (editingLlmId === profileId) editingLlmId = '';
    await refreshBootstrap();
    await renderCurrentView();
    toast(`已删除模型配置「${name}」`);
  } catch (err) {
    toast(err.message);
  }
}

async function testSavedLlm(profileId) {
  const statusEl = document.getElementById('llm-test-status');
  if (statusEl) statusEl.textContent = '正在测试模型连通性…';
  try {
    const res = await api('/api/settings/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile_id: profileId })
    });
    if (statusEl) statusEl.textContent = res.message;
    toast(res.message);
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
    toast(err.message);
  }
}

async function testDraftLlm() {
  const statusEl = document.getElementById('llm-test-status');
  if (statusEl) statusEl.textContent = '正在测试连接…';
  try {
    const res = await api('/api/settings/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile_id: editingLlmId || undefined,
        provider_type: document.getElementById('llm-provider-type').value,
        base_url: document.getElementById('llm-url').value.trim(),
        model_name: document.getElementById('llm-model').value.trim(),
        api_key: document.getElementById('llm-key').value.trim()
      })
    });
    if (statusEl) statusEl.textContent = res.message;
    toast(res.message);
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
    toast(err.message);
  }
}

async function fetchServerModels() {
  const statusEl = document.getElementById('llm-test-status');
  const sel = document.getElementById('llm-discovered-select');
  if (statusEl) statusEl.textContent = '正在查询可用模型…';
  try {
    const res = await api('/api/settings/llm/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile_id: editingLlmId || undefined,
        provider_type: document.getElementById('llm-provider-type').value,
        base_url: document.getElementById('llm-url').value.trim(),
        api_key: document.getElementById('llm-key').value.trim()
      })
    });
    if (!res.ok) {
      if (statusEl) statusEl.textContent = res.message || '未能拉取模型列表，请手动填写模型名称';
      return;
    }
    discoveredModels = res.models || [];
    if (sel && discoveredModels.length) {
      sel.innerHTML = `<option value="">选择已发现模型（${discoveredModels.length} 个）</option>` + discoveredModels.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
      sel.style.display = 'inline-block';
    }
    if (statusEl) statusEl.textContent = `已发现 ${discoveredModels.length} 个模型`;
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
  }
}

async function v4AddSubject() {
  if (!state.bootstrap.currentUser.perms.canManageUsers && !state.bootstrap.currentUser.perms.canEditSettings) {
    toast('当前角色无权新增学科');
    return;
  }
  const x = await window.v4Form('添加学科', [
    ['name', '学科名称', ''],
    ['full', '满分', 100, 'number']
  ]);
  if (!x || !x.name.trim()) return;
  const f = Number(x.full);
  if (!Number.isFinite(f) || f < 1) {
    toast('请填写有效满分');
    return;
  }
  const name = x.name.trim();
  if (state.bootstrap.settings.subjectRules[name]) {
    toast('该学科已存在');
    return;
  }
  await api('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subjectRules: {
        [name]: {
          fullScore: f,
          passScore: Math.round(0.6 * f),
          excellentScore: Math.round(0.85 * f),
          lowScore: Math.round(0.45 * f),
          weight: 1
        }
      }
    })
  });
  await refreshBootstrap();
  await renderCurrentView();
  toast(`已添加学科「${name}」`);
}

async function saveAllSubjectRules() {
  const rules = {};
  document.querySelectorAll('input[data-sub]').forEach((el) => {
    if (!rules[el.dataset.sub]) rules[el.dataset.sub] = {};
    rules[el.dataset.sub][el.dataset.k] = Number(el.value);
  });
  await api('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subjectRules: rules,
      organization: {
        name: document.getElementById('org-name').value.trim(),
        semester: document.getElementById('org-sem').value.trim()
      },
      analysisRules: {
        targetScoreRate: Number(document.getElementById('ar-target').value),
        retentionDays: Number(document.getElementById('ar-retain').value),
        enableScaleConversion: true
      }
    })
  });
  await refreshBootstrap();
  toast('已保存学校信息与学科规则');
}

async function restoreJsonBackup(file) {
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    await api('/api/data/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(json)
    });
    await refreshBootstrap();
    await renderCurrentView();
    toast('已从备份恢复业务数据');
  } catch (err) {
    toast(`恢复失败：${err.message}`);
  }
}

async function clearAllLocalData() {
  if (!window.confirm('确定清空全部班级、学生、考试与教学业务数据吗？账号与模型配置将保留，此操作不可撤销。')) return;
  await api('/api/data/clear', { method: 'POST' });
  state.activeExamId = null;
  state.activeClass = 'ALL';
  await refreshBootstrap();
  await renderCurrentView();
  toast('已清空全部业务数据');
}

window.extra = {
  saveAlertThresholds,
  updateAlertAction,
  batchHandleAlerts,
  onScenarioChange: (v) => { state.commScenario = v; renderCurrentView(); },
  onStyleChange: (v) => { state.commStyle = v; renderCurrentView(); },
  onCommStudentChange: (v) => { state.commStudentUid = v; },
  setCommOpt: (k, v) => { state.commOptions[k] = v; },
  selectComm: (id) => { state.selectedCommId = id; renderCurrentView(); },
  generateOneComm,
  createManualComm,
  batchGenerateComms,
  saveCommEdit,
  updateCommWorkflow,
  updateCommFollowUp,
  copyCommText,
  askAgent,
  submitChatInput,
  newAiConversation,
  selectAiConversation,
  renameAiConversation,
  deleteAiConversation,
  setAiProfile,
  setAiAttachContext,
  stopAiGeneration,
  selectReportType: (id) => { state.reportType = id; renderCurrentView(); },
  setReportStudent: (uid) => { state.reportStudentUid = uid; renderCurrentView(); },
  setReportSubject: (s) => { state.reportSubject = s; renderCurrentView(); },
  setReportTitle: (t) => { state.reportCustomTitle = t; renderCurrentView(); },
  setReportOpt: (k, v) => { state[k] = v; renderCurrentView(); },
  onProviderTypeChange,
  startNewLlmProfile,
  editLlmProfile,
  saveLlmProfile,
  setDefaultLlm,
  deleteLlmProfile,
  testSavedLlm,
  testDraftLlm,
  fetchServerModels,
  v4AddSubject,
  saveAllSubjectRules,
  restoreJsonBackup,
  clearAllLocalData
};
