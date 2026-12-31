import { api, esc, refreshBootstrap, renderCurrentView, state, toast } from './app.js';

/* ==================== 教学干预（临时学习小组 + 教学策略 + 干预效果追踪） ==================== */
export async function renderInterventionsView(root) {
  if (!state.activeExamId) {
    root.innerHTML = `
      <div class="card" style="text-align:center;padding:36px;">
        <h2 class="section-title">暂无考试数据</h2>
        <p class="section-sub" style="margin-bottom:14px;">录入或导入考试成绩后，系统将自动生成阶段性学习小组与干预效果对比。</p>
        <button class="btn btn-primary btn-sm" onclick="window.app.navigate('scores')">前往成绩管理</button>
      </div>`;
    return;
  }
  const [data, stuRes] = await Promise.all([
    api(`/api/interventions?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/students?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`)
  ]);
  const students = stuRes.students || [];
  const subs = Object.keys(data.exam?.subjects || {});

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
          <div>
            <h2 class="section-title">阶段性学习小组（有效期至 ${esc(data.expiresAt)}）</h2>
            <p class="section-sub">每组展示清晰的分组依据、教学目标、执行措施与调整条件，到期后按最新成绩动态更新</p>
          </div>
          <span class="pill pill-green">动态更新 · 不贴固定标签</span>
        </div>
        <div class="grid grid-2">
          ${data.groups
            .map(
              (g) => `
            <div class="inset" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong style="font-size:14px;color:var(--blue);">${esc(g.name)}</strong>
                  <span class="pill pill-muted tabular">${g.students.length} 人 · 有效至 ${esc(g.expiresAt)}</span>
                </div>
                <div style="font-size:12px;color:var(--ink-3);margin-top:4px;">规则：${esc(g.rule)} | 依据：${esc(g.evidence)}</div>
                <div style="display:flex;flex-wrap:wrap;gap:5px;margin:8px 0;">
                  ${
                    g.students.length
                      ? g.students
                          .slice(0, 12)
                          .map(
                            (s) =>
                              `<button class="btn btn-ghost btn-sm" style="padding:3px 7px;" onclick="window.app.navigate('students',{studentUid:'${esc(s.student_uid)}'})">${esc(s.real_name)} <span class="tabular" style="color:var(--ink-3);">${esc(s.metric)}</span></button>`
                          )
                          .join('') + (g.students.length > 12 ? `<span class="pill pill-muted">+${g.students.length - 12}人</span>` : '')
                      : '<span style="font-size:12px;color:var(--ink-3);">当前考试暂无符合条件的学生</span>'
                  }
                </div>
                <div style="font-size:12.5px;color:var(--ink-2);"><strong>教学目标：</strong>${esc(g.goal)}</div>
                <ul style="margin:4px 0 6px;padding-left:18px;font-size:12px;color:var(--ink-2);">
                  ${g.measures.map((m) => `<li>${esc(m)}</li>`).join('')}
                </ul>
                <div style="font-size:11.5px;color:var(--green);"><strong>退出/调整条件：</strong>${esc(g.exitCriteria)}</div>
              </div>
              ${
                g.students.length
                  ? `<div style="display:flex;gap:6px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border);">
                      <button class="btn btn-green btn-sm" onclick="window.v2.batchCommByGroup('${esc(g.id)}','${esc(g.name)}')">按本组批量生成家校沟通</button>
                    </div>`
                  : ''
              }
            </div>
          `
            )
            .join('')}
        </div>
      </div>

      <div class="card">
        <h2 class="section-title" style="margin-bottom:10px;">一线可执行教学策略</h2>
        <div class="grid grid-2" style="gap:10px;">
          ${data.strategies
            .map((s) => `<div class="inset"><div style="font-weight:700;font-size:13px;color:var(--blue);margin-bottom:4px;">${esc(s.category)}</div><div style="font-size:12.5px;color:var(--ink-2);">${esc(s.text)}</div></div>`)
            .join('')}
        </div>
      </div>

      <div class="grid grid-main-split" style="align-items:start;">
        <div class="card">
          <h2 class="section-title" style="margin-bottom:12px;">教学干预记录与前后效果追踪（${data.interventions.length} 项）</h2>
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${
              data.interventions.length
                ? data.interventions
                    .map(
                      (it) => `
                  <div class="inset" style="border-left:4px solid ${it.effectSummary.avgDeltaRate > 0 ? 'var(--green)' : 'var(--blue)'};">
                    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
                      <div>
                        <strong>${esc(it.intervention_type)}</strong>
                        <span class="pill pill-blue">${esc(it.class_name)} · ${esc(it.subject)}</span>
                        <span class="pill ${it.status === 'EVALUATED' ? 'pill-green' : 'pill-warn'}">${esc(it.status === 'EVALUATED' ? '已评估' : it.status === 'CLOSED' ? '已结案' : '进行中')}</span>
                      </div>
                      <span style="font-size:12px;color:var(--ink-3);" class="tabular">${esc(it.intervention_date)}</span>
                    </div>
                    <div style="font-size:12.5px;color:var(--ink-2);margin-top:6px;"><strong>措施：</strong>${esc(it.measures)}</div>
                    <div style="font-size:12.5px;color:var(--ink-2);margin-top:3px;"><strong>预期目标：</strong>${esc(it.expected_goal)}</div>
                    <div style="font-size:12.5px;margin-top:6px;padding:8px 10px;border-radius:8px;background:var(--surface);border:1px solid var(--border);">
                      <strong>前后自动对比（基线：${esc(it.baselineExamTitle)}${it.afterExamTitle ? ` → 后续：${esc(it.afterExamTitle)}` : ''}）：</strong>
                      <div style="margin-top:4px;color:${it.effectSummary.avgDeltaRate > 0 ? 'var(--green)' : 'var(--ink-2)'};font-weight:600;">
                        ${it.effectSummary.hasFollowUpExam ? `平均得分率变化 ${it.effectSummary.avgDeltaRate >= 0 ? '+' : ''}${it.effectSummary.avgDeltaRate}%（${it.effectSummary.improvedCount}/${it.effectSummary.totalEvaluated}人提升）· ${esc(it.effectSummary.verdict)}` : esc(it.effectSummary.verdict)}
                      </div>
                      <div style="font-size:12px;color:var(--ink-3);margin-top:4px;">
                        ${it.studentEffects.map((se) => `${esc(se.real_name)}: ${se.beforeRate ?? '—'}% → ${se.afterRate ?? '—'}%${se.deltaRate !== null ? ` (${se.deltaRate >= 0 ? '+' : ''}${se.deltaRate}%)` : ''}`).join(' ｜ ')}
                      </div>
                    </div>
                    <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
                      <button class="btn btn-ghost btn-sm" onclick="window.v2.markInterventionStatus('${esc(it.intervention_id)}','EVALUATED')">标为已评估</button>
                      <button class="btn btn-ghost btn-sm" onclick="window.v2.markInterventionStatus('${esc(it.intervention_id)}','CLOSED')">结案归档</button>
                    </div>
                  </div>
                `
                    )
                    .join('')
                : '<div class="inset" style="color:var(--ink-3);">暂无教学干预记录，可在右侧新增。</div>'
            }
          </div>
        </div>

        <div class="card">
          <h2 class="section-title" style="margin-bottom:10px;">登记新的教学干预</h2>
          <form style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;" onsubmit="event.preventDefault();window.v2.submitIntervention();">
            <label>干预类型 <input id="int-type" class="input" style="width:100%;margin-top:4px;" value="小组基础巩固与面批" required/></label>
            <div class="grid grid-2" style="gap:8px;">
              <label>干预日期 <input id="int-date" class="input" style="width:100%;margin-top:4px;" type="date" value="${new Date().toISOString().slice(0, 10)}"/></label>
              <label>涉及学科 <select id="int-sub" class="select" style="width:100%;margin-top:4px;"><option value="ALL">全科综合</option>${subs.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
            </div>
            <label>选择参与学生（按住 Ctrl 可多选）
              <select id="int-students" class="select" multiple size="5" style="width:100%;margin-top:4px;">
                ${students.map((s) => `<option value="${esc(s.student_uid)}">${esc(s.real_name)} (${esc(s.class_name)} · ${s.compositeRate ?? '—'}%)</option>`).join('')}
              </select>
            </label>
            <label>采取的具体措施 <textarea id="int-measures" class="textarea" rows="3" placeholder="例如：每周二课后 15 分钟错题面批，并布置 2 道基础变式题" required></textarea></label>
            <label>预期目标 <input id="int-goal" class="input" style="width:100%;margin-top:4px;" placeholder="例如：下次月考数学跨过及格线"/></label>
            <label>教师备注 <input id="int-note" class="input" style="width:100%;margin-top:4px;" placeholder="可选备注"/></label>
            <button class="btn btn-primary" type="submit">保存干预记录</button>
          </form>
        </div>
      </div>
    </div>
  `;
}

async function submitIntervention() {
  const sel = document.getElementById('int-students');
  const studentUids = [...sel.selectedOptions].map((o) => o.value);
  try {
    await api('/api/interventions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: state.activeClass === 'ALL' ? (state.bootstrap.classes[0] || '') : state.activeClass,
        baseline_exam_id: state.activeExamId,
        intervention_date: document.getElementById('int-date').value,
        intervention_type: document.getElementById('int-type').value,
        subject: document.getElementById('int-sub').value,
        student_uids: studentUids,
        measures: document.getElementById('int-measures').value,
        expected_goal: document.getElementById('int-goal').value,
        teacher_note: document.getElementById('int-note').value
      })
    });
    await renderCurrentView();
    toast('已保存教学干预记录，后续考试导入后将自动评估效果');
  } catch (err) {
    toast(err.message);
  }
}

async function markInterventionStatus(id, status) {
  await api(`/api/interventions/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  await renderCurrentView();
  toast('干预状态已更新');
}

async function batchCommByGroup(groupId, groupName) {
  toast(`正在为「${groupName}」调用已配置模型生成家校沟通草稿…`);
  try {
    const res = await api('/api/comms/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        examId: state.activeExamId,
        className: state.activeClass,
        groupId,
        scenario: groupId === 'grp_progress' ? 'praise_progress' : 'post_exam',
        style: 'warm'
      })
    });
    toast(`已为「${groupName}」生成 ${res.count} 份沟通草稿，正在跳转审核`);
    await window.app.navigate('communications');
  } catch (err) {
    toast(err.message);
  }
}

/* ==================== 数据模板 ==================== */
export async function renderTemplatesView(root) {
  const { templates } = await api('/api/templates');
  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
          <div>
            <h2 class="section-title">成绩导入标准模板</h2>
            <p class="section-sub">支持横表多科与纵表单科两种结构，覆盖学号、姓名、班级、年级、科目、成绩、满分、参考状态与小题知识点字段</p>
          </div>
          <a class="btn btn-primary btn-sm" href="/api/import/template">下载标准 Excel 模板 (.xlsx)</a>
        </div>
        <div class="grid grid-3" style="gap:10px;">
          <div class="inset"><strong>横表多科格式</strong><div style="font-size:12px;color:var(--ink-3);margin-top:4px;">一行一名学生，学科列可写「数学(120)」，小题列写「数学_第17题_二次函数(24)」。</div></div>
          <div class="inset"><strong>纵表单科格式</strong><div style="font-size:12px;color:var(--ink-3);margin-top:4px;">包含「科目」「成绩」「满分」「缺考状态」列，适合单科或多次合并表导入。</div></div>
          <div class="inset"><strong>安全校验机制</strong><div style="font-size:12px;color:var(--ink-3);margin-top:4px;">自动拦截含宏工作簿（.xlsm/.xlsb），并过滤单元格内的危险脚本或公式注入文本。</div></div>
        </div>
      </div>

      <div class="grid grid-main-split" style="align-items:start;">
        <div class="card">
          <h2 class="section-title" style="margin-bottom:12px;">自定义沟通与报告模板（${templates.length}）</h2>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${
              templates.length
                ? templates
                    .map(
                      (t) => `
                  <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
                    <div>
                      <strong style="font-size:13.5px;">${esc(t.name)}</strong>
                      <span class="pill ${t.kind === 'comm' ? 'pill-green' : 'pill-blue'}">${t.kind === 'comm' ? '沟通模板' : '报告模板'}</span>
                      <div style="font-size:11.5px;color:var(--ink-3);margin-top:3px;">${esc(t.config?.note || JSON.stringify(t.config))}</div>
                    </div>
                    <button class="btn btn-danger btn-sm" onclick="window.v2.deleteTemplate('${esc(t.template_id)}')">删除</button>
                  </div>
                `
                    )
                    .join('')
                : '<div class="inset" style="color:var(--ink-3);">尚未创建自定义模板，可在右侧新建。</div>'
            }
          </div>
        </div>

        <div class="card">
          <h2 class="section-title" style="margin-bottom:10px;">新建自定义模板</h2>
          <form style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;" onsubmit="event.preventDefault();window.v2.createTemplate();">
            <label>模板名称 <input id="tpl-name" class="input" style="width:100%;margin-top:4px;" placeholder="例如：月考温和沟通简版" required/></label>
            <label>模板类型 <select id="tpl-kind" class="select" style="width:100%;margin-top:4px;"><option value="comm">家校沟通模板</option><option value="report">分析报告模板</option></select></label>
            <label>参数说明 <input id="tpl-note" class="input" style="width:100%;margin-top:4px;" placeholder="例如：隐藏排名、含家庭轻行动、简洁口语"/></label>
            <button class="btn btn-green" type="submit">保存模板</button>
          </form>
        </div>
      </div>
    </div>
  `;
}

async function createTemplate() {
  await api('/api/templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: document.getElementById('tpl-name').value,
      kind: document.getElementById('tpl-kind').value,
      config: { note: document.getElementById('tpl-note').value }
    })
  });
  await renderCurrentView();
  toast('模板已保存');
}

async function deleteTemplate(id) {
  await api(`/api/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await renderCurrentView();
  toast('模板已删除');
}

/* ==================== 权限管理（正式账号创建、角色授权矩阵与安全审计日志） ==================== */
export async function renderRbacView(root) {
  const data = await api('/api/rbac/users');
  const isAdmin = data.currentUser.perms.canManageUsers;
  const roleEntries = Object.values(data.roles);

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
          <div>
            <h2 class="section-title">账号与角色权限管理</h2>
            <p class="section-sub">当前登录：<strong>${esc(data.currentUser.display_name)}</strong>（${esc(data.currentUser.username || '')}）· 授权班级：${esc(data.currentUser.allowed_classes.join('、'))} · 授权学科：${esc(data.currentUser.allowed_subjects.join('、'))}</p>
          </div>
          <span class="pill ${isAdmin ? 'pill-green' : 'pill-muted'}">${isAdmin ? '管理员模式：可新增与管理全校账号' : '个人权限只读视图'}</span>
        </div>

        <div class="grid grid-3" style="gap:10px;margin-bottom:14px;">
          ${roleEntries.map((r) => `<div class="inset"><strong style="color:var(--blue);font-size:13px;">${esc(r.name)}</strong><div style="font-size:12px;color:var(--ink-3);margin-top:3px;">${esc(r.desc)}</div></div>`).join('')}
        </div>

        ${
          isAdmin
            ? `
          <form class="inset" style="margin-bottom:14px;" onsubmit="event.preventDefault();window.v2.createUser();">
            <div style="font-weight:700;font-size:13px;margin-bottom:8px;">新增教师账号</div>
            <div class="grid grid-3" style="gap:8px;font-size:12px;">
              <label>登录账号 <input id="new-u-username" class="input" style="width:100%;margin-top:3px;" placeholder="例如：zhang_laoshi" required/></label>
              <label>教师姓名 <input id="new-u-display" class="input" style="width:100%;margin-top:3px;" placeholder="例如：张老师" required/></label>
              <label>初始密码（≥6位） <input id="new-u-pwd" class="input" type="password" style="width:100%;margin-top:3px;" placeholder="请设置初始密码" minlength="6" required/></label>
              <label>角色
                <select id="new-u-role" class="select" style="width:100%;margin-top:3px;">
                  ${roleEntries.map((r) => `<option value="${esc(r.code)}" ${r.code === 'homeroom_teacher' ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
                </select>
              </label>
              <label>授权班级（逗号分隔，* 表示全部） <input id="new-u-classes" class="input" style="width:100%;margin-top:3px;" value="${esc((state.bootstrap.classes || [])[0] || '*')}"/></label>
              <label>授权学科（逗号分隔，* 表示全部） <input id="new-u-subjects" class="input" style="width:100%;margin-top:3px;" value="*"/></label>
            </div>
            <div style="margin-top:10px;display:flex;justify-content:flex-end;">
              <button class="btn btn-primary btn-sm" type="submit">+ 创建教师账号</button>
            </div>
          </form>
        `
            : ''
        }

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>账号 / 姓名</th><th>角色</th><th>授权班级（*为全部）</th><th>授权学科（*为全部）</th><th>状态</th>${isAdmin ? '<th>操作</th>' : ''}</tr>
            </thead>
            <tbody>
              ${data.users
                .map(
                  (u) => `
                <tr>
                  <td><strong>${esc(u.display_name)}</strong><div style="font-size:11px;color:var(--ink-3);">${esc(u.username || u.user_id)}</div></td>
                  <td>
                    <select id="ru-role-${esc(u.user_id)}" class="select" ${!isAdmin ? 'disabled' : ''}>
                      ${roleEntries.map((r) => `<option value="${esc(r.code)}" ${r.code === u.role_code ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}
                    </select>
                  </td>
                  <td><input id="ru-cls-${esc(u.user_id)}" class="input" style="width:165px;" ${!isAdmin ? 'disabled' : ''} value="${esc((u.allowed_classes || []).join(','))}"/></td>
                  <td><input id="ru-sub-${esc(u.user_id)}" class="input" style="width:145px;" ${!isAdmin ? 'disabled' : ''} value="${esc((u.allowed_subjects || []).join(','))}"/></td>
                  <td>
                    <select id="ru-active-${esc(u.user_id)}" class="select" style="width:82px;" ${!isAdmin ? 'disabled' : ''}>
                      <option value="1" ${u.is_active !== false ? 'selected' : ''}>启用</option>
                      <option value="0" ${u.is_active === false ? 'selected' : ''}>停用</option>
                    </select>
                  </td>
                  ${
                    isAdmin
                      ? `<td>
                          <div style="display:flex;gap:5px;flex-wrap:wrap;">
                            <button class="btn btn-primary btn-sm" onclick="window.v2.saveUserRbac('${esc(u.user_id)}')">保存</button>
                            <button class="btn btn-ghost btn-sm" onclick="window.v2.resetUserPwd('${esc(u.user_id)}','${esc(u.display_name)}')">重置密码</button>
                          </div>
                        </td>`
                      : ''
                  }
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h2 class="section-title" style="margin-bottom:10px;">安全与操作审计日志（最近 ${data.auditLogs.length} 条）</h2>
        <div class="table-wrap" style="max-height:360px;overflow-y:auto;">
          <table class="data-table">
            <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>资源</th><th>结果</th><th>详情</th></tr></thead>
            <tbody>
              ${
                data.auditLogs.length
                  ? data.auditLogs
                      .map(
                        (l) => `
                  <tr>
                    <td class="tabular" style="font-size:11.5px;color:var(--ink-3);white-space:nowrap;">${esc(String(l.created_at || '').replace('T', ' ').slice(0, 19))}</td>
                    <td>${esc(l.user_name || l.user_id)}</td>
                    <td style="font-family:monospace;font-size:12px;">${esc(l.action)}</td>
                    <td style="font-size:12px;">${esc(l.resource)}</td>
                    <td><span class="pill ${l.result === 'DENY' ? 'pill-danger' : 'pill-green'}">${esc(l.result)}</span></td>
                    <td style="font-size:12px;color:var(--ink-2);">${esc(l.detail)}</td>
                  </tr>
                `
                      )
                      .join('')
                  : '<tr><td colspan="6" style="text-align:center;color:var(--ink-3);">暂无审计记录</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

async function createUser() {
  try {
    const username = document.getElementById('new-u-username').value.trim();
    const display_name = document.getElementById('new-u-display').value.trim();
    const password = document.getElementById('new-u-pwd').value;
    const role_code = document.getElementById('new-u-role').value;
    const allowed_classes = document.getElementById('new-u-classes').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const allowed_subjects = document.getElementById('new-u-subjects').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    await api('/api/rbac/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, display_name, password, role_code, allowed_classes, allowed_subjects })
    });
    await refreshBootstrap();
    await renderCurrentView();
    toast(`已创建账号「${display_name}」`);
  } catch (err) {
    toast(err.message);
  }
}

async function saveUserRbac(userId) {
  try {
    const role_code = document.getElementById(`ru-role-${userId}`).value;
    const allowed_classes = document.getElementById(`ru-cls-${userId}`).value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const allowed_subjects = document.getElementById(`ru-sub-${userId}`).value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const is_active = document.getElementById(`ru-active-${userId}`).value === '1';
    await api(`/api/rbac/users/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role_code, allowed_classes, allowed_subjects, is_active })
    });
    await refreshBootstrap();
    await renderCurrentView();
    toast('角色与授权范围已保存');
  } catch (err) {
    toast(err.message);
  }
}

async function resetUserPwd(userId, displayName) {
  const res = await window.v4Form(`重置「${displayName}」登录密码`, [['pwd', '新密码（至少 6 位）', '', 'password']]);
  if (!res?.pwd) return;
  try {
    await api(`/api/rbac/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: res.pwd })
    });
    toast(`已重置「${displayName}」的登录密码`);
  } catch (err) {
    toast(err.message);
  }
}

window.v2 = {
  submitIntervention,
  markInterventionStatus,
  batchCommByGroup,
  createTemplate,
  deleteTemplate,
  createUser,
  saveUserRbac,
  resetUserPwd
};
