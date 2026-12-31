import { api, authHref, esc, refreshBootstrap, renderCurrentView, state, toast } from "./app.js";
import { renderHorizontalBars, renderTrendLine } from "./charts.js";
const ROLE_SUBTITLES = {
  school_admin: '学校管理员视角 · 统筹全校配置、权限矩阵、数据质量与系统审计',
  grade_lead: '年级组长视角 · 聚焦跨班学科对比、年级趋势与共性教学改进',
  homeroom_teacher: '班主任视角 · 统筹今日考勤班务、跨科全貌、学生跟进与家校协作',
  subject_teacher: '学科教师视角 · 聚焦今日授课、备课教案、学科趋势与分层辅导',
  teacher: '教师工作视角 · 统筹授课安排、待办任务与授权学科跟进'
};

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/* ==================== 1. 角色化总工作台 ==================== */
async function renderUnifiedDashboard(root) {
  const wb = await api(`/api/workbench/summary?className=${encodeURIComponent(state.activeClass)}&examId=${encodeURIComponent(state.activeExamId || '')}`);
  const hasExam = !!state.activeExamId;
  const [analysis, alertData, commData, intData] = hasExam
    ? await Promise.all([
        api(`/api/analysis/class?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`).catch(() => null),
        api(`/api/alerts?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`).catch(() => ({ alerts: [], summary: { active: 0 } })),
        api(`/api/comms?examId=${encodeURIComponent(state.activeExamId)}`).catch(() => ({ communications: [] })),
        api(`/api/interventions?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`).catch(() => ({ interventions: [] }))
      ])
    : [null, { alerts: [], summary: { active: 0 } }, { communications: [] }, { interventions: [] }];

  const user = state.bootstrap.currentUser;
  const ov = analysis && !analysis.empty ? analysis.overview : null;
  const activeAlerts = (alertData?.alerts || []).filter((a) => a.actionStatus === 'ACTIVE');
  const reviewedComms=(commData?.communications||[]).filter(c=>(state.activeClass==='ALL'||c.class_name===state.activeClass)&&['已审核','已复制','已手动发送','已跟进'].includes(c.workflow_status)).length;
  const isHomeroom = ['homeroom_teacher', 'school_admin', 'grade_lead'].includes(user.role_code);
  const scopeLabel = wb.scopeClass === 'ALL' ? '授权班级汇总' : wb.scopeClass;

  root.innerHTML = `
    <div class="view-enter" style="display:flex;flex-direction:column;gap:16px;">
      <!-- 顶部液态玻璃角色概览横幅 -->
      <div class="card card-hero" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
        <div style="min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:7px;">
            <span class="pill pill-blue">${esc(state.bootstrap.organization?.name || '本校')} · ${esc(state.bootstrap.organization?.semester || '当前学期')}</span>
            <span class="pill pill-green">${esc(wb.activeRoleLabel)}</span>
            <span class="pill pill-muted">${esc(scopeLabel)} · ${esc(wb.today)} ${esc(wb.weekday)}</span>
          </div>
          <h1 style="font-size:19px;margin:0;line-height:1.4;letter-spacing:-0.015em;color:var(--ink-1);">
            ${esc(user.display_name.split('（')[0])}，今天有 <span class="tabular" style="color:var(--blue);">${wb.todaySchedules.length} 节课</span> 与 <span class="tabular" style="color:var(--green);">${wb.todos.pending} 项待办</span>${ov ? ` · 最近考试得分率 <span class="tabular" style="color:var(--blue);">${ov.avgRate}%</span>` : ' · 暂无考试数据（课表与班务可直接使用）'}
          </h1>
          <div style="font-size:12.5px;color:var(--ink-3);margin-top:4px;">${esc(ROLE_SUBTITLES[user.role_code] || ROLE_SUBTITLES.teacher)}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="window.app.navigate('schedule')">+ 新建待办/课表</button>
          <button class="btn btn-green btn-sm" onclick="window.app.navigate('teaching',{subTab:'prep'})">智能备课</button>
          ${isHomeroom ? `<button class="btn btn-ghost btn-sm" onclick="window.app.navigate('class-affairs',{subTab:'attendance'})">今日点名</button>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('ai-chat')">问 AI 助手</button>
        </div>
      </div>

      <!-- 4 项角色自适应 KPI 瓷砖（支持数字平滑滚动） -->
      <div class="grid grid-4">
        <div class="kpi-card" style="cursor:pointer;" onclick="window.app.navigate('schedule')">
          <div class="kpi-label"><span>今日课程 / 待办</span><span class="pill pill-blue">今天</span></div>
          <div class="kpi-val tabular"><span data-count-to="${wb.todaySchedules.length}" data-count-decimals="0">0</span> 节 <span style="font-size:15px;color:var(--ink-3);">/ <span data-count-to="${wb.todos.pending}" data-count-decimals="0">0</span> 项</span></div>
          <div class="kpi-sub">待补办 ${wb.todos.overdue} 项 · 待准备教案 ${wb.teaching.pendingPrepCount} 份</div>
        </div>

        ${isHomeroom && wb.attendanceToday ? `
          <div class="kpi-card" style="cursor:pointer;" onclick="window.app.navigate('class-affairs',{subTab:'attendance'})">
            <div class="kpi-label"><span>今日考勤（${esc(wb.attendanceToday.className)}）</span><span class="pill ${wb.attendanceToday.summary.unrecorded === wb.attendanceToday.summary.total ? 'pill-warn' : 'pill-green'}">${wb.attendanceToday.summary.unrecorded === wb.attendanceToday.summary.total ? '未点名' : '已点名'}</span></div>
            <div class="kpi-val tabular"><span data-count-to="${wb.attendanceToday.summary.present}" data-count-decimals="0">0</span> <span style="font-size:14px;color:var(--ink-3);">/ ${wb.attendanceToday.summary.total} 出勤</span></div>
            <div class="kpi-sub">未记录 ${wb.attendanceToday.summary.unrecorded} · 请假 ${wb.attendanceToday.summary.leave}（未点名不算出勤）</div>
          </div>
        ` : `
          <div class="kpi-card" style="cursor:pointer;" onclick="window.app.navigate('teaching')">
            <div class="kpi-label"><span>教学计划与教案</span><span class="pill pill-green">教学</span></div>
            <div class="kpi-val tabular"><span data-count-to="${wb.teaching.planCount}" data-count-decimals="0">0</span> 份 <span style="font-size:14px;color:var(--ink-3);">/ ${wb.teaching.prepCount} 教案</span></div>
            <div class="kpi-sub">协作事项 ${wb.collabs.openCount} 项进行中</div>
          </div>
        `}

        <div class="kpi-card" style="cursor:pointer;" onclick="window.app.navigate('${ov ? 'class-analysis' : 'scores'}')">
          <div class="kpi-label"><span>最近考试综合得分率</span><span class="pill pill-blue">${ov ? esc(analysis.exam.exam_type || '考试') : '待导入'}</span></div>
          <div class="kpi-val tabular" style="color:var(--blue);">${ov ? `<span data-count-to="${ov.avgRate}" data-count-decimals="1" data-count-suffix="%">0%</span>` : '—'}</div>
          <div class="kpi-sub">${ov ? `及格率 ${ov.passRate}% · 有效参考 ${ov.presentCount} 人` : '导入 Excel/CSV 后自动核算'}</div>
        </div>

        <div class="kpi-card" style="cursor:pointer;" onclick="window.app.navigate('alerts')">
          <div class="kpi-label"><span>活跃学情提醒 / 待审沟通</span><span class="pill ${activeAlerts.length ? 'pill-warn' : 'pill-green'}">${activeAlerts.length ? '需关注' : '平稳'}</span></div>
          <div class="kpi-val tabular" style="color:${activeAlerts.length ? 'var(--warn)' : 'var(--green)'};"><span data-count-to="${activeAlerts.length}" data-count-decimals="0">0</span> 条 <span style="font-size:14px;color:var(--ink-3);">/ ${reviewedComms}/${commData.communications.length} 沟通</span></div>
          <div class="kpi-sub">每条带规则与有效期 · 绝不自动发消息</div>
        </div>
      </div>

      <!-- 今日课程 + 优先下一步行动 -->
      <div class="grid grid-main-split">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
            <div>
              <h2 class="section-title">今日课程与授课准备（${esc(wb.today)} ${esc(wb.weekday)}）</h2>
              <p class="section-sub">点击备课按钮直达教案，或一键切换备课就绪状态</p>
            </div>
            <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('schedule')">全部课表 →</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${wb.todaySchedules.length ? wb.todaySchedules.map((s) => `
              <div class="inset" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span class="pill pill-blue tabular">${esc(s.time_slot)}</span>
                    <strong>${esc(s.topic)}</strong>
                    <span class="pill ${s.prep_status === 'READY' ? 'pill-green' : 'pill-warn'}">${s.prep_status === 'READY' ? '已备课' : '待准备'}</span>
                  </div>
                  <div style="font-size:12px;color:var(--ink-3);margin-top:3px;">${esc(s.class_name)} · ${esc(s.subject)}${s.feedback ? ` · 备注：${esc(s.feedback)}` : ''}</div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button class="btn btn-ghost btn-sm" onclick="window.wb.toggleSchedulePrep('${esc(s.schedule_id)}','${s.prep_status === 'READY' ? 'PENDING' : 'READY'}')">${s.prep_status === 'READY' ? '标待准备' : '标已备课'}</button>
                  <button class="btn btn-primary btn-sm" onclick="window.app.navigate('teaching',{subTab:'prep'})">备课</button>
                </div>
              </div>
            `).join('') : '<div class="inset" style="color:var(--ink-3);text-align:center;padding:22px;">今天暂未排课，可在「课表与待办」中录入本周课表。</div>'}
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div>
              <h2 class="section-title">建议优先处理的下一步行动</h2>
              <p class="section-sub">全部基于按已有任务的紧急程度列出</p>
            </div>
            <span class="pill pill-green">${wb.nextActions.length} 项</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${wb.nextActions.length ? wb.nextActions.map((act) => `
              <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:10px;border-left:3.5px solid ${act.priority === 'HIGH' ? 'var(--danger)' : act.priority === 'MEDIUM' ? 'var(--warn)' : 'var(--blue)'};">
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:700;font-size:13px;color:var(--ink-1);">${esc(act.title)}</div>
                  <div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">依据：${esc(act.reason)}</div>
                </div>
                <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('${esc(act.view)}',${JSON.stringify({ subTab: act.subTab || null, studentUid: act.studentUid || null }).replace(/"/g, "'")})">${esc(act.actionLabel)}</button>
              </div>
            `).join('') : '<div class="inset" style="color:var(--ink-3);text-align:center;padding:22px;">当前所有今日事项均已处理完毕。</div>'}
          </div>
        </div>
      </div>

      <!-- 今日待办 + 学情趋势或空状态导入引导 -->
      <div class="grid grid-main-split">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div>
              <h2 class="section-title">待办与跟进清单（未完成 ${wb.todos.pending}）</h2>
              <p class="section-sub">勾选完成即时持久化，刷新与重启后仍保留</p>
            </div>
            <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('schedule',{subTab:'todos'})">管理全部 →</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:7px;">
            ${wb.todos.topPending.length ? wb.todos.topPending.map((t) => `
              <div class="inset" style="display:flex;align-items:center;gap:10px;">
                <button class="todo-check ${t.status === 'DONE' ? 'done' : ''}" onclick="window.wb.toggleTodo('${esc(t.todo_id)}','${t.status === 'DONE' ? 'TODO' : 'DONE'}')" aria-label="完成待办">${t.status === 'DONE' ? '✓' : ''}</button>
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:650;font-size:13px;">${esc(t.title)}</div>
                  <div style="font-size:11.5px;color:var(--ink-3);">${esc(t.category)} · ${esc(t.class_name)} · 截止 ${esc(t.due_date)} · ${esc(t.priority_reason)}</div>
                </div>
                <span class="pill ${t.due_date < wb.today ? 'v49-status-due' : t.priority === 'HIGH' ? 'pill-warn' : 'pill-muted'}">${t.due_date < wb.today ? '待补办' : t.status === 'IN_PROGRESS' ? '进行中' : '待处理'}</span>
                <button class="btn btn-ghost btn-sm" onclick="window.wb.deferTodo('${esc(t.todo_id)}','${esc(t.due_date)}')">选择延期日期</button>
              </div>
            `).join('') : '<div class="inset" style="color:var(--ink-3);text-align:center;padding:20px;">暂无待办事项，点击右上角「+ 新建待办」开始规划。</div>'}
          </div>
        </div>

        ${ov ? `
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <div>
                <h2 class="section-title">最近考试趋势（全科综合得分率）</h2>
                <p class="section-sub">仅纳入已勾选「参与趋势分析」的可比考试</p>
              </div>
              <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('class-analysis')">下钻详情 →</button>
            </div>
            <div id="dash-trend-chart"></div>
          </div>
        ` : `
          <div class="card" style="display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:28px;">
            <h2 class="section-title" style="margin-bottom:6px;">尚未导入考试成绩</h2>
            <p class="section-sub" style="max-width:360px;margin-bottom:14px;">无成绩数据时课表、待办、备课与班级事务仍可正常使用；导入成绩表后将自动生成学情看板与提醒。</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
              <button class="btn btn-primary btn-sm" onclick="window.app.navigate('scores')">去上传成绩表</button>
              <button class="btn btn-green btn-sm" onclick="window.app.promptCreateClass()">+ 新建班级</button>
              <a class="btn btn-ghost btn-sm" href="${authHref('/api/import/template')}">下载模板 (.xlsx)</a>
            </div>
          </div>
        `}
      </div>

      ${ov ? `
        <div class="grid grid-main-split">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <div><h2 class="section-title">授权学科表现对比</h2><p class="section-sub">不同满分统一折算得分率(%)</p></div>
              <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('interventions')">7 类临时分组 →</button>
            </div>
            <div id="dash-subject-bars"></div>
          </div>
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <div><h2 class="section-title">活跃学情提醒与跨角色协作</h2><p class="section-sub">活跃提醒 ${activeAlerts.length} 条 · 教师协作 ${wb.collabs.openCount} 项</p></div>
              <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('alerts')">进入中心 →</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${activeAlerts.slice(0, 3).map((a) => `
                <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <div style="min-width:0;">
                    <div style="font-size:13px;font-weight:700;">${esc(a.real_name)} <span class="pill ${a.severity === 'high' ? 'pill-danger' : a.severity === 'positive' ? 'pill-green' : 'pill-warn'}">${esc(a.typeLabel)}</span></div>
                    <div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">${esc(a.evidence)}</div>
                  </div>
                  ${a.student_uid ? `<button class="btn btn-ghost btn-sm" onclick="window.app.navigate('students',{studentUid:'${esc(a.student_uid)}'})">档案</button>` : ''}
                </div>
              `).join('')}
              ${wb.collabs.recent.slice(0, 1).map((c) => `
                <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:8px;border-left:3px solid var(--green);">
                  <div style="min-width:0;">
                    <div style="font-size:12.5px;font-weight:700;">[协作] ${esc(c.title)}</div>
                    <div style="font-size:11.5px;color:var(--ink-3);">${esc(c.from_name)} → ${esc(c.to_name)}</div>
                  </div>
                  <button class="btn btn-ghost btn-sm" onclick="window.app.navigate('class-affairs',{subTab:'collab'})">查看</button>
                </div>
              `).join('')}
              ${!activeAlerts.length && !wb.collabs.recent.length ? '<div class="inset" style="color:var(--ink-3);">暂无待处理学情提醒或协作项。</div>' : ''}
            </div>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  if (ov) {
    renderTrendLine(document.getElementById('dash-trend-chart'), analysis.examTrends, { labelKey: 'title', valueKey: 'avgRate', unit: '%', color: 'var(--blue)' });
    renderHorizontalBars(
      document.getElementById('dash-subject-bars'),
      analysis.subjectStats.map((s) => ({ label: s.subject, sub: `均分 ${s.avg}/${s.rule.fullScore} · 及格 ${s.passRate}%`, value: s.avgRate, max: 100, display: `${s.avgRate}%` })),
      { colorFn: (it) => (it.value >= 80 ? 'var(--green)' : it.value >= 72 ? 'var(--blue)' : 'var(--warn)') }
    );
  }
}

/* ==================== 2. 课表、待办与通知中心 ==================== */
async function renderScheduleView(root) {
  const tab = state.subTab || 'todos';
  const todoScope = state.todoScope || 'all';
  const [schRes, todoRes, notifRes] = await Promise.all([
    api(`/api/schedules?className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/todos?className=${encodeURIComponent(state.activeClass)}&scope=${encodeURIComponent(todoScope)}`),
    api('/api/notifications')
  ]);
  const classes = state.bootstrap.classes.length ? state.bootstrap.classes : ['初二(3)班'];
  const allowedSubs = state.bootstrap.currentUser.allowed_subjects;
  const subOpts = allowedSubs.includes('*') ? [...new Set([...Object.keys(state.bootstrap.settings.subjectRules||{}),'班务'])] : [...allowedSubs,'班务'];

  root.innerHTML = `
    <div class="view-enter" style="display:flex;flex-direction:column;gap:16px;">
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <h2 class="section-title">课表与待办</h2>
          <p class="section-sub">查看任教班级的课程、待办和通知。</p>
        </div>
        <div class="seg-tabs">
          <button class="seg-tab ${tab === 'todos' ? 'active' : ''}" onclick="window.wb.setSubTab('todos')">日程与待办 (${todoRes.todos.length})</button>
          <button class="seg-tab ${tab === 'timetable' ? 'active' : ''}" onclick="window.wb.setSubTab('timetable')">我的课表 (${schRes.schedules.length})</button>
          <button class="seg-tab ${tab === 'notifs' ? 'active' : ''}" onclick="window.wb.setSubTab('notifs')">通知中心 (${notifRes.notifications.filter((n) => !n.read).length} 未读)</button>
        </div>
      </div>

      ${tab === 'todos' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;">
              <h3 class="section-title">待办事项清单</h3>
              <div class="seg-tabs">
                ${[['today', '今天'], ['week', '本周'], ['all', '全部'], ['done', '已完成']].map(([k, l]) => `<button class="seg-tab ${todoScope === k ? 'active' : ''}" onclick="window.wb.setTodoScope('${k}')">${l}</button>`).join('')}
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${todoRes.todos.length ? todoRes.todos.map((t) => `
                <div class="inset" style="display:flex;align-items:center;gap:10px;${t.status === 'DONE' ? 'opacity:0.62;' : ''}">
                  <button class="todo-check ${t.status === 'DONE' ? 'done' : ''}" onclick="window.wb.toggleTodo('${esc(t.todo_id)}','${t.status === 'DONE' ? 'TODO' : 'DONE'}')">${t.status === 'DONE' ? '✓' : ''}</button>
                  <div style="flex:1;min-width:0;">
                    <div style="font-weight:700;font-size:13.5px;${t.status === 'DONE' ? 'text-decoration:line-through;' : ''}">${esc(t.title)}</div>
                    <div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">${esc(t.category)} · ${esc(t.class_name)} · ${esc(t.subject)} · 截止 ${esc(t.due_date)} · 依据：${esc(t.priority_reason)}</div>
                  </div>
                  <span class="pill ${t.status === 'DONE' ? 'pill-green' : t.due_date < todayIso() ? 'v49-status-due' : 'pill-blue'}">${t.status === 'DONE' ? '已完成' : t.due_date < todayIso() ? '待补办' : t.status === 'DEFERRED' ? '已延后' : '待处理'}</span>
                  <button class="btn btn-ghost btn-sm" onclick="window.wb.deferTodo('${esc(t.todo_id)}','${esc(t.due_date)}')">延期</button>
                  <button class="btn btn-danger btn-sm" onclick="window.wb.deleteTodo('${esc(t.todo_id)}')">删</button>
                </div>
              `).join('') : '<div class="inset" style="color:var(--ink-3);text-align:center;padding:24px;">该筛选下暂无待办事项。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">新建待办 / 复查日程</h3>
            <form style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitTodo();">
              <label>事项标题 <input id="td-title" class="input" style="width:100%;margin-top:4px;" placeholder="例如：核对数学错题本 / 联系家长回访" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>分类 <select id="td-cat" class="select" style="width:100%;margin-top:4px;"><option>教学任务</option><option>班级事务</option><option>家校沟通</option><option>学生复查</option><option>个人日程</option></select></label>
                <label>截止日期 <input id="td-due" class="input" style="width:100%;margin-top:4px;" type="date" value="${todayIso()}"/></label>
              </div>
              <div class="grid grid-2" style="gap:8px;">
                <label>所属班级 <select id="td-cls" class="select" style="width:100%;margin-top:4px;">${classes.map((c) => `<option value="${esc(c)}" ${state.activeClass===c?"selected":""}>${esc(c)}</option>`).join('')}</select></label>
                <label>学科/范围 <select id="td-sub" class="select" style="width:100%;margin-top:4px;">${subOpts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
              </div>
              <div class="grid grid-2" style="gap:8px;">
                <label>优先级 <select id="td-pri" class="select" style="width:100%;margin-top:4px;"><option value="HIGH">高</option><option value="MEDIUM" selected>中</option><option value="LOW">低</option></select></label>
                <label>优先级依据 <input id="td-reason" class="input" style="width:100%;margin-top:4px;" value="教师日常安排"/></label>
              </div>
              <button class="btn btn-primary" type="submit">保存待办到工作台</button>
            </form>
          </div>
        </div>
      ` : tab === 'timetable' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">授权课表与课堂反馈</h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${schRes.schedules.length ? schRes.schedules.map((s) => `
                <div class="inset" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
                  <div style="flex:1;min-width:0;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="pill pill-blue tabular">${esc(s.date)} ${esc(s.weekday)} ${esc(s.time_slot)}</span>
                      <strong>${esc(s.topic)}</strong>
                      <span class="pill ${s.prep_status === 'READY' ? 'pill-green' : 'pill-warn'}">${s.prep_status === 'READY' ? '已备课' : '待准备'}</span>
                    </div>
                    <div style="font-size:12px;color:var(--ink-3);margin-top:3px;">${esc(s.class_name)} · ${esc(s.subject)}${s.feedback ? ` · 课堂反馈：${esc(s.feedback)}` : ''}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button class="btn btn-ghost btn-sm" onclick="window.wb.recordLessonFeedback('${esc(s.schedule_id)}','${esc(s.feedback || '')}')">记反馈</button>
                    <button class="btn btn-ghost btn-sm" onclick="window.wb.toggleSchedulePrep('${esc(s.schedule_id)}','${s.prep_status === 'READY' ? 'PENDING' : 'READY'}')">${s.prep_status === 'READY' ? '改待准备' : '标已备课'}</button>
                    <button class="btn btn-danger btn-sm" onclick="window.wb.deleteSchedule('${esc(s.schedule_id)}')">删</button>
                  </div>
                </div>
              `).join('') : '<div class="inset" style="color:var(--ink-3);text-align:center;padding:24px;">暂未录入课程，请在右侧添加您的真实课表。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">新增课程安排</h3>
            <form style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitSchedule();">
              <label>课题名称 <input id="sch-topic" class="input" style="width:100%;margin-top:4px;" placeholder="例如：全等三角形判定复习" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>班级 <select id="sch-cls" class="select" style="width:100%;margin-top:4px;">${classes.map((c) => `<option value="${esc(c)}" ${state.activeClass===c?"selected":""}>${esc(c)}</option>`).join('')}</select></label>
                <label>学科 <select id="sch-sub" class="select" style="width:100%;margin-top:4px;">${subOpts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
              </div>
              <div class="grid grid-2" style="gap:8px;">
                <label>上课日期 <input id="sch-date" class="input" style="width:100%;margin-top:4px;" type="date" value="${todayIso()}"/></label>
                <label>节次时间 <input id="sch-slot" class="input" style="width:100%;margin-top:4px;" value="09:05-09:50"/></label>
              </div>
              <button class="btn btn-primary" type="submit">保存课程</button>
            </form>
          </div>
        </div>
      ` : `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h3 class="section-title">应用内通知中心（无外部短信/微信推送）</h3>
            <button class="btn btn-ghost btn-sm" onclick="window.wb.markNotifRead('ALL')">全部标为已读</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${notifRes.notifications.map((n) => `
              <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:10px;${n.read ? 'opacity:0.65;' : 'border-left:3.5px solid var(--blue);'}">
                <div>
                  <div style="font-weight:700;font-size:13px;">${esc(n.title)} ${!n.read ? '<span class="pill pill-blue">未读</span>' : ''}</div>
                  <div style="font-size:12px;color:var(--ink-3);margin-top:2px;">${esc(n.detail)}</div>
                </div>
                <div style="display:flex;gap:6px;">
                  ${!n.read ? `<button class="btn btn-ghost btn-sm" onclick="window.wb.markNotifRead('${esc(n.notif_id)}')">已读</button>` : ''}
                  ${n.view ? `<button class="btn btn-primary btn-sm" onclick="window.wb.markNotifRead('${esc(n.notif_id)}');window.app.navigate('${esc(n.view)}')">进入</button>` : ''}
                </div>
              </div>
            `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无通知。</div>'}
          </div>
        </div>
      `}
    </div>
  `;
}

/* ==================== 3. 教学中心（计划 / 智能备课 / 分层作业 / 出题审卷 / 教师知识库） ==================== */
async function renderTeachingView(root) {
  const tab = state.subTab || 'plans';
  const classes = state.bootstrap.classes.length ? state.bootstrap.classes : ['初二(3)班'];
  const allowedSubs = state.bootstrap.currentUser.allowed_subjects;
  const subOpts = allowedSubs.includes('*') ? Object.keys(state.bootstrap.settings.subjectRules||{}) : allowedSubs;

  const [plansRes, prepsRes, asgRes, asmRes, resRes] = await Promise.all([
    api(`/api/teaching/plans?className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/teaching/preps?className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/teaching/assignments?className=${encodeURIComponent(state.activeClass)}`),
    api(`/api/teaching/assessments?className=${encodeURIComponent(state.activeClass)}`),
    api('/api/resources')
  ]);

  root.innerHTML = `
    <div class="view-enter" style="display:flex;flex-direction:column;gap:16px;">
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <h2 class="section-title">教学中心</h2>
          <p class="section-sub">管理教学计划、备课、作业、试卷与教研资料。</p>
        </div>
        <div class="seg-tabs">
          <button class="seg-tab ${tab === 'plans' ? 'active' : ''}" onclick="window.wb.setSubTab('plans')">教学计划 (${plansRes.plans.length})</button>
          <button class="seg-tab ${tab === 'prep' ? 'active' : ''}" onclick="window.wb.setSubTab('prep')">智能备课 (${prepsRes.preps.length})</button>
          <button class="seg-tab ${tab === 'assignments' ? 'active' : ''}" onclick="window.wb.setSubTab('assignments')">分层作业 (${asgRes.assignments.length})</button>
          <button class="seg-tab ${tab === 'assessments' ? 'active' : ''}" onclick="window.wb.setSubTab('assessments')">出题与试卷审核 (${asmRes.assessments.length})</button>
          <button class="seg-tab ${tab === 'resources' ? 'active' : ''}" onclick="window.wb.setSubTab('resources')">教师知识库 (${resRes.resources.length})</button>
        </div>
      </div>

      ${tab === 'plans' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">授权班级教学计划与课时进度</h3>
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${plansRes.plans.map((p) => {
                const pct = Math.min(100, Math.round((p.completed_hours / Math.max(1, p.planned_hours)) * 100));
                return `
                  <div class="inset">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                      <div><strong>${esc(p.unit_title)}</strong> <span class="pill pill-blue">${esc(p.class_name)} · ${esc(p.subject)}</span></div>
                      <span class="pill pill-green tabular">已完成 ${p.completed_hours} / ${p.planned_hours} 课时 (${pct}%)</span>
                    </div>
                    <div style="height:7px;border-radius:999px;background:rgba(22,56,98,0.08);margin:8px 0;overflow:hidden;"><div class="v47-meter-fill" style="height:100%;width:${pct}%;background:linear-gradient(90deg,var(--blue-2),var(--green-2));border-radius:999px;"></div></div>
                    <div style="font-size:12px;color:var(--ink-2);"><strong>教材：</strong>${esc(p.textbook_version)} ｜ <strong>目标：</strong>${esc(p.objectives)}</div>
                    <div style="font-size:12px;color:var(--ink-3);margin-top:3px;"><strong>重难点：</strong>${esc(p.key_points)} ｜ <strong>反思：</strong>${esc(p.reflection || '待填写')}</div>
                    <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
                      <button class="btn btn-primary btn-sm" ${p.completed_hours>=p.planned_hours?'disabled':''} onclick="window.wb.stepPlanHour('${esc(p.plan_id)}',${p.completed_hours + 1})">${p.completed_hours>=p.planned_hours?'已完成全部课时':'完成 +1 课时'}</button>
                      <button class="btn btn-ghost btn-sm" onclick="window.wb.extendPlanHour('${esc(p.plan_id)}',${p.planned_hours + 1})">顺延 +1 课时</button>
                      <button class="btn btn-ghost btn-sm" onclick="window.wb.editPlanReflection('${esc(p.plan_id)}')">${p.reflection?'修改教学反思':'写教学反思'}</button><button class="btn btn-ghost btn-sm" onclick="window.wb.v4EditPlan('${esc(p.plan_id)}')">修改计划</button><button class="btn btn-danger btn-sm" onclick="window.wb.v4DeletePlan('${esc(p.plan_id)}')">删除计划</button>
                    </div>
                  </div>
                `;
              }).join('') || '<div class="inset" style="color:var(--ink-3);">暂无教学计划。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">新建单元教学计划</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitPlan();">
              <div class="grid grid-2" style="gap:8px;">
                <label>班级 <select id="pln-cls" class="select" style="width:100%;margin-top:4px;">${classes.map((c) => `<option value="${esc(c)}" ${state.activeClass===c?"selected":""}>${esc(c)}</option>`).join('')}</select></label>
                <label>学科 <select id="pln-sub" class="select" style="width:100%;margin-top:4px;">${subOpts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
              </div>
              <label>单元与课题 <input id="pln-unit" class="input" style="width:100%;margin-top:4px;" placeholder="例如：期末专题复习 · 几何证明" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>教材版本 <input id="pln-book" class="input" style="width:100%;margin-top:4px;" value="人教版八年级上册"/></label>
                <label>预计课时 <input id="pln-hrs" class="input tabular" style="width:100%;margin-top:4px;" type="number" min="1" value="3"/></label>
              </div>
              <label>教学目标 <textarea id="pln-obj" class="textarea" rows="2" placeholder="列出可观察的学习目标"></textarea></label>
              <label>重点与难点 <input id="pln-kp" class="input" style="width:100%;margin-top:4px;" placeholder="重点与难点"/></label>
              <button class="btn btn-primary" type="submit">保存教学计划</button>
            </form>
          </div>
        </div>
      ` : tab === 'prep' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">备课教案草稿（${prepsRes.preps.length} 份）</h3>
            <div style="display:flex;flex-direction:column;gap:12px;">
              ${prepsRes.preps.map((p) => `
                <div class="inset" style="border-left:4px solid ${p.status === 'READY' ? 'var(--green)' : 'var(--blue)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                    <div><strong>《${esc(p.topic)}》</strong> <span class="pill pill-blue">${esc(p.class_name)} · ${esc(p.subject)} · ${p.duration_min}分钟</span></div>
                    <div style="display:flex;gap:6px;align-items:center;">
                      <span class="pill ${p.status === 'READY' ? 'pill-green' : 'pill-warn'}">${p.status === 'READY' ? '教师已确认就绪' : '待核查草稿'}</span>
                      <button class="btn btn-green btn-sm" onclick="window.wb.approvePrep('${esc(p.prep_id)}')">${p.status === 'READY' ? '已就绪 ✓' : '核查并标为就绪'}</button>
                    </div>
                  </div>
                  <div style="font-size:11.5px;color:var(--ink-3);margin-bottom:8px;"><strong>依据与来源：</strong>${esc(p.source_basis)} ｜ ${esc(p.llm_notice)}</div>
                  <div class="grid grid-2" style="gap:8px;font-size:12.5px;">
                    ${Object.entries({objectives:'教学目标',key_difficulties:'重点与难点',warmup:'导入',activities:'课堂活动',board_design:'板书设计',questions:'课堂提问',in_class_practice:'随堂练习',layered_homework:'分层作业',reflection_template:'教学反思',followup_plan:'后续跟进'}).map(([k,label],i)=>`<div class="inset"><strong>${i+1}. ${label}</strong><div style="white-space:pre-wrap;margin-top:4px;color:var(--ink-2);">${esc(p.sections[k]||'待教师填写')}</div></div>`).join('')}
                  </div><button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="window.wb.v4EditPrep('${esc(p.prep_id)}')">修改备课/备案内容</button>
                </div>
              `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无教案，请在右侧一键结合班级学情生成备课草稿。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">AI 辅助智能备课（结合真实学情）</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.generatePrep();">
              <div class="grid grid-2" style="gap:8px;">
                <label>任教班级 <select id="prp-cls" class="select" style="width:100%;margin-top:4px;">${classes.map((c) => `<option value="${esc(c)}" ${state.activeClass===c?"selected":""}>${esc(c)}</option>`).join('')}</select></label>
                <label>学科 <select id="prp-sub" class="select" style="width:100%;margin-top:4px;">${subOpts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
              </div>
              <label>本节课题/章节 <input id="prp-topic" class="input" style="width:100%;margin-top:4px;" placeholder="例如：全等三角形辅助线构造复习" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>教材版本 <input id="prp-book" class="input" style="width:100%;margin-top:4px;" value="人教版八年级上册"/></label>
                <label>课时(分钟) <input id="prp-min" class="input tabular" style="width:100%;margin-top:4px;" type="number" value="45"/></label>
              </div>
              <label>教师已有资料/补充要求<textarea id="prp-mat" class="textarea" rows="3" placeholder="可粘贴您自己的教学要点或例题，系统将注明来源且不编造课标页码"></textarea></label>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button class="btn btn-primary" type="submit" onclick="window.__prepUseLlm=true">AI 生成教案草稿</button>
      <button class="btn btn-ghost" type="submit" onclick="window.__prepUseLlm=false">新建空白教案框架</button>
    </div>
            </form>
          </div>
        </div>
      ` : tab === 'assignments' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">分层作业管理</h3>
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${asgRes.assignments.map((a) => `
                <div class="inset">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                    <strong>${esc(a.title)}</strong>
                    <div style="display:flex;gap:6px;"><span class="pill pill-blue">${esc(a.class_name)} · ${esc(a.subject)}</span><span class="pill pill-green">${esc(a.tier_type)} · 约 ${a.estimated_minutes} 分钟</span></div>
                  </div>
                  <div style="font-size:12px;color:var(--ink-2);margin-top:6px;"><strong>目标：</strong>${esc(a.learning_goal)}</div>
                  <div style="white-space:pre-wrap;font-size:12.5px;background:#fff;padding:10px;border-radius:10px;border:1px solid var(--border);margin:6px 0;">${esc(a.tasks_text)}</div>
                  <div style="font-size:11.5px;color:var(--ink-3);"><strong>检查重点：</strong>${esc(a.check_focus)} ｜ <strong>实际完成记录：</strong>${esc(a.completion_note)}</div>
                </div>
              `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无分层作业。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">新建分层作业</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitAssignment();">
              <div class="grid grid-2" style="gap:8px;">
                <label>班级 <select id="asg-cls" class="select" style="width:100%;margin-top:4px;">${classes.map((c) => `<option value="${esc(c)}" ${state.activeClass===c?"selected":""}>${esc(c)}</option>`).join('')}</select></label>
                <label>学科 <select id="asg-sub" class="select" style="width:100%;margin-top:4px;">${subOpts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
              </div>
              <label>作业标题 <input id="asg-title" class="input" style="width:100%;margin-top:4px;" placeholder="例如：第17周基础巩固与变式分层练" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>分层类型 <select id="asg-tier" class="select" style="width:100%;margin-top:4px;"><option>分层组合任务</option><option>基础巩固</option><option>重点提升</option><option>综合应用</option><option>拓展练习</option><option>针对性补练</option></select></label>
                <label>预计时长(分) <input id="asg-min" class="input tabular" style="width:100%;margin-top:4px;" type="number" value="20"/></label>
              </div>
              <label>学习目标 <input id="asg-goal" class="input" style="width:100%;margin-top:4px;" placeholder="明确本份作业检验的核心能力"/></label>
              <label>分级任务内容 <textarea id="asg-tasks" class="textarea" rows="3" placeholder="【基础巩固】...&#10;【重点提升】..." required></textarea></label>
              <label>教师检查重点 <input id="asg-focus" class="input" style="width:100%;margin-top:4px;" placeholder="例如：规范验根与解题步骤"/></label>
              <button class="btn btn-primary" type="submit">保存分层作业</button>
            </form>
          </div>
        </div>
      ` : tab === 'assessments' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">试卷草稿与确定性审核引擎（绝不自动批准正式使用）</h3>
            <div style="display:flex;flex-direction:column;gap:12px;">
              ${asmRes.assessments.map((a) => `
                <div class="inset" style="border-left:4px solid ${a.teacher_approved ? 'var(--green)' : a.review.passed_deterministic ? 'var(--blue)' : 'var(--danger)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                    <div><strong>${esc(a.title)}</strong> <span class="pill pill-blue">${esc(a.class_name)} · ${esc(a.subject)}</span></div>
                    <div style="display:flex;gap:6px;align-items:center;">
                      <span class="pill ${a.review.passed_deterministic ? 'pill-green' : 'pill-danger'}">校验：${a.review.error_count} 错误 / ${a.review.warn_count} 提示</span>
                      <span class="pill ${a.teacher_approved ? 'pill-green' : 'pill-warn'}">${a.teacher_approved ? '教师已审定 ✓' : '未审定'}</span>
                    </div>
                  </div>
                  <div style="font-size:12px;color:var(--ink-3);margin-bottom:8px;">标称总分 <strong>${a.total_score}</strong> 分 ｜ 各题分值合计 <strong style="color:${a.review.sum_points === a.total_score ? 'var(--green)' : 'var(--danger)'};">${a.review.sum_points}</strong> 分 ｜ 范围：${esc(a.scope)}</div>

                  ${a.review.issues.length ? `
                    <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px;">
                      ${a.review.issues.map((iss) => `<div class="pill ${iss.level === 'error' ? 'pill-danger' : 'pill-warn'}" style="white-space:normal;border-radius:10px;">[${iss.level === 'error' ? '错误' : '待复核'}] ${esc(iss.message)}</div>`).join('')}
                    </div>
                  ` : ''}

                  <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px;">
                    ${a.items.map((it) => `
                      <div style="background:#fff;padding:9px 11px;border-radius:10px;border:1px solid var(--border);font-size:12.5px;">
                        <div style="display:flex;justify-content:space-between;gap:8px;"><strong>${esc(it.no)}（${esc(it.type)} · ${it.points}分）</strong><span class="pill pill-muted">${esc(it.source_kind)}</span></div>
                        <div style="margin-top:3px;color:var(--ink-1);">${esc(it.stem)}</div>
                        <div style="font-size:11.5px;color:var(--ink-3);margin-top:3px;">参考答案：${esc(it.answer)} ｜ 解析：${esc(it.analysis)}</div>
                      </div>
                    `).join('')}
                  </div>

                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    ${a.review.sum_points !== a.total_score ? `<button class="btn btn-primary btn-sm" onclick="window.wb.fixAssessmentTotal('${esc(a.assessment_id)}',${a.review.sum_points})">一键对齐总分为 ${a.review.sum_points} 分</button>` : ''}
                    <button class="btn btn-green btn-sm" ${!a.review.passed_deterministic ? 'disabled title="请先修正所有确定性校验错误"' : ''} onclick="window.wb.approveAssessment('${esc(a.assessment_id)}')">${a.teacher_approved ? '已通过教师人工审定' : '教师人工审核通过'}</button>
                  </div>
                </div>
              `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无试卷草稿。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">新建测评/小测草稿并自动审核</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitAssessment();">
              <div class="grid grid-2" style="gap:8px;">
                <label>班级 <select id="asm-cls" class="select" style="width:100%;margin-top:4px;">${classes.map((c) => `<option value="${esc(c)}" ${state.activeClass===c?"selected":""}>${esc(c)}</option>`).join('')}</select></label>
                <label>学科 <select id="asm-sub" class="select" style="width:100%;margin-top:4px;">${subOpts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select></label>
              </div>
              <label>试卷名称 <input id="asm-title" class="input" style="width:100%;margin-top:4px;" placeholder="例如：八上几何动点 20 分钟小测" required/></label>
              <label>考查范围与知识点 <input id="asm-scope" class="input" style="width:100%;margin-top:4px;" value="分式方程验根与一次函数"/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>标称总分 <input id="asm-total" class="input tabular" style="width:100%;margin-top:4px;" type="number" value="50"/></label>
                <label>作答时长(分) <input id="asm-min" class="input tabular" style="width:100%;margin-top:4px;" type="number" value="20"/></label>
              </div>
              <button class="btn btn-primary" type="submit">生成草稿并执行确定性审卷</button>
            </form>
          </div>
        </div>
      ` : `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
              <h3 class="section-title">教师个人与共享知识库（受控变量防串线复用）</h3>
              <input class="input" style="width:200px;padding:5px 9px;" placeholder="检索标题、标签或内容…" value="${esc(state.resourceSearch || '')}" oninput="window.wb.searchResources(this.value)" /><span class="v42-search-count" data-v42-count="resource"></span>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${resRes.resources.map((r) => `
                <div class="inset" data-v42-resource="${esc([r.title,r.content,...(r.tags||[])].join(' '))}" ${[r.title,r.content,...(r.tags||[])].join(' ').toLowerCase().includes((state.resourceSearch||'').trim().toLowerCase())?'':'hidden'}>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                    <div><strong>${esc(r.title)}</strong> <span class="pill pill-blue">${esc(r.category)}</span> ${r.shared ? '<span class="pill pill-green">共享</span>' : ''}</div>
                    <div style="display:flex;gap:6px;">
                      <button class="btn btn-green btn-sm" onclick="window.wb.reuseResource('${esc(r.resource_id)}')">安全复用并重新绑定对象</button>
                      <button class="btn btn-danger btn-sm" onclick="window.wb.deleteResource('${esc(r.resource_id)}')">删除</button>
                    </div>
                  </div>
                  <div style="white-space:pre-wrap;font-size:12px;color:var(--ink-2);margin-top:6px;background:#fff;padding:8px 10px;border-radius:9px;border:1px solid var(--border);">${esc(r.content)}</div>
                </div>
              `).join('')}<p class="v42-empty" data-v42-empty="resource" hidden>未找到匹配的知识库文档。</p>
            </div>
            <div id="reuse-preview-box" style="margin-top:12px;"></div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">存入教师知识库</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitResource();">
              <label>文档标题 <input id="res-title" class="input" style="width:100%;margin-top:4px;" placeholder="例如：单元复习班会发言模板" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>分类 <select id="res-cat" class="select" style="width:100%;margin-top:4px;"><option>教案</option><option>家长会发言稿</option><option>班会材料</option><option>沟通模板</option><option>教学反思</option><option>教研记录</option></select></label>
                <label>标签（空格分隔）<input id="res-tags" class="input" style="width:100%;margin-top:4px;" placeholder="期末 复盘"/></label>
              </div>
              <label>文档正文（可用 {{学生姓名}} {{班级}} {{考试名称}} 占位）<textarea id="res-content" class="textarea" rows="4" required></textarea></label>
              <label><input id="res-shared" type="checkbox" checked/> 允许同校授权教师共享复用</label>
              <button class="btn btn-primary" type="submit">保存到知识库</button>
            </form>
          </div>
        </div>
      `}
    </div>
  `;
}

/* ==================== 4. 班级事务、考勤点名、周报与教师协作 ==================== */
async function renderClassAffairsView(root) {
  const tab = state.subTab || 'attendance';
  const attDate = state.attDate || todayIso();
  const weeklyMode = state.weeklyMode || 'public';
  const classes = state.bootstrap.classes.length ? state.bootstrap.classes : ['初二(3)班'];
  const activeCls = state.activeClass;
  const isHomeroom = ['homeroom_teacher', 'school_admin', 'grade_lead'].includes(state.bootstrap.currentUser.role_code);

  const [attRes, leavesRes, actRes, dutyRes, collabRes, weeklyRes] = await Promise.all([
    api(`/api/attendance?className=${encodeURIComponent(activeCls)}&date=${encodeURIComponent(attDate)}`).catch(() => null),
    api(`/api/leaves?className=${encodeURIComponent(state.activeClass)}`).catch(() => ({ leaves: [] })),
    api(`/api/activities?className=${encodeURIComponent(state.activeClass)}`).catch(() => ({ activities: [] })),
    api(`/api/duties?className=${encodeURIComponent(state.activeClass)}`).catch(() => ({ duties: [] })),
    api(`/api/collabs?className=${encodeURIComponent(state.activeClass)}`).catch(() => ({ collabs: [] })),
    tab === 'weekly'
      ? api(`/api/class-weekly-report?className=${encodeURIComponent(activeCls)}&mode=${encodeURIComponent(weeklyMode)}&examId=${encodeURIComponent(state.activeExamId || '')}`).catch(() => null)
      : Promise.resolve(null)
  ]);

  const attLabels = state.bootstrap.attendanceLabels || { UNRECORDED: '未记录', PRESENT: '出勤', LATE: '迟到', EARLY_LEAVE: '早退', LEAVE: '请假', ABSENT: '缺勤', PENDING: '待核实' };

  root.innerHTML = `
    <div class="view-enter" style="display:flex;flex-direction:column;gap:16px;">
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <h2 class="section-title">班级事务</h2>
          <p class="section-sub">未点名的学生标为未记录；班级群周报不含个人成绩和敏感信息。</p>
        </div>
        <div class="seg-tabs">
          <button class="seg-tab ${tab === 'attendance' ? 'active' : ''}" onclick="window.wb.setSubTab('attendance')">点名考勤</button>
          <button class="seg-tab ${tab === 'leaves' ? 'active' : ''}" onclick="window.wb.setSubTab('leaves')">请假管理 (${leavesRes.leaves.length})</button>
          <button class="seg-tab ${tab === 'activities' ? 'active' : ''}" onclick="window.wb.setSubTab('activities')">班会活动 (${actRes.activities.length})</button>
          <button class="seg-tab ${tab === 'duty' ? 'active' : ''}" onclick="window.wb.setSubTab('duty')">值日安排 (${dutyRes.duties.length})</button>
          <button class="seg-tab ${tab === 'collab' ? 'active' : ''}" onclick="window.wb.setSubTab('collab')">教师协作 (${collabRes.collabs.length})</button>
          <button class="seg-tab ${tab === 'weekly' ? 'active' : ''}" onclick="window.wb.setSubTab('weekly')">班级周报</button>
        </div>
      </div>

      ${tab === 'attendance' && attRes ? `
        <div class="card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <strong>${esc(attRes.className)}</strong>${state.activeClass==='ALL'?'<span class="pill pill-muted">汇总仅查看，切换具体班级后登记</span>':''}
              <input id="att-date-picker" type="date" class="input" value="${esc(attDate)}" onchange="window.wb.setAttDate(this.value)" />
              <span class="pill pill-green tabular">出勤 ${attRes.summary.present}</span>
              <span class="pill pill-warn tabular">迟到/请假 ${attRes.summary.late + attRes.summary.leave}</span>
              <span class="pill pill-danger tabular">缺勤 ${attRes.summary.absent}</span>
              <span class="pill pill-muted tabular">未记录 ${attRes.summary.unrecorded}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${(isHomeroom && state.activeClass!=='ALL') ? `<button class="btn btn-green btn-sm" onclick="window.wb.markAllPresent('${esc(attRes.className)}','${esc(attDate)}')">批量标记全班出勤</button>` : '<span class="pill pill-warn">请选择具体班级登记考勤；学科教师仅可查看</span>'}
            </div>
          </div>

          <div class="table-wrap" style="max-height:460px;overflow-y:auto;">
            <table class="data-table">
              <thead><tr><th>学号</th><th>姓名</th><th>当前考勤状态</th><th>快捷登记</th></tr></thead>
              <tbody>
                ${attRes.records.map((r) => `
                  <tr>
                    <td class="tabular" style="color:var(--ink-3);">${esc(r.student_no)}</td>
                    <td><strong>${esc(r.real_name)}</strong>${r.class_name? ` <small>${esc(r.class_name)}</small>` : ""}</td>
                    <td><span class="pill ${r.status === 'PRESENT' ? 'pill-green' : r.status === 'UNRECORDED' ? 'pill-muted' : r.status === 'ABSENT' ? 'pill-danger' : 'pill-warn'}">${esc(r.statusLabel)}</span></td>
                    <td>
                      <select class="select" style="padding:4px 8px;font-size:12px;" ${(!isHomeroom||state.activeClass==='ALL') ? 'disabled' : ''} onchange="window.wb.saveOneAttendance('${esc(attRes.className)}','${esc(attDate)}','${esc(r.student_uid)}',this.value)">
                        ${Object.entries(attLabels).map(([k, v]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
                      </select>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : tab === 'leaves' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">请假登记与返校确认（仅存必要信息，自动联动考勤）</h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${leavesRes.leaves.map((l) => `
                <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                  <div>
                    <strong>${esc(l.student_name)}</strong> <span class="pill pill-blue">${esc(l.class_name)} · ${esc(l.leave_type)}</span>
                    <span class="pill ${l.returned ? 'pill-green' : 'pill-warn'}">${l.returned ? '已返校确认' : '请假中'}</span>
                    <div style="font-size:12px;color:var(--ink-3);margin-top:3px;">${esc(l.start_date)} 至 ${esc(l.end_date)} · 说明：${esc(l.note || '—')}</div>
                  </div>
                   ${l.proof&&isHomeroom?`<button class="btn btn-ghost btn-sm" onclick="window.wb.viewLeaveProof('${esc(l.leave_id)}')">查看证明</button>`:''}
                  ${!l.returned && isHomeroom ? `<button class="btn btn-green btn-sm" onclick="window.wb.confirmLeaveReturn('${esc(l.leave_id)}')">确认返校</button>` : ''}
                </div>
              `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无请假记录。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">新增请假单</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitLeave();">
              <label>学生 <select id="lv-stu" onchange="window.wb.clearLeaveProof()" class="select" style="width:100%;margin-top:4px;">${(attRes?.records || []).map((r) => `<option value="${esc(r.student_uid)}">${esc(r.real_name)} (${esc(r.student_no)})</option>`).join('')}</select></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>类型 <select id="lv-type" class="select" style="width:100%;margin-top:4px;"><option>事假</option><option>病假</option><option>公假</option></select></label>
                <label>起始日期 <input id="lv-start" class="input" style="width:100%;margin-top:4px;" type="date" value="${todayIso()}"/></label>
              </div>
              <label>结束日期 <input id="lv-end" class="input" style="width:100%;margin-top:4px;" type="date" value="${todayIso()}"/></label><label>必要简述（不收集详细病史隐私）<input id="lv-note" class="input" style="width:100%;margin-top:4px;" placeholder="例如：家长请假半日"/></label>
              <div class="v41-evidence"><strong>请假证明（选填）</strong><p class="section-sub">只上传必要、脱敏后的材料，不包含详细病史。</p><button class="btn btn-ghost btn-sm" type="button" ${!isHomeroom?'disabled':''} onclick="window.wb.pickLeaveProof()">选择证明材料</button><span id="lv-proof-label" class="section-sub">未选择材料</span><button class="btn btn-ghost btn-sm" type="button" onclick="window.wb.clearLeaveProof()">移除</button></div><button class="btn btn-primary" ${!isHomeroom ? 'disabled' : ''} type="submit">保存并联动考勤</button>
            </form>
          </div>
        </div>
      ` : tab === 'activities' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">班会与班级活动</h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${actRes.activities.map((a) => `
                <div class="inset">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                    <div><strong>${esc(a.title)}</strong> <span class="pill pill-blue">${esc(a.kind)} · ${esc(a.date)}</span></div>
                    <span class="pill ${a.status === 'COMPLETED' ? 'pill-green' : 'pill-warn'}">${a.status === 'COMPLETED' ? '已完成' : '计划中'}</span>
                  </div>
                  <div style="font-size:12px;color:var(--ink-2);margin-top:5px;"><strong>流程：</strong>${esc(a.outline)}</div>
                  ${a.summary ? `<div style="font-size:12px;color:var(--green);margin-top:4px;"><strong>总结：</strong>${esc(a.summary)}</div>` : ''}
                  ${a.status !== 'COMPLETED' ? `<div style="margin-top:7px;"><button class="btn btn-green btn-sm" onclick="window.wb.completeActivity('${esc(a.activity_id)}')">记录总结并标完成</button></div>` : ''}
                </div>
              `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无班会活动。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">安排新班会 / 活动</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitActivity();">
              <label>主题名称 <input id="act-title" class="input" style="width:100%;margin-top:4px;" placeholder="例如：考前心态调节与科学作息班会" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>类别 <select id="act-kind" class="select" style="width:100%;margin-top:4px;"><option>主题班会</option><option>班级活动</option><option>家校开放日</option></select></label>
                <label>日期 <input id="act-date" class="input" style="width:100%;margin-top:4px;" type="date" value="${todayIso()}"/></label>
              </div>
              <label>流程与准备材料 <textarea id="act-outline" class="textarea" rows="3" placeholder="1. 导入 2. 小组分享 3. 行动约定"></textarea></label>
              <button class="btn btn-primary" type="submit">保存班会安排</button>
            </form>
          </div>
        </div>
      ` : tab === 'duty' ? `
        <div class="card">
          <h3 class="section-title" style="margin-bottom:10px;">班级值日与轮换管理（${esc(activeCls)}）</h3>
          <div class="grid grid-3">
            ${dutyRes.duties.map((d) => `
              <div class="inset" style="display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
                <div>
                  <div style="display:flex;justify-content:space-between;align-items:center;"><strong>${esc(d.group_name)}</strong><span class="pill ${d.completed ? 'pill-green' : 'pill-warn'}">${d.completed ? '已完成' : '待值日'}</span></div>
                  <div style="font-size:12px;color:var(--ink-3);margin-top:4px;">值日时间：${esc(d.duty_day)} · ${esc(d.rotation_rule)}</div>
                  <div style="font-size:12.5px;color:var(--ink-1);margin-top:6px;">成员：${esc((d.member_names || []).join('、') || '待分配')}</div>
                </div>
                <button class="btn btn-ghost btn-sm" onclick="window.wb.toggleDuty('${esc(d.duty_id)}',${!d.completed})">${d.completed ? '重置为待值日' : '标记本周值日完成'}</button>
              </div>
            `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无值日安排。</div>'}
          </div>
        </div>
      ` : tab === 'collab' ? `
        <div class="grid grid-main-split" style="align-items:start;">
          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">班主任与任课教师协作（不默认共享私人备注及家校正文）</h3>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${collabRes.collabs.map((c) => `
                <div class="inset" style="border-left:4px solid ${c.status === 'CLOSED' ? 'var(--green)' : 'var(--blue)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                    <strong>${esc(c.title)}</strong>
                    <span class="pill ${c.status === 'CLOSED' ? 'pill-green' : c.status === 'FEEDBACK' ? 'pill-blue' : 'pill-warn'}">${esc(c.status)}</span>
                  </div>
                  <div style="font-size:12px;color:var(--ink-3);margin-top:3px;">${esc(c.from_name)} → ${esc(c.to_name)} · ${esc(c.class_name)} ${esc(c.subject)} · 截止 ${esc(c.due_date)}${c.student_name ? ` · 涉及：${esc(c.student_name)}` : ''}</div>
                  <div style="font-size:12.5px;color:var(--ink-2);margin-top:5px;">${esc(c.detail)}</div>
                  <div style="font-size:11px;color:var(--green);margin-top:3px;">共享边界：${esc(c.shared_scope)}</div>
                  ${c.feedback ? `<div style="font-size:12px;background:#fff;padding:7px 9px;border-radius:8px;border:1px solid var(--border);margin-top:6px;"><strong>协作者反馈：</strong>${esc(c.feedback)}</div>` : ''}
                  <div style="margin-top:7px;display:flex;gap:6px;">
                    <button class="btn btn-primary btn-sm" onclick="window.wb.replyCollab('${esc(c.collab_id)}')">提交协作反馈</button>
                    ${c.status !== 'CLOSED' ? `<button class="btn btn-ghost btn-sm" onclick="window.wb.closeCollab('${esc(c.collab_id)}')">结束协作</button>` : ''}
                  </div>
                </div>
              `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无教师协作事项。</div>'}
            </div>
          </div>

          <div class="card">
            <h3 class="section-title" style="margin-bottom:10px;">发起新的跨角色教师协作</h3>
            <form style="display:flex;flex-direction:column;gap:9px;font-size:12.5px;" onsubmit="event.preventDefault();window.wb.submitCollab();">
              <label>协作标题 <input id="clb-title" class="input" style="width:100%;margin-top:4px;" placeholder="例如：请协助跟进本周英语听写补测" required/></label>
              <div class="grid grid-2" style="gap:8px;">
                <label>接收教师 <select id="clb-to" class="select" style="width:100%;margin-top:4px;">${state.bootstrap.users.map((u) => `<option value="${esc(u.user_id)}">${esc(u.display_name)}</option>`).join('')}</select></label>
                <label>截止日期 <input id="clb-due" class="input" style="width:100%;margin-top:4px;" type="date" value="${todayIso()}"/></label>
              </div>
              <label>协作说明（仅填教学相关必要信息）<textarea id="clb-detail" class="textarea" rows="3" required></textarea></label>
              <button class="btn btn-primary" type="submit">发送协作通知</button>
            </form>
          </div>
        </div>
      ` : weeklyRes ? `
        <div class="card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
            <div>
              <h3 class="section-title">${esc(weeklyRes.title)}</h3>
              <p class="section-sub">完全依据真实考勤、班务与学情数据汇编</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <div class="seg-tabs">
                <button class="seg-tab ${weeklyMode === 'public' ? 'active' : ''}" onclick="window.wb.setWeeklyMode('public')">班级群公开脱敏版</button>
                <button class="seg-tab ${weeklyMode === 'internal' ? 'active' : ''}" onclick="window.wb.setWeeklyMode('internal')">班主任内部工作版</button>
              </div>
              <button class="btn btn-primary btn-sm" onclick="window.wb.copyWeekly()">一键复制周报</button>
              <a class="btn btn-green btn-sm" href="${authHref(`/api/reports/export?type=${weeklyMode === 'public' ? 'class_weekly_public' : 'class_weekly_internal'}&className=${encodeURIComponent(activeCls)}&examId=${encodeURIComponent(state.activeExamId || '')}&format=docx`)}">导出 Word</a>
            </div>
          </div>
          <div class="inset" style="margin-bottom:12px;${weeklyRes.privacyCheck.passed ? 'background:var(--green-soft);color:#145b46;' : 'background:var(--danger-soft);color:var(--danger);'}font-size:12.5px;font-weight:600;">
            隐私检查：${weeklyRes.privacyCheck.passed ? '通过' : '发现风险'} · ${esc(weeklyRes.privacyCheck.note || '公开版已自动移除学生个体姓名与敏感信息')}
          </div>
          <textarea id="weekly-text" class="textarea" rows="12">${esc(weeklyRes.fullText)}</textarea>
        </div>
      ` : '<div class="card">正在加载班级周报…</div>'}
    </div>
  `;
}

/* ==================== Interactive Handlers ==================== */
window.wb = {
  setSubTab:(t)=>{if(state.view==='class-affairs'&&state.subTab==='leaves'&&t!=='leaves')window.v42LeaveProof=null;state.subTab=t;renderCurrentView();},
  setTodoScope: (s) => { state.todoScope = s; renderCurrentView(); },
  setAttDate: (d) => { state.attDate = d; renderCurrentView(); },
  setWeeklyMode: (m) => { state.weeklyMode = m; renderCurrentView(); },
  toggleSchedulePrep: async (id, prep_status) => {
    await api(`/api/schedules/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prep_status }) });
    await renderCurrentView(); toast('课程备课状态已更新');
  },
  recordLessonFeedback: async (id, cur) => {
    const fb = window.prompt('记录本节课课堂反馈或下次调整：', cur);
    if (fb === null) return;
    await api(`/api/schedules/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feedback: fb }) });
    await renderCurrentView(); toast('课堂反馈已保存');
  },
  submitSchedule: async () => {
    await api('/api/schedules', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: document.getElementById('sch-topic').value,
        class_name: document.getElementById('sch-cls').value,
        subject: document.getElementById('sch-sub').value,
        date: document.getElementById('sch-date').value,
        time_slot: document.getElementById('sch-slot').value
      })
    });
    await renderCurrentView(); toast('新课程已保存');
  },
  deleteSchedule: async (id) => {
    await api(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await renderCurrentView(); toast('已删除课程');
  },
  toggleTodo: async (id, status) => {
    await api(`/api/todos/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
    await refreshBootstrap(); await renderCurrentView(); toast(status === 'DONE' ? '已完成待办 ✓' : '已恢复待办');
  },
  deferTodo: async (id, curDate) => {
    const next = await window.v4Date(curDate || todayIso());
    if (!next) return;
    await api(`/api/todos/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ due_date: next, status: 'DEFERRED' }) });
    await renderCurrentView(); toast(`已延后至 ${next}`);
  },
  deleteTodo: async (id) => {
    await api(`/api/todos/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await refreshBootstrap(); await renderCurrentView(); toast('已删除待办');
  },
  submitTodo: async () => {
    await api('/api/todos', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('td-title').value,
        category: document.getElementById('td-cat').value,
        due_date: document.getElementById('td-due').value,
        class_name: document.getElementById('td-cls').value,
        subject: document.getElementById('td-sub').value,
        priority: document.getElementById('td-pri').value,
        priority_reason: document.getElementById('td-reason').value
      })
    });
    await refreshBootstrap(); await renderCurrentView(); toast('已新增待办');
  },
  markNotifRead: async (id) => {
    await api(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' });
    await refreshBootstrap(); await renderCurrentView();
  },
  v4EditPlan:async(id)=>{const {plans}=await api('/api/teaching/plans?className='+encodeURIComponent(state.activeClass));const p=plans.find(x=>x.plan_id===id);if(!p)return;const result=await window.v4Form('修改教学计划',[['unit_title','课题',p.unit_title],['textbook_version','教材',p.textbook_version],['planned_hours','预计课时',p.planned_hours,'number'],['objectives','教学目标',p.objectives,'textarea'],['key_points','重难点',p.key_points,'textarea'],['reflection','教学反思',p.reflection,'textarea']]);if(!result)return;result.planned_hours=Number(result.planned_hours);if(!result.unit_title.trim()||result.planned_hours<1){toast('请填写课题及有效课时');return}await api('/api/teaching/plans/'+encodeURIComponent(id),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(result)});await renderCurrentView();toast('计划已更新')},
  v4DeletePlan:async(id)=>{if(!confirm('确认删除本条教学计划？'))return;await api('/api/teaching/plans/'+encodeURIComponent(id),{method:'DELETE'});await renderCurrentView();toast('已删除计划')},
  stepPlanHour: async (id, completed_hours) => {
    await api(`/api/teaching/plans/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ completed_hours }) });
    await renderCurrentView(); toast('课时进度已推进 +1');
  },
  extendPlanHour: async (id, planned_hours) => {
    await api(`/api/teaching/plans/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planned_hours }) });
    await renderCurrentView(); toast('已顺延 1 课时');
  },
  editPlanReflection: async (id) => {
    const {plans}=await api('/api/teaching/plans?className='+encodeURIComponent(state.activeClass));
    const item=plans.find(p=>p.plan_id===id);if(!item)return;
    const result=await window.v4Form('填写教学反思与下节调整',[['reflection','教学反思',item.reflection||'','textarea']]);
    if(!result)return;
    const r=result.reflection;
    await api(`/api/teaching/plans/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reflection: r }) });
    await renderCurrentView(); toast('教学反思已保存');
  },
  submitPlan: async () => {
    await api('/api/teaching/plans', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: document.getElementById('pln-cls').value,
        subject: document.getElementById('pln-sub').value,
        unit_title: document.getElementById('pln-unit').value,
        textbook_version: document.getElementById('pln-book').value,
        planned_hours: Number(document.getElementById('pln-hrs').value),
        objectives: document.getElementById('pln-obj').value,
        key_points: document.getElementById('pln-kp').value
      })
    });
    await renderCurrentView(); toast('教学计划已保存');
  },
  generatePrep: async () => {
    toast('正在结合班级真实学情起草结构化教案…');
    await api('/api/teaching/preps/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: document.getElementById('prp-cls').value,
        subject: document.getElementById('prp-sub').value,
        topic: document.getElementById('prp-topic').value,
        textbook_version: document.getElementById('prp-book').value,
        duration_min: Number(document.getElementById('prp-min').value),
        source_material: document.getElementById('prp-mat').value
      })
    });
    await renderCurrentView(); toast('10 段结构化教案草稿已生成，请教师核查');
  },
  v4EditPrep:async(id)=>{const {preps}=await api('/api/teaching/preps?className='+encodeURIComponent(state.activeClass));const p=preps.find(x=>x.prep_id===id);if(!p)return;const labels={objectives:'教学目标',key_difficulties:'重点与难点',warmup:'导入',activities:'课堂活动',board_design:'板书设计',questions:'课堂提问',in_class_practice:'随堂练习',layered_homework:'分层作业',reflection_template:'教学反思',followup_plan:'后续跟进'};const result=await window.v4Form('修改10段教案',Object.entries(labels).map(([k,l])=>[k,l,p.sections[k]||'','textarea']));if(!result)return;await api('/api/teaching/preps/'+encodeURIComponent(id),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sections:result})});await renderCurrentView();toast('已更新教案，需重新核查')},
  approvePrep: async (id) => {
    await api(`/api/teaching/preps/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'READY' }) });
    await renderCurrentView(); toast('教案已标记为教师核查就绪');
  },
  submitAssignment: async () => {
    await api('/api/teaching/assignments', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: document.getElementById('asg-cls').value,
        subject: document.getElementById('asg-sub').value,
        title: document.getElementById('asg-title').value,
        tier_type: document.getElementById('asg-tier').value,
        estimated_minutes: Number(document.getElementById('asg-min').value),
        learning_goal: document.getElementById('asg-goal').value,
        tasks_text: document.getElementById('asg-tasks').value,
        check_focus: document.getElementById('asg-focus').value
      })
    });
    await renderCurrentView(); toast('分层作业已保存');
  },
  submitAssessment: async () => {
    await api('/api/teaching/assessments', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: document.getElementById('asm-cls').value,
        subject: document.getElementById('asm-sub').value,
        title: document.getElementById('asm-title').value,
        scope: document.getElementById('asm-scope').value,
        total_score: Number(document.getElementById('asm-total').value),
        duration_min: Number(document.getElementById('asm-min').value)
      })
    });
    await renderCurrentView(); toast('试卷草稿已生成并完成确定性审核');
  },
  fixAssessmentTotal: async (id, sumPoints) => {
    await api(`/api/teaching/assessments/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ total_score: sumPoints }) });
    await renderCurrentView(); toast(`总分已修正为 ${sumPoints} 分，校验已重新运行`);
  },
  approveAssessment: async (id) => {
    try {
      await api(`/api/teaching/assessments/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ teacher_approved: true }) });
      await renderCurrentView(); toast('教师已人工审定通过该试卷 ✓');
    } catch (err) { toast(err.message); }
  },
  searchResources: (q) => { state.resourceSearch=q; window.v42FilterRows('resource',q); },
  submitResource: async () => {
    await api('/api/resources', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('res-title').value,
        category: document.getElementById('res-cat').value,
        tags: document.getElementById('res-tags').value,
        content: document.getElementById('res-content').value,
        shared: document.getElementById('res-shared').checked
      })
    });
    await renderCurrentView(); toast('文档已存入教师知识库');
  },
  reuseResource: async (id) => {
    const cls = state.activeClass !== 'ALL' ? state.activeClass : (state.bootstrap.classes[0] || '初二(3)班');
    const examTitle = state.bootstrap.exams.find((e) => e.exam_id === state.activeExamId)?.title || '最近考试';
    const res = await api(`/api/resources/${encodeURIComponent(id)}/reuse`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ className: cls, studentUid: state.selectedStudentUid || null, examTitle })
    });
    const box = document.getElementById('reuse-preview-box');
    if (box) {
      box.innerHTML = `<div class="inset" style="border-color:var(--green);background:var(--green-soft);"><strong>安全复用预览（已清理旧学生姓名 ${res.result.stripped_old_names} 处，重新绑定当前上下文）：</strong><pre style="white-space:pre-wrap;font-family:inherit;font-size:12.5px;margin:8px 0 0;background:#fff;padding:10px;border-radius:10px;">${esc(res.result.content)}</pre></div>`;
    }
    toast('已完成受控变量重绑定，防跨学生串线');
  },
  deleteResource: async (id) => {
    try { await api(`/api/resources/${encodeURIComponent(id)}`, { method: 'DELETE' }); await renderCurrentView(); toast('已删除文档'); }
    catch (err) { toast(err.message); }
  },
  saveOneAttendance: async (className, date, student_uid, status) => {
    try {
      await api('/api/attendance', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ className, date, marks: [{ student_uid, status }] }) });
      await renderCurrentView(); toast('考勤状态已保存');
    } catch (err) { toast(err.message); }
  },
  markAllPresent: async (className, date) => {
    try {
      const att = await api(`/api/attendance?className=${encodeURIComponent(className)}&date=${encodeURIComponent(date)}`);
      const marks = att.records.map((r) => ({ student_uid: r.student_uid, status: r.status === 'LEAVE' ? 'LEAVE' : 'PRESENT' }));
      await api('/api/attendance', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ className, date, marks }) });
      await renderCurrentView(); toast('已批量登记出勤（已保留请假学生状态）');
    } catch (err) { toast(err.message); }
  },
  pickLeaveProof:async()=>{const f=await window.v42PickProof('上传请假证明','选填；仅上传必要的脱敏材料，不上传详细病历。');if(!f)return;window.v42LeaveProof=f;const label=document.getElementById('lv-proof-label');if(label)label.textContent=f.name},
  clearLeaveProof:()=>{window.v42LeaveProof=null;const label=document.getElementById('lv-proof-label');if(label)label.textContent='未选择材料'},
  viewLeaveProof:async(id)=>{const {leaves}=await api('/api/leaves?className='+encodeURIComponent(state.activeClass));const f=leaves.find(l=>l.leave_id===id)?.proof;if(f)window.v42DownloadProof(f)},
  submitLeave: async () => {
    try {
      await api('/api/leaves', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student_uid: document.getElementById('lv-stu').value,
          leave_type: document.getElementById('lv-type').value,
          start_date:document.getElementById('lv-start').value,end_date:document.getElementById('lv-end').value,proof:window.v42LeaveProof||null,
          note: document.getElementById('lv-note').value
        })
      });
      window.v42LeaveProof=null;await renderCurrentView(); toast('请假单已保存并自动联动考勤');
    } catch (err) { toast(err.message); }
  },
  confirmLeaveReturn: async (id) => {
    await api(`/api/leaves/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returned: true }) });
    await renderCurrentView(); toast('已确认学生返校');
  },
  submitActivity: async () => {
    await api('/api/activities', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: state.activeClass !== 'ALL' ? state.activeClass : (state.bootstrap.classes[0] || '初二(3)班'),
        title: document.getElementById('act-title').value,
        kind: document.getElementById('act-kind').value,
        date: document.getElementById('act-date').value,
        outline: document.getElementById('act-outline').value
      })
    });
    await renderCurrentView(); toast('班会活动已保存');
  },
  completeActivity: async (id) => {
    const summary = window.prompt('填写活动完成总结：', '活动顺利完成，班级氛围积极。');
    if (summary === null) return;
    await api(`/api/activities/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'COMPLETED', summary }) });
    await renderCurrentView(); toast('已记录活动总结');
  },
  toggleDuty: async (id, completed) => {
    await api(`/api/duties/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ completed }) });
    await renderCurrentView(); toast(completed ? '值日已打卡完成' : '已重置值日状态');
  },
  submitCollab: async () => {
    await api('/api/collabs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: state.activeClass !== 'ALL' ? state.activeClass : (state.bootstrap.classes[0] || '初二(3)班'),
        title: document.getElementById('clb-title').value,
        to_user_id: document.getElementById('clb-to').value,
        due_date: document.getElementById('clb-due').value,
        detail: document.getElementById('clb-detail').value
      })
    });
    await refreshBootstrap(); await renderCurrentView(); toast('已发送教师协作通知');
  },
  replyCollab: async (id) => {
    const feedback = window.prompt('输入您的学科协作反馈（仅含教学必要事实）：');
    if (!feedback) return;
    await api(`/api/collabs/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'FEEDBACK', feedback }) });
    await renderCurrentView(); toast('已提交协作反馈');
  },
  closeCollab: async (id) => {
    await api(`/api/collabs/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'CLOSED' }) });
    await renderCurrentView(); toast('协作事项已结案');
  },
  copyWeekly: async () => {
    const txt = document.getElementById('weekly-text')?.value || '';
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(txt).catch(() => {});
    toast('班级周报已复制到剪贴板（系统绝不自动发送群消息）');
  }
};

export {  renderUnifiedDashboard, renderScheduleView, renderTeachingView, renderClassAffairsView  };
