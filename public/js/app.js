import { downloadTableCsv, heatmapCellStyle, renderBoxPlot, renderHistogram, renderHorizontalBars, renderRadarChart, renderTrendLine } from './charts.js';
import { animateCounters, initFluidUi, syncNavPill } from './fluid-ui.js';
import { renderAiChatView, renderAlertsView, renderCommunicationsView, renderReportsView, renderSettingsView } from './views-extra.js';
import { renderInterventionsView, renderRbacView, renderTemplatesView } from './views-v2.js';
import { renderClassAffairsView, renderScheduleView, renderTeachingView, renderUnifiedDashboard } from './views-workbench.js';

const VIEW_TITLES = {
  dashboard: '总工作台',
  schedule: '课表与待办中心',
  teaching: '教学中心',
  'class-affairs': '班级事务与教师协作',
  scores: '成绩管理',
  'class-analysis': '班级分析',
  students: '学生档案',
  alerts: '学情提醒',
  interventions: '教学干预',
  communications: '家校沟通',
  'ai-chat': 'AI 助手',
  reports: '报告中心',
  templates: '数据模板',
  rbac: '权限管理',
  settings: '系统设置'
};

const state = {
  view: 'dashboard',
  subTab: null,
  todoScope: 'all',
  attDate: new Date().toISOString().slice(0, 10),
  weeklyMode: 'public',
  resourceSearch: '',
  currentUserId: '',
  activeRole: '',
  bootstrap: null,
  activeExamId: null,
  activeClass: 'ALL',
  focusSubject: 'ALL',
  v44Mode: 'single',
  v44ExamIds: null,
  trendFilter: 'ALL',
  showScaleConversion: false,
  drillBucket: null,
  selectedStudentUid: null,
  studentSearch: '',
  importFile: null,
  importPreview: null,
  lastUndoVersionId: null,
  selectedCommId: null,
  commScenario: 'post_exam',
  commStyle: 'warm',
  commStudentUid: null,
  commOptions: { length: 'medium', includeData: true, includeGoal: true, includeHomeAction: true, hideExactScore: false, colloquial: true },
  aiConversations: [],
  activeConversationId: null,
  aiProfileId: '',
  aiAttachContext: true,
  reportType: 'class_quality',
  reportStudentUid: null,
  reportSubject: null,
  reportCustomTitle: '',
  reportHideScore: false,
  reportShowSig: true
};

function showAuthGate(mode = 'login', orgName = '') {
  const gate = document.getElementById('auth-gate');
  const shell = document.getElementById('app-shell');
  const setupForm = document.getElementById('setup-form');
  const loginForm = document.getElementById('login-form');
  const sub = document.getElementById('auth-subtitle');
  document.getElementById('v43-page-tools')?.remove();
  v47NoticeReset();
  if (shell) shell.hidden = true;
  if (gate) gate.hidden = false;
  if (setupForm) setupForm.hidden = mode !== 'setup';
  if (loginForm) loginForm.hidden = mode === 'setup';
  if (sub) sub.textContent = mode === 'setup' ? '首次启用 · 创建学校管理员' : (orgName ? orgName + ' · 教师智能工作台' : '教师与班主任智能工作台');
}

function showAppShell() {
  const gate = document.getElementById('auth-gate');
  const shell = document.getElementById('app-shell');
  if (gate) gate.hidden = true;
  if (shell) shell.hidden = false;
}

async function api(url, options = {}) {
  const res = await fetch(url, { ...options, credentials: 'same-origin' });
  const contentType = res.headers.get('content-type') || '';
  if (res.status === 401) {
    if (!url.startsWith('/api/auth/')) showAuthGate('login', state.bootstrap?.organization?.name || '');
    const errBody = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};
    throw new Error(errBody.error || '登录状态已失效，请重新登录');
  }
  if (!res.ok) {
    let msg = '请求失败 (' + res.status + ')';
    if (contentType.includes('application/json')) {
      const err = await res.json().catch(() => ({}));
      if (err.error) msg = err.error;
    }
    throw new Error(msg);
  }
  return contentType.includes('application/json') ? res.json() : res;
}

function authHref(url) { return url; }

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg; el.style.display = 'block'; el.setAttribute('role', 'status');
  el.classList.remove('v42-toast-in'); void el.offsetWidth; el.classList.add('v42-toast-in');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3000);
}

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function refreshBootstrap() {
  const result = await api('/api/bootstrap');
  state.bootstrap = result;
  state.currentUserId = result.currentUser.user_id;
  state.activeRole = result.currentUser.role_code;

  if (!state.activeExamId || !state.bootstrap.exams.some((e) => e.exam_id === state.activeExamId)) {
    state.activeExamId = state.bootstrap.latestExamId;
  }
  const classes = state.bootstrap.classes || [];
  if (state.activeClass !== 'ALL' && !classes.includes(state.activeClass)) {
    state.activeClass = classes.length === 1 ? classes[0] : 'ALL';
  }
  if (classes.length === 1) state.activeClass = classes[0];

  const dateChip = document.getElementById('topbar-date-chip');
  if (dateChip) {
    const now = new Date();
    const wds = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    dateChip.textContent = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + wds[now.getDay()];
  }

  const uName = result.currentUser.display_name || result.currentUser.username || '教师';
  const avatarEl = document.getElementById('user-avatar-dot');
  const labelEl = document.getElementById('user-account-label');
  if (avatarEl) avatarEl.textContent = uName.slice(0, 1);
  if (labelEl) labelEl.textContent = uName;

  const activeRoleSel = document.getElementById('global-active-role-select');
  const profiles = state.bootstrap.currentUser?.role_profiles || [];
  if (activeRoleSel) {
    if (profiles.length > 1) {
      activeRoleSel.style.display = 'inline-block';
      activeRoleSel.innerHTML = profiles.map((p) => '<option value="' + esc(p.role_code) + '" ' + (p.role_code === state.bootstrap.currentUser.role_code ? 'selected' : '') + '>' + esc(p.label) + '</option>').join('');
    } else {
      activeRoleSel.style.display = 'none';
    }
  }

  const todoBadge = document.getElementById('nav-todo-badge');
  if (todoBadge) {
    const c = state.bootstrap.pendingTodosCount || 0;
    todoBadge.textContent = c;
    todoBadge.style.display = c > 0 ? 'inline-block' : 'none';
  }
  const notifBadge = document.getElementById('notif-badge');
  if (notifBadge) {
    const u = state.bootstrap.unreadNotifications || 0;
    notifBadge.textContent = u;
    notifBadge.style.display = u > 0 ? 'inline-flex' : 'none';
  }

  const clsSel = document.getElementById('global-class-select');
  if (clsSel) {
    const opts = classes.length > 1 ? ['<option value="ALL" ' + (state.activeClass === 'ALL' ? 'selected' : '') + '>全部授权班级 (' + classes.length + ')</option>'] : [];
    classes.forEach((c) => opts.push('<option value="' + esc(c) + '" ' + (state.activeClass === c ? 'selected' : '') + '>' + esc(c) + '</option>'));
    clsSel.innerHTML = opts.join('') || '<option value="ALL">暂无班级</option>';
  }

  const exSel = document.getElementById('global-exam-select');
  if (exSel) {
    exSel.innerHTML = state.bootstrap.exams.length
      ? state.bootstrap.exams.slice().reverse().map((e) => '<option value="' + esc(e.exam_id) + '" ' + (e.exam_id === state.activeExamId ? 'selected' : '') + '>' + esc(e.title) + ' (' + esc(e.exam_date) + ')</option>').join('')
      : '<option value="">暂无考试数据</option>';
  }

  if (state.activeExamId) {
    const alertData = await api('/api/alerts?examId=' + encodeURIComponent(state.activeExamId) + '&className=' + encodeURIComponent(state.activeClass)).catch(() => null);
    const badge = document.getElementById('nav-alert-badge');
    if (badge && alertData?.summary) {
      badge.textContent = alertData.summary.active;
      badge.style.display = alertData.summary.active > 0 ? 'inline-block' : 'none';
    }
  } else {
    const badge = document.getElementById('nav-alert-badge');
    if (badge) badge.style.display = 'none';
  }
}

function v42ResetScope() {
  v47NoticeReset();
  const root = document.getElementById('page-root');
  if (root) { root.classList.add('v42-private-transition'); root.innerHTML = ''; }
  document.getElementById('v43-page-tools')?.remove();
  v42RenderToken++;
  state.selectedCommId = null; state.reportStudentUid = null; state.reportSubject = null;
  state.v43NameSearch = ''; state.trendFilter = 'ALL'; v43Snapshot = null;
  state.selectedStudentUid = null; state.commStudentUid = null; state.studentSearch = ''; state.resourceSearch = '';
  window.__lastHeatmap = null; window.v42LeaveProof = null;
  document.querySelectorAll('.v4-hover-card').forEach((e) => e.remove());
  v41Hide();
}

async function setActiveRole(roleCode) {
  v42ResetScope(); state.v44Mode = 'single'; state.v44ExamIds = null;
  await api('/api/auth/active-role', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roleCode }) });
  state.focusSubject = 'ALL'; state.activeClass = 'ALL';
  await refreshBootstrap(); await renderCurrentView();
  toast('已切换至：' + state.bootstrap.currentUser.active_role_label);
}

function toggleUserMenu() {
  const pop = document.getElementById('user-menu-popover');
  if (!pop) return;
  document.getElementById('notif-popover')?.classList.remove('open');
  if (pop.classList.contains('open')) { pop.classList.remove('open'); return; }
  const u = state.bootstrap?.currentUser;
  if (!u) return;
  pop.innerHTML = [
    '<div style="padding-bottom:10px;border-bottom:1px solid var(--border);margin-bottom:8px;">',
    '<div style="font-weight:750;font-size:14px;color:var(--ink-1);">' + esc(u.display_name) + '</div>',
    '<div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">' + esc(u.username || '') + ' · ' + esc(u.role_name) + '</div>',
    '</div>',
    '<div style="display:flex;flex-direction:column;gap:6px;">',
    '<button class="btn btn-ghost btn-sm" style="justify-content:flex-start;" onclick="document.getElementById(\'user-menu-popover\').classList.remove(\'open\');window.app.promptChangePassword()">修改登录密码</button>',
    '<button class="btn btn-ghost btn-sm" style="justify-content:flex-start;" onclick="document.getElementById(\'user-menu-popover\').classList.remove(\'open\');window.app.navigate(\'settings\')">系统与模型设置</button>',
    '<button class="btn btn-danger btn-sm" style="justify-content:flex-start;" onclick="document.getElementById(\'user-menu-popover\').classList.remove(\'open\');window.app.logout()">退出登录</button>',
    '</div>'
  ].join('');
  pop.classList.add('open');
}

async function promptChangePassword() {
  const res = await window.v4Form('修改登录密码', [['oldPassword', '当前密码', '', 'password'], ['newPassword', '新密码（至少 6 位）', '', 'password'], ['confirmPassword', '确认新密码', '', 'password']]);
  if (!res) return;
  if (res.newPassword !== res.confirmPassword) { toast('两次输入的新密码不一致'); return; }
  try {
    await api('/api/auth/password', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oldPassword: res.oldPassword, newPassword: res.newPassword }) });
    toast('登录密码已更新');
  } catch (err) { toast(err.message); }
}

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  v42ResetScope(); state.bootstrap = null; state.activeConversationId = null; showAuthGate('login'); toast('已安全退出登录');
}

async function promptCreateClass() {
  const res = await window.v4Form('新建班级', [['className', '班级名称（例如：初二(1)班）', ''], ['gradeName', '所属年级（例如：初二）', '']]);
  if (!res?.className?.trim()) return;
  try {
    await api('/api/classes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ className: res.className.trim(), gradeName: res.gradeName.trim() }) });
    await refreshBootstrap(); await renderCurrentView(); toast('已创建班级「' + res.className.trim() + '」');
  } catch (err) { toast(err.message); }
}

async function promptAddStudent() {
  const defaultClass = state.activeClass !== 'ALL' ? state.activeClass : ((state.bootstrap?.classes || [])[0] || '');
  const res = await window.v4Form('添加学生档案', [['realName', '学生姓名', ''], ['studentNo', '学号（可选）', ''], ['className', '所在班级', defaultClass], ['gradeName', '年级（可选）', '']]);
  if (!res?.realName?.trim() || !res?.className?.trim()) return;
  try {
    await api('/api/students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ realName: res.realName.trim(), studentNo: res.studentNo.trim(), className: res.className.trim(), gradeName: res.gradeName.trim() }) });
    await refreshBootstrap(); await renderCurrentView(); toast('已添加学生「' + res.realName.trim() + '」');
  } catch (err) { toast(err.message); }
}

async function setActiveClass(cls) {
  v42ResetScope();state.activeClass=cls;
  state.selectedStudentUid=null;
  state.commStudentUid=null;
  state.drillBucket = null;
  await refreshBootstrap();
  await renderCurrentView();
}

async function setActiveExam(examId) {
  state.activeExamId = examId;
  state.focusSubject = 'ALL';state.v43NameSearch='';state.trendFilter='ALL';v43Snapshot=null;
  state.drillBucket = null;
  await refreshBootstrap();
  await renderCurrentView();
  toast('已切换当前分析考试');
}

async function navigate(view, opts = {}) {
  document.getElementById('v43-page-tools')?.remove();
  if(view!=='class-affairs'||opts.subTab!=='leaves')window.v42LeaveProof=null;
  document.querySelectorAll('.v4-hover-card').forEach(e=>e.remove());v41Hide();
  state.view = view;
  state.subTab = opts.subTab || null;
  if (opts.studentUid) state.selectedStudentUid = opts.studentUid;
  if (opts.commStudentUid) state.commStudentUid = opts.commStudentUid;
  if (opts.commScenario) state.commScenario = opts.commScenario;
  toggleMobileMenu(false);
  document.getElementById('notif-popover')?.classList.remove('open');

  document.querySelectorAll('#nav-list .nav-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
  document.getElementById('topbar-title').textContent = VIEW_TITLES[view] || view;
  syncNavPill();
  await renderCurrentView();
}

async function toggleNotifications() {
  const pop = document.getElementById('notif-popover');
  if (!pop) return;
  if (pop.classList.contains('open')) {
    pop.classList.remove('open');
    return;
  }
  const { notifications } = await api('/api/notifications').catch(() => ({ notifications: [] }));
  pop.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <strong style="font-size:13.5px;">通知中心</strong>
      <button class="btn btn-ghost btn-sm" onclick="window.wb.markNotifRead('ALL');document.getElementById('notif-popover').classList.remove('open');">全部已读</button>
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;">
      ${notifications.slice(0, 6).map((n) => `
        <button class="inset" style="text-align:left;cursor:pointer;padding:9px 10px;${n.read ? 'opacity:0.62;' : 'border-left:3px solid var(--blue);'}" onclick="window.wb.markNotifRead('${esc(n.notif_id)}');window.app.navigate('${esc(n.view || 'dashboard')}')">
          <div style="font-weight:700;font-size:12.5px;">${esc(n.title)}</div>
          <div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">${esc(n.detail)}</div>
        </button>
      `).join('') || '<div class="inset" style="color:var(--ink-3);text-align:center;">暂无通知</div>'}
    </div>
  `;
  pop.classList.add('open');
}

async function searchRemote(q) {
  return api(`/api/search?q=${encodeURIComponent(q)}&examId=${encodeURIComponent(state.activeExamId || '')}`);
}

async function askFromCommand(q) {
  await navigate('ai-chat');
  window.extra?.askAgent?.(q);
}

function toggleMobileMenu(open){
  const side=document.getElementById('sidebar'),hadFocus=side?.contains(document.activeElement);
  side?.classList.toggle('open',!!open);
  document.getElementById('mobile-backdrop')?.classList.toggle('open',!!open);window.v46SidebarRefresh?.();
  if(innerWidth<=860){if(open)side?.querySelector('.v46-mobile-close button')?.focus();else if(hadFocus)document.querySelector('.mobile-menu-btn')?.focus()}
}

let searchTimer = null;
function onGlobalSearch(val) {
  const box = document.getElementById('global-search-results');
  const q = String(val || '').trim();
  if (!q) { if (box) box.style.display = 'none'; return; }
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    try {
      const res = await api(`/api/search?q=${encodeURIComponent(q)}&examId=${encodeURIComponent(state.activeExamId || '')}`);
      const parts = [];
      if (res.students.length) {
        parts.push(`<div style="font-size:11px;color:var(--ink-3);margin-bottom:4px;">授权学生 (${res.students.length})</div>`);
        res.students.forEach((s) => parts.push(`<button class="nav-btn" style="padding:6px 8px;font-size:12.5px;" onclick="window.app.navigate('students',{studentUid:'${esc(s.student_uid)}'})"><span>${esc(s.real_name)} · ${esc(s.class_name)}</span><span class="tabular" style="color:var(--blue);">${s.compositeRate ?? '—'}%</span></button>`));
      }
      if (res.exams.length) {
        parts.push(`<div style="font-size:11px;color:var(--ink-3);margin:6px 0 4px;">考试批次</div>`);
        res.exams.forEach((e) => parts.push(`<button class="nav-btn" style="padding:6px 8px;font-size:12.5px;" onclick="window.app.setActiveExam('${esc(e.exam_id)}')"><span>${esc(e.title)}</span><span style="color:var(--ink-3);">${esc(e.exam_date)}</span></button>`));
      }
      if (res.alerts.length) {
        parts.push(`<div style="font-size:11px;color:var(--ink-3);margin:6px 0 4px;">相关提醒</div>`);
        res.alerts.forEach((a) => parts.push(`<button class="nav-btn" style="padding:6px 8px;font-size:12px;" onclick="window.app.navigate('alerts')"><span>${esc(a.real_name)} · ${esc(a.typeLabel)}</span></button>`));
      }
      box.innerHTML = parts.length ? parts.join('') : '<div style="font-size:12px;color:var(--ink-3);padding:8px;">当前授权范围内未找到匹配结果</div>';
      box.style.display = 'block';
    } catch { /* ignore */ }
  }, 180);
}


function v4el(tag,text,cls){const x=document.createElement(tag);if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x}
function v4btn(text,fn,cls='btn btn-ghost btn-sm'){const b=v4el('button',text,cls);b.type='button';b.onclick=async()=>{try{await fn()}catch(e){toast(e.message)}};return b}
function v4card(title,desc){const c=v4el('section',undefined,'card');const h=v4el('h3',title,'section-title');c.append(h);if(desc)c.append(v4el('p',desc,'section-sub'));return c}
async function v4ChooseFile(title,accept='.pdf,.png,.jpg,.jpeg,.doc,.docx,.txt,.csv,.xlsx'){
 const [f]=await window.v42PickFiles({title,context:'选择试卷文件，确认后保存到当前考试的本地档案。',accept,maxSize:350*1024});
 if(!f)return null;try{return await window.v42ReadFile(f)}catch(e){toast(e.message);return null}
}
function v4download(f){const a=document.createElement('a');a.href=f.data;a.download=f.name;a.click()}
async function v4Papers(root, studentUid = null) {
  const c = v4card(studentUid ? '学生试卷与练习档案' : '试卷资料库（当前考试）', '试卷附件保存在服务端文件库，重开或换设备后仍可随时下载。');
  if (studentUid) {
    c.append(v4btn('上传试卷', async () => {
      const [f] = await window.v42PickFiles({ title: '上传学生试卷', context: '支持 PDF、图片、Word 等常见格式（≤ 12 MB）。', accept: v45PaperAccept, maxSize: 12 * 1024 * 1024 });
      if (!f || !state.activeExamId) return;
      const fd = new FormData();
      fd.append('file', f);
      fd.append('examId', state.activeExamId);
      fd.append('studentUid', studentUid);
      fd.append('subject', 'ALL');
      await api('/api/v45/papers', { method: 'POST', body: fd });
      await renderCurrentView();
      toast('试卷附件已上传保存');
    }, 'btn btn-primary btn-sm'));
  } else {
    c.append(v45AttachButton(state.activeExamId));
  }
  root.append(c);
  const added = state.activeExamId ? await v45RenderPaperItems(c, state.activeExamId, studentUid).catch(() => 0) : 0;
  if (!added) c.append(v4el('p', '尚未上传试卷附件。', 'section-sub'));
}

function v41Pct(n){return n==null||!Number.isFinite(Number(n))?'暂无':Number(n).toFixed(1)+'%'}
function v41Delta(n){return (n>0?'+':'')+Number(n).toFixed(1)+' 个百分点'}
function v41Status(status,score){return status==='PRESENT'?(score==null?'—':String(score)+' 分'):({ABSENT:'缺考',EXEMPT:'免考',NO_SUBMIT:'未交卷'}[status]||'未记录')}
function v41Hide(){document.getElementById('v41-tip')?.setAttribute('hidden','')}
function v41BindInspector(el,overview,points=[]){
 if(!el)return;
 el.classList.add('v41-inspect');el.tabIndex=0;el.setAttribute('aria-label',overview.title+'，聚焦查看详细分析');
 const map=new WeakMap();
 points.forEach(([node,detail])=>{if(!node)return;map.set(node,detail);node.setAttribute('data-v41-point','');node.setAttribute('tabindex','0');node.setAttribute('aria-label',detail.title+'，'+detail.rows.map(r=>r.join('：')).join('，'));node.querySelectorAll?.('title').forEach(t=>t.remove());node.removeAttribute('title')});
 function get(target){const n=target.closest?.('[data-v41-point]');return n&&el.contains(n)?map.get(n)||overview:overview}
 function show(detail,x,y){
   if(!el.isConnected)return;
   let tip=document.getElementById('v41-tip');if(!tip){tip=v4el('div',undefined,'v41-tooltip');tip.id='v41-tip';tip.setAttribute('role','tooltip');document.body.append(tip)}
   const dl=v4el('dl');detail.rows.forEach(([k,v])=>dl.append(v4el('dt',String(k)),v4el('dd',String(v))));
   tip.replaceChildren(v4el('h4',detail.title),dl);if(detail.note)tip.append(v4el('p',detail.note));tip.hidden=false;
   const rect=tip.getBoundingClientRect();let left=x+15,top=y+16;if(left+rect.width>innerWidth-10)left=x-rect.width-15;if(top+rect.height>innerHeight-10)top=y-rect.height-16;
   tip.style.left=Math.max(10,Math.min(left,innerWidth-rect.width-10))+'px';tip.style.top=Math.max(10,Math.min(top,innerHeight-rect.height-10))+'px'
 }
 function at(target){const r=target.getBoundingClientRect();show(get(target),r.right,r.top)}
 el.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')show(get(e.target),e.clientX,e.clientY)});
 let prev=null;
 el.addEventListener('pointermove',e=>{if(e.pointerType!=='mouse')return;const detail=get(e.target);if(detail!==prev){prev=detail;show(detail,e.clientX,e.clientY)}else{const tip=document.getElementById('v41-tip');if(tip?.hidden)show(detail,e.clientX,e.clientY)}});
 el.addEventListener('pointerleave',()=>{prev=null;v41Hide()});
 el.addEventListener('focusin',e=>at(e.target));el.addEventListener('focusout',e=>{if(!el.contains(e.relatedTarget))v41Hide()});
 el.addEventListener('pointerup',e=>{if(e.pointerType!=='mouse')at(e.target)});
 el.addEventListener('keydown',e=>{if(e.key==='Escape'){v41Hide();e.stopPropagation()}if((e.key==='Enter'||e.key===' ')&&e.target.classList.contains('hist-col')){e.preventDefault();e.target.click()}});
}
document.addEventListener('pointerdown',e=>{if(!e.target.closest?.('.v41-inspect'))v41Hide()},true);
window.addEventListener('scroll',v41Hide,true);window.addEventListener('resize',v41Hide);
function v41TrendDetails(container,pts,valueKey='value'){
 if(!container)return;
 const valid=pts.filter(t=>t[valueKey]!=null&&Number.isFinite(Number(t[valueKey])));
 const vals=valid.map(t=>Number(t[valueKey]));
 const high=valid.reduce((a,b)=>!a||Number(b[valueKey])>Number(a[valueKey])?b:a,null);
 const low=valid.reduce((a,b)=>!a||Number(b[valueKey])<Number(a[valueKey])?b:a,null);
 const overall={title:'历次考试趋势',rows:[['可比较考试',valid.length+' 次'],['最高',high?high.title+' '+v41Pct(high[valueKey]):'暂无'],['最低',low?low.title+' '+v41Pct(low[valueKey]):'暂无'],['首末变化',valid.length>1?v41Delta(vals.at(-1)-vals[0]):'数据不足']],note:'按平均得分率比较。试卷难度和参考人数可能不同，不能只凭曲线判断教学效果。'};
 const marks=[...container.querySelectorAll('circle.svg-dot')].map((n,i)=>{
 const p=valid[i];if(!p)return [n,overall];const prev=valid[i-1];
 return [n,{title:p.title,rows:[['平均得分率',v41Pct(p[valueKey])],['较上次',prev?v41Delta(Number(p[valueKey])-Number(prev[valueKey])):'首次可比考试'],['首末变化',valid.length>1?v41Delta(vals.at(-1)-vals[0]):'数据不足']],note:'比较的是得分率，不是学生名次。'}]});
 v41BindInspector(container,overall,marks)
}
function v41ClassInspect(root,analysis,trendPts){
 const ov=analysis.overview,dist=analysis.distribution||[],stats=analysis.subjectStats||[],boxes=analysis.boxPlots||[],heat=analysis.heatmap||[];
 const biggest=dist.some(b=>b.count>0)?dist.reduce((a,b)=>!a||b.count>a.count?b:a,null):null;
 const hist=root.querySelector('#ca-hist');v41BindInspector(hist,{title:'分数段分布分析',rows:[['实考人数',ov.presentCount+' 人'],['人数最多的分段',biggest?biggest.label+' · '+biggest.count+' 人':'暂无'],['低分率',ov.presentCount?v41Pct(ov.lowRate):'暂无'],['及格率',ov.presentCount?v41Pct(ov.passRate):'暂无']],note:'点击柱条可查看该分段学生名单；缺考不作为 0 分混入。'},[...(hist?.querySelectorAll('.hist-col')||[])].map((n,i)=>[n,{title:dist[i].label+' 分段',rows:[['人数',dist[i].count+' 人'],['所占比例',v41Pct(dist[i].ratio)],['本次实考',ov.presentCount+' 人']],note:'点击柱条查看该区间学生，便于分层辅导。'}]));
 v41TrendDetails(root.querySelector('#ca-trend'),trendPts,'val');
 const box=root.querySelector('#ca-box');const wide=boxes.reduce((a,b)=>!a||b.q3-b.q1>a.q3-a.q1?b:a,null);
 v41BindInspector(box,{title:'各科成绩集中程度',rows:[['涉及学科',boxes.length+' 门'],['中间一半成绩跨度最大',wide?wide.subject+' · '+Number(wide.q3-wide.q1).toFixed(1)+' 个百分点':'暂无']],note:'蓝框表示中间一半学生；框越长，成绩差异越大。绿线表示中间成绩。'},[...(box?.querySelectorAll('svg.v47-boxplot > g')||[])].map((n,i)=>{let b=boxes[i];return[n,{title:b.subject+' · 成绩分布',rows:[['最低 / 最高',b.raw.min+' / '+b.raw.max+' 分'],['中间一半范围',b.raw.q1+'–'+b.raw.q3+' 分'],['中间成绩',b.raw.median+' 分'],['满分',b.raw.fullScore+' 分']],note:'中间一半得分率跨度 '+Number(b.q3-b.q1).toFixed(1)+' 个百分点。'}]}));
 const radar=root.querySelector('#ca-radar');const sorted=[...stats].sort((a,b)=>b.avgRate-a.avgRate);
 v41BindInspector(radar,{title:'学科强弱对比',rows:[['平均得分率最高',sorted.length?sorted[0].subject+' '+v41Pct(sorted[0].avgRate):'暂无'],['平均得分率最低',sorted.length?sorted.at(-1).subject+' '+v41Pct(sorted.at(-1).avgRate):'暂无'],['差距',sorted.length>1?(sorted[0].avgRate-sorted.at(-1).avgRate).toFixed(1)+' 个百分点':'暂无']],note:'平均得分率较低的科目可优先检查题型掌握情况；不同试卷难度可能影响比较。'},[...(radar?.querySelectorAll('svg circle')||[])].map((n,i)=>{const s=stats[i];return[n,{title:s.subject+' · 学科表现',rows:[['平均分',s.avg+' 分'],['平均得分率',v41Pct(s.avgRate)],['及格率',v41Pct(s.passRate)],['优秀率',v41Pct(s.excellentRate)]],note:'可结合试卷和课堂作业进一步核对。'}]}));
 const heatCard=[...root.querySelectorAll('.card')].find(n=>n.querySelector('.hm-cell'));if(heatCard){
 const nodes=[...heatCard.querySelectorAll('tbody tr')].flatMap((tr,i)=>[...tr.querySelectorAll('.hm-cell')].map((n,j)=>{const r=heat[i],c=r?.cells[j];if(!c)return null;return [n,{title:r.real_name+' · '+c.subject,rows:[['班级',r.class_name],['本次成绩',v41Status(c.status,c.score)],['得分率',v41Pct(c.rate)],['综合得分率',v41Pct(r.compositeRate)]],note:c.status!=='PRESENT'?'该科未计入实考成绩。':Number(c.rate)<60?'建议结合错题检查基础知识。':'查看学生档案可进一步了解个人变化。'}]}).filter(Boolean));
 v41BindInspector(heatCard,{title:'学生学科热力图',rows:[['学生记录',heat.length+' 人'],['学科',stats.length+' 门'],['颜色含义','深绿 ≥88%，红色 <60%']],note:'悬停某个成绩格查看该生学科得分率和学习建议；点击姓名进入学生档案。'},nodes)
 }
}




/* Exam wizard: prepare metadata, attach papers, enter or import grades, then save once. */
const v45PaperAccept='.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx';
function v45PaperId(){return 'p_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,12)}
function v45Grade(v,full){const t=String(v??'').trim();if(!t||t==='—'||t==='未录入')return null;const map={缺考:'ABSENT',免考:'EXEMPT',未交卷:'NO_SUBMIT',缺席:'ABSENT',ABSENT:'ABSENT',EXEMPT:'EXEMPT',NO_SUBMIT:'NO_SUBMIT'};if(map[t.toUpperCase()]||map[t])return {status:map[t.toUpperCase()]||map[t],score:null};if(!/^\d+(?:\.\d+)?$/.test(t)||!Number.isFinite(Number(t))||Number(t)>full)throw Error('请输入 0–'+full+' 分，或缺考/免考/未交卷');return {status:'PRESENT',score:Number(t)}}
function v45GradeText(x){return x.status==='PRESENT'?String(x.score):({ABSENT:'缺考',EXEMPT:'免考',NO_SUBMIT:'未交卷'}[x.status]||'未录入')}
async function v45DownloadPaper(f) {
  window.location.href = '/api/v45/papers/' + encodeURIComponent(f.id) + '/download';
}
async function v45RenderPaperItems(container, examId, studentUid = null) {
  const qs = 'examId=' + encodeURIComponent(examId) + '&className=' + encodeURIComponent(state.activeClass) + (studentUid ? '&studentUid=' + encodeURIComponent(studentUid) : '');
  const res = await api('/api/v45/papers?' + qs);
  const arr = res.papers || [];
  arr.forEach((f) => {
    const line = v4el('div', undefined, 'v42-file-row');
    const name = v4el('span', f.name);
    name.append(v4el('small', f.subject + ' · ' + Math.max(1, Math.ceil(f.size / 1024)) + ' KB · ' + (f.classes || []).join('、')));
    line.append(name, v4btn('下载', () => v45DownloadPaper(f)));
    if (f.canRemove) {
      line.append(v4btn('移除', async () => {
        if (!confirm('确定移除此试卷附件？成绩记录不会改变。')) return;
        await api('/api/v45/papers/' + encodeURIComponent(f.id), { method: 'DELETE' });
        await renderCurrentView();
        toast('已移除试卷附件');
      }));
    }
    container.append(line);
  });
  return arr.length;
}
async function v45OpenWizard(examId=null,initialStep=0){
 let ctx;try{ctx=await api('/api/v45/intake/context'+(examId?'?examId='+encodeURIComponent(examId):''))}catch(e){toast(e.message);return}
 if(!ctx.canWrite){toast('当前账号仅可查看考试资料');return}
 const scope=[state.currentUserId,state.activeRole].join('|'),wasMulti=state.view==='class-analysis'&&state.v44Mode==='multi',existing=ctx.exam,classes=new Set(state.activeClass!=='ALL'&&ctx.classes.includes(state.activeClass)?[state.activeClass]:ctx.classes.slice(0,1)),subj=new Map(),selected=new Set(),marks=new Map(),fresh=[],papers=[];
 ctx.subjects.forEach(s=>subj.set(s.name,Number(s.full)||100));if(existing)ctx.subjects.forEach(s=>selected.add(s.name));else if(ctx.subjects.length)selected.add(subj.has(state.focusSubject)?state.focusSubject:ctx.subjects[0].name);
 const lock=new Map(ctx.scores.map(x=>[x.uid+'\u0000'+x.subject,x]));
 let title=existing?.title||'',date=existing?.exam_date||new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10),type=existing?.exam_type||'月考',step=existing?Math.min(initialStep,2):0,saving=false,search='',importNotice='';
 const d=v4el('dialog',undefined,'v41-correction v42-glass-dialog v45-wizard');d.setAttribute('aria-label',existing?'补录本次考试':'新建考试');
 const head=v4el('div',undefined,'v45-wizard-head'),steps=v4el('div',undefined,'v45-steps'),body=v4el('div',undefined,'v45-wizard-body'),foot=v4el('div',undefined,'v41-foot v45-wizard-foot'),err=v4el('p','','v41-error');err.setAttribute('role','alert');head.append(v4el('h2',existing?'补录本次考试':'新建考试'),v4el('p',existing?existing.title+' · '+existing.exam_date:'考试信息、试卷与成绩一起建档。'),steps);
 const cancel=v4btn('取消',()=>close(false),'btn btn-ghost'),back=v4btn('上一步',()=>{if(step>0){step--;render()}},'btn btn-ghost'),next=v4el('button','下一步','btn btn-primary v42-action');next.type='button';next.onclick=async()=>{if(saving)return;try{validateStep();if(step<3){step++;render()}else await save()}catch(e){err.textContent=e.message}};
 foot.append(err,cancel,back,next);d.append(head,body,foot);
 function close(force){if(saving&&!force)return;if(!force&&(marks.size||papers.length||fresh.length||(!existing&&title.trim()))&&!confirm('尚有未保存的内容，确定关闭？'))return;d.close();d.remove()}
 d.addEventListener('cancel',e=>{e.preventDefault();close(false)});
 function field(label,control){const l=v4el('label',undefined,'v41-field');l.append(v4el('span',label),control);return l}
 function input(value,placeholder='',typ='text'){const a=v4el('input',undefined,'input');a.type=typ;a.value=value;a.placeholder=placeholder;return a}
 function choose(items,val){const a=v4el('select',undefined,'select');items.forEach(x=>{const o=v4el('option',Array.isArray(x)?x[1]:x);o.value=Array.isArray(x)?x[0]:x;o.selected=o.value===val;a.append(o)});return a}
 const allRows=()=>[...ctx.roster,...fresh].filter(r=>classes.has(r.className));
 const activeSubs=()=>ctx.subjects.filter(s=>selected.has(s.name)).map(s=>({name:s.name,full:subj.get(s.name)}));
 function validateInfo(){if(!title.trim())throw Error('请填写考试名称');if(!date)throw Error('请选择考试日期');if(!classes.size)throw Error('请至少勾选一个班级');if(!selected.size)throw Error('请至少选择一门学科');for(const s of activeSubs())if(!Number.isFinite(s.full)||s.full<=0||s.full>1000)throw Error(s.name+' 的满分需大于0且不超过1000')}
 function validateGrades(){const rows=allRows(),scopeRows=new Set(rows.map(r=>r.uid)),out=[];for(const [key,raw] of marks){const [uid,subject]=key.split('\u0000');if(!scopeRows.has(uid)||!selected.has(subject)||lock.has(key))continue;try{const v=v45Grade(raw,subj.get(subject));if(v)out.push({uid,subject,...v})}catch(e){const st=rows.find(r=>r.uid===uid);throw Error(st.name+' · '+subject+'：'+e.message)}}return out}
 function validateStep(){validateInfo();if(step>=1&&papers.some(f=>!selected.has(f.subject)))throw Error('请为试卷重新选择有效学科或移除附件');if(step===2||step===3)validateGrades()}
 function info(){
  const grid=v4el('div',undefined,'v45-field-grid'),name=input(title,'例如：八年级第一次月考'),day=input(date,'','date'),kind=choose(['月考','周测','期中','期末','单元检测','摸底考','其他'],type);
  name.disabled=day.disabled=kind.disabled=!!existing;name.oninput=()=>title=name.value;day.onchange=()=>date=day.value;kind.onchange=()=>type=kind.value;grid.append(field('考试名称',name),field('考试日期',day),field('考试类型',kind));body.append(grid,v4el('h3','参考班级','section-title'));
  const cl=v4el('div',undefined,'v45-choice-grid');for(const x of ctx.classes){const l=v4el('label',undefined,'v45-choice'),check=v4el('input');check.type='checkbox';check.checked=classes.has(x);check.setAttribute('aria-label',x);check.onchange=()=>check.checked?classes.add(x):classes.delete(x);l.append(check,v4el('span',x));cl.append(l)}body.append(cl,v4el('h3','考试学科及实际满分','section-title'));
  const list=v4el('div',undefined,'v45-subject-list');for(const x of ctx.subjects){const row=v4el('div',undefined,'v45-subject-row'),l=v4el('label'),check=v4el('input');check.type='checkbox';check.checked=selected.has(x.name);check.setAttribute('aria-label','选择'+x.name);const full=input(subj.get(x.name),'满分','number');full.min=1;full.max=1000;full.step='any';full.disabled=!!existing||!check.checked;full.setAttribute('aria-label',x.name+'满分');check.onchange=()=>{check.checked?selected.add(x.name):selected.delete(x.name);full.disabled=!!existing||!check.checked};full.oninput=()=>subj.set(x.name,Number(full.value));l.append(check,v4el('span',x.name));row.append(l,full,v4el('span','分','section-sub'));list.append(row)}body.append(list,v4el('p','按每次考试实际满分计算得分率，可与其他满分不同的考试综合分析。','v42-note'))
 }
 function paperStep(){
  body.append(v4el('h3','上传本次试卷（可选）','section-title'),v4el('p','支持 PDF、图片和 Word 文档，单份最大 12MB。文件保存在服务端文件库，支持随时下载；成绩统计基于录入分数核算。','section-sub'));
  const summary=v4el('div',undefined,'v45-paper-list');
  const add=v4btn('选择试卷文件',async()=>{validateInfo();const files=await window.v42PickFiles({title:'上传试卷',context:'确认后加入本次考试，提交考试前不会保存。',accept:v45PaperAccept,maxSize:12*1024*1024,multiple:true});files.forEach(f=>{if(!papers.some(p=>p.file.name===f.name&&p.file.size===f.size)){papers.push({id:v45PaperId(),file:f,subject:activeSubs()[0].name})}});draw()},'btn btn-primary v42-action');
  function draw(){summary.replaceChildren();papers.forEach((p,i)=>{const row=v4el('div',undefined,'v42-file-row'),name=v4el('span',p.file.name);name.append(v4el('small',Math.max(1,Math.ceil(p.file.size/1024))+' KB'));const sel=choose(activeSubs().map(s=>s.name),p.subject);sel.setAttribute('aria-label',p.file.name+'学科');sel.onchange=()=>p.subject=sel.value;p.subject=sel.value;row.append(name,sel,v4btn('移除',()=>{papers.splice(i,1);draw()}));summary.append(row)});if(!papers.length)summary.append(v4el('p','未选择试卷，可跳过这一步。','section-sub'))}
  body.append(add,summary);draw();if(existing){const old=v4el('div',undefined,'inset');old.append(v4el('strong','已有试卷（不修改）'));api('/api/v45/papers?examId='+encodeURIComponent(examId)+'&className=ALL').then(r=>{if(!old.isConnected)return;(r.papers||[]).forEach(p=>old.append(v4el('p',p.name+' · '+p.subject,'section-sub')));if(!r.papers?.length)old.append(v4el('p','暂无附件','section-sub'))}).catch(()=>{});body.append(old)}
 }
 function gradeStep(){
  body.append(v4el('h3','录入成绩','section-title'),v4el('p','可以直接填分数，或上传与当前名单匹配的 CSV / XLSX。留空表示未录入；缺考、免考、未交卷请填写对应文字；0 分是有效分数。','section-sub'));
  const toolbar=v4el('div',undefined,'v43-modebar'),stats=v4el('p',undefined,'v45-note'),notice=v4el('p',importNotice,'v42-note');notice.hidden=!importNotice;
  const sr=input(search,'按姓名、学号或班级搜索');sr.setAttribute('aria-label','成绩录入搜索');const tableWrap=v4el('div',undefined,'v45-grade-table table-wrap');
  const template=v4btn('下载录入模板 CSV',()=>{const rows=[['学号','姓名','班级',...activeSubs().map(s=>s.name+'('+s.full+')')],...allRows().map(r=>[r.no,r.name,r.className,...activeSubs().map(()=>'' )])];const url=URL.createObjectURL(new Blob([window.v45CsvEncode(rows)],{type:'text/csv;charset=utf-8'})),a=v4el('a');a.href=url;a.download='班镜_'+title.replace(/[<>:"/\\|?*]/g,'_')+'_录入模板.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)},'btn btn-ghost btn-sm');
  async function importScores(){
   const [f]=await window.v42PickFiles({title:'上传本次成绩表',context:'支持 CSV 或 XLSX，含学号、姓名、班级及学科分数；先核对，再保存考试。',accept:'.csv,.xlsx',maxSize:20*1024*1024});if(!f)return;try{
    const sheets=await window.v45Spreadsheet(f),sheet=await window.v45SheetChoice(sheets);if(!sheet)return;
    const rows=sheet.rows;if(rows.length<2)throw Error('成绩表没有数据行');
    const trim=v=>String(v??'').trim(),norm=v=>trim(v).replace(/[（(][^）)]*[）)]/g,'').replace(/\s+/g,'');
    const ix=rows[0].map(norm),find=(names)=>ix.findIndex(x=>names.includes(x));
    const noIdx=find(['学号','学生学号','student_no','studentNo','考号']),nameIdx=find(['姓名','学生姓名','name','realName']),clIdx=find(['班级','class','className']);const cols=activeSubs().map(x=>({subject:x.name,full:x.full,i:ix.findIndex(s=>s===x.name||(activeSubs().length===1&&['成绩','分数','得分'].includes(s)))})).filter(x=>x.i>=0);
    if(noIdx<0&&nameIdx<0)throw Error('找不到学号或姓名列');if(!cols.length)throw Error('成绩表中没有已勾选学科的列');
    const people=[...ctx.roster,...fresh],draftFresh=[],patch=new Map(),errors=[],seen=new Set();
    for(let j=1;j<rows.length;j++){
     const row=rows[j],no=noIdx>=0?trim(row[noIdx]):'',name=nameIdx>=0?trim(row[nameIdx]):'',cl=clIdx>=0?trim(row[clIdx]):classes.size===1?[...classes][0]:'';
     let candidates=no?people.filter(r=>String(r.no)===no):people.filter(r=>r.name===name&&(!cl||r.className===cl));let st=candidates.length===1?candidates[0]:null;
     if(candidates.length>1){errors.push('第 '+(j+1)+' 行名单匹配不唯一');continue}
     if(!st){if(!no||!name||!classes.has(cl)){errors.push('第 '+(j+1)+' 行未匹配名单，请填写准确学号、姓名、所选班级');continue}st={uid:'new:'+v45PaperId(),no,name,className:cl};if(people.some(r=>r.no===no)){errors.push('第 '+(j+1)+' 行学号重复');continue}people.push(st);draftFresh.push(st)}
     if(!classes.has(st.className)||(name&&name!==st.name)||(cl&&cl!==st.className)){errors.push('第 '+(j+1)+' 行姓名或班级与名单不符');continue}
     if(seen.has(st.uid)){errors.push('第 '+(j+1)+' 行重复学生');continue}seen.add(st.uid);
     for(const col of cols){const raw=trim(row[col.i]),key=st.uid+'\u0000'+col.subject;if(!raw)continue;try{const parsed=v45Grade(raw,col.full);if(!parsed)continue;if(lock.has(key)){const old=lock.get(key);if(old.status!==parsed.status||old.score!==parsed.score)errors.push('第 '+(j+1)+' 行 '+col.subject+' 已有成绩，须走成绩修正');continue}
     patch.set(key,raw)}catch(e){errors.push('第 '+(j+1)+' 行 '+col.subject+'：'+e.message)}}
    }
    if(errors.length)throw Error('未导入任何成绩，请先核对：'+errors.slice(0,6).join('；')+(errors.length>6?'（另 '+(errors.length-6)+' 项）':''));
    const conflicts=[...patch].filter(([k,v])=>marks.has(k)&&marks.get(k)!==v).length;if(conflicts&&!confirm('成绩表有 '+conflicts+' 项与当前未保存的输入不同，是否替换这些草稿？'))return;
    fresh.push(...draftFresh);patch.forEach((v,k)=>marks.set(k,v));importNotice='已读取 '+f.name+' · '+sheet.name+'：'+patch.size+' 条成绩，新增 '+draftFresh.length+' 名学生。核对后才保存。';notice.textContent=importNotice;notice.hidden=false;draw()
   }catch(e){notice.textContent=e.message;notice.hidden=false;err.textContent=e.message}}
  const addStudent=v4btn('新增学生',async()=>{const f=await window.v4Form('新增学生',[['no','学号',''],['name','姓名',''],['className','班级',[...classes][0]||'']]);if(!f)return;const no=f.no.trim(),nm=f.name.trim(),cl=f.className.trim();if(!no||!nm||!classes.has(cl)){err.textContent='请输入姓名、学号和已选择的班级';return}if([...ctx.roster,...fresh].some(x=>String(x.no)===no)){err.textContent='学号已存在';return}fresh.push({uid:'new:'+v45PaperId(),no,name:nm,className:cl});draw()},'btn btn-ghost btn-sm');
  toolbar.append(v4btn('上传成绩表',importScores,'btn btn-primary btn-sm'),template,addStudent,sr);body.append(toolbar,notice,stats,tableWrap);
  const datalist=v4el('datalist');datalist.id='v45-grade-status';['缺考','免考','未交卷'].forEach(v=>{const o=v4el('option');o.value=v;datalist.append(o)});body.append(datalist);
  function updateStats(){let valid=0,invalid=0,non=0;for(const r of allRows())for(const sub of activeSubs()){const key=r.uid+'\u0000'+sub.name;if(lock.has(key))continue;const raw=marks.get(key);try{const parsed=v45Grade(raw,sub.full);if(parsed){if(parsed.status==='PRESENT')valid++;else non++}}catch{invalid++}}stats.textContent=allRows().length+' 名学生 · 待保存实考 '+valid+' 条 · 缺考/免考等 '+non+' 条 · 待核对 '+invalid+' 条'}
  function draw(){const visible=allRows().filter(r=>!search.trim()||(r.no+' '+r.name+' '+r.className).toLowerCase().includes(search.trim().toLowerCase()));tableWrap.replaceChildren();const table=v4el('table',undefined,'data-table'),thead=v4el('thead'),h=v4el('tr');['学号','姓名','班级',...activeSubs().map(s=>s.name+'（'+s.full+'）')].forEach(t=>h.append(v4el('th',t)));thead.append(h);table.append(thead);const tb=v4el('tbody');for(const r of visible){const tr=v4el('tr');tr.append(v4el('td',r.no),v4el('td',r.name+(r.uid.startsWith('new:')?'（新增）':'')),v4el('td',r.className));for(const sub of activeSubs()){const key=r.uid+'\u0000'+sub.name,td=v4el('td');if(lock.has(key)){const old=lock.get(key);td.append(v4el('span',v45GradeText(old),'pill pill-muted'));td.title='已有成绩；如需变更，请提交成绩修正'}else{const i=input(marks.get(key)||'','未录入');i.setAttribute('list','v45-grade-status');i.setAttribute('aria-label',r.name+' '+sub.name);i.inputMode='text';i.oninput=()=>{marks.set(key,i.value);try{v45Grade(i.value,sub.full);i.removeAttribute('aria-invalid')}catch{i.setAttribute('aria-invalid','true')}updateStats()};td.append(i)}tr.append(td)}tb.append(tr)}table.append(tb);tableWrap.append(table);if(!visible.length)tableWrap.append(v4el('p','暂无符合条件的学生，可新增学生或导入成绩表。','section-sub'));updateStats()}
  sr.oninput=()=>{search=sr.value;draw()};draw()
 }
 function review(){const records=validateGrades(),refs=activeSubs();body.append(v4el('h3','核对后保存','section-title'));const rows=[['考试',title+' · '+date],['班级',[...classes].join('、')],['学科',refs.map(s=>s.name+' '+s.full+'分').join('、')],['试卷',papers.length+' 份'],['新增实考成绩',records.filter(x=>x.status==='PRESENT').length+' 条'],['缺考、免考等',records.filter(x=>x.status!=='PRESENT').length+' 条'],['新增学生',fresh.filter(r=>classes.has(r.className)).length+' 名']];
  body.append(v43MakeTable(['项目','本次保存'],rows),v4el('p','未填写成绩保持未录入；已有成绩保持原样，修改须凭证明申请。保存后即可进入单次考试或自行选择多场综合分析。','v42-note'))
 }
 async function save(){
  if(scope!==[state.currentUserId,state.activeRole].join('|'))throw Error('身份已变化，请重新打开考试录入');
  validateInfo();const scores=validateGrades(),created=[];saving=true;next.disabled=cancel.disabled=back.disabled=true;next.textContent='正在保存…';let result;
  try {
    result = await api('/api/v45/intake/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId, title, date, type, classes: [...classes], subjects: activeSubs(), newStudents: fresh.filter((r) => classes.has(r.className)), scores })
    });
    let uploadedPapers = 0;
    for (const p of papers) {
      if (!selected.has(p.subject)) continue;
      const fd = new FormData();
      fd.append('file', p.file);
      fd.append('examId', result.exam.exam_id);
      fd.append('subject', p.subject);
      fd.append('classes', JSON.stringify([...classes]));
      await api('/api/v45/papers', { method: 'POST', body: fd });
      uploadedPapers++;
    }
    result.paperCount = uploadedPapers;
  } catch (e) {
    saving = false; cancel.disabled = next.disabled = false; back.disabled = step === 0; next.textContent = '保存并分析'; throw e;
  }
  saving=false;close(true);state.activeExamId=result.exam.exam_id;if(!wasMulti){state.activeClass=classes.size===1?[...classes][0]:'ALL';state.focusSubject='ALL';state.v44Mode='single';if(!existing)state.v44ExamIds=null;}await refreshBootstrap();await navigate('class-analysis');toast('已保存 '+result.scoreCount+' 条成绩和 '+result.paperCount+' 份试卷')
 }
 function render(){err.textContent='';body.replaceChildren();steps.replaceChildren();['考试信息','上传试卷','成绩录入','确认保存'].forEach((t,i)=>{const b=v4el('span',(i+1)+' '+t,'v45-step');b.dataset.state=i===step?'active':i<step?'done':'next';steps.append(b)});back.disabled=step===0;next.textContent=step===3?'保存并分析':'下一步';if(step===0)info();else if(step===1)paperStep();else if(step===2)gradeStep();else review();body.scrollTop=0}
 document.body.append(d);render();d.showModal()
}
function v45ExamHero(root){
 const c=v4el('section',undefined,'v45-exam-hero v43-masthead'),intro=v4el('div');intro.append(v4el('p','成绩管理 / 考试建档','v43-eyebrow'),v4el('h2','考试资料与成绩','v43-title'),v4el('p','先建考试，再上传试卷、录入成绩。之后可在班级分析里勾选要比较的考试。','v43-context'));
 const tools=v4el('div',undefined,'v43-toolbar');tools.append(v4btn('＋ 新建考试',()=>v45OpenWizard(),'btn btn-primary v42-action'));if(state.activeExamId)tools.append(v4btn('补录本次考试',()=>v45OpenWizard(state.activeExamId),'btn btn-ghost v42-action'));tools.append(v4btn('选择考试分析',async()=>{state.v44Mode='multi';v44Reconcile();await navigate('class-analysis');v44OpenPicker()},'btn btn-ghost v42-action'));c.append(intro,tools);root.prepend(c)
}
function v45AttachButton(examId){return v4btn('上传试卷',()=>v45OpenWizard(examId,1),'btn btn-primary btn-sm')}


async function v4Scores(root){
 const bar=v4card('成绩修正中心','点击下方成绩表中的分数，提交修正申请。管理员审核前成绩不会变化。');
 const toolbar=v4el('div',undefined,'v41-score-toolbar'),sel=v4el('select',undefined,'select');sel.setAttribute('aria-label','选择考试');
 state.bootstrap.exams.forEach(x=>{let opt=v4el('option',x.title);opt.value=x.exam_id;opt.selected=x.exam_id===state.activeExamId;sel.append(opt)});sel.onchange=()=>setActiveExam(sel.value);
 const res=await api('/api/v4/corrections'),items=(res.items||[]).filter(x=>x.examId===state.activeExamId&&(state.activeClass==='ALL'||x.className===state.activeClass)),admin=state.bootstrap.currentUser.role_code==='school_admin';
 const summary=v4el('span',items.filter(x=>x.decision==='PENDING').length+' 项待审核 · '+(admin?'管理员审核模式':'我的修正申请'),'section-sub');toolbar.append(sel,summary);bar.append(toolbar);
 const filters=v4el('div',undefined,'v41-score-toolbar'),filter=v4el('select',undefined,'select');filter.setAttribute('aria-label','筛选修正申请');[['ALL','全部状态'],['PENDING','待审核'],['APPROVED','已批准'],['REJECTED','已驳回']].forEach(([k,v])=>{const o=v4el('option',v);o.value=k;filter.append(o)});filters.append(v4el('span','申请记录 · '+items.length+' 条','section-title'),filter);bar.append(filters);
 const list=v4el('div',undefined,'v41-correction-list');bar.append(list);
 function draw(){list.replaceChildren();const visible=items.filter(x=>filter.value==='ALL'||x.decision===filter.value);
 if(!visible.length){list.append(v4el('p','暂无符合条件的申请。点击成绩表里的分数即可发起修正。','section-sub'));return}
 visible.forEach(x=>{
 const r=v4el('article',undefined,'v41-ticket'),head=v4el('div',undefined,'v41-ticket-head'),label=v4el('strong',(x.studentName||x.studentUid)+' · '+x.subject);
 const status=v4el('span',({PENDING:'待审核',APPROVED:'已批准',REJECTED:'已驳回'}[x.decision]||x.decision),'v41-status');status.dataset.state=x.decision;head.append(label,status);
 const exam=state.bootstrap.exams.find(e=>e.exam_id===x.examId),created=new Date(x.createdAt);
 const meta=v4el('span',(x.className?x.className+' · ':'')+(exam?.title||'已归档考试')+' · '+(Number.isNaN(created.valueOf())?'':created.toLocaleString('zh-CN')),'v41-ticket-meta');
 const vals=v4el('div',undefined,'v41-ticket-values');vals.append(v4el('span','原成绩'),v4el('strong',v41Status(x.oldStatus,x.oldScore)),v4el('span','→ 申请修正为'),v4el('strong',v41Status(x.status,x.score)));
 const actions=v4el('div',undefined,'v41-ticket-actions');actions.append(v4el('span','证明：'+(x.proof?.name||'无'),'v41-ticket-meta'));if(x.proof)actions.append(v4btn('查看证明',()=>{window.location.href='/api/v4/corrections/'+encodeURIComponent(x.id)+'/proof'}));
 if(x.decision==='PENDING'&&admin)for(const [decision,title] of [['APPROVED','批准修正'],['REJECTED','驳回']])actions.append(v4btn(title,async()=>{if(!window.confirm(decision==='APPROVED'?'批准后将应用新成绩，确定批准？':'确定驳回本申请？原成绩不变。'))return;await api('/api/v4/corrections/'+x.id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})});await refreshBootstrap();await renderCurrentView();toast(decision==='APPROVED'?'修正已生效':'已驳回申请')},decision==='APPROVED'?'btn btn-primary btn-sm':'btn btn-ghost btn-sm'));
 r.append(head,meta,vals,v4el('p','原因：'+x.reason,'section-sub'),actions);list.append(r)
 })}
 filter.onchange=draw;draw();root.prepend(bar);await v4Papers(root)
}


let v43Snapshot=null;
const v43Fmt=(v,dec=1)=>v==null||v===''||!Number.isFinite(Number(v))?'暂无':Number(v).toFixed(dec);
const v43Value=v=>v==null||v===''?'—':v;
const v43File=(title,ext)=>String(title||'成绩分析').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,90)+'.'+ext;
function v43ScopeKey(){return [state.currentUserId,state.activeRole,state.activeClass,state.activeExamId,state.focusSubject,state.trendFilter,state.v44Mode,...(state.v44Mode==='multi'?(state.v44ExamIds||[]):[])].join('|')}
function v43Rows(d,detailMode){
 const a=d.analysis,o=a.overview,focus=d.subject,stats=(a.subjectStats||[]).filter(x=>focus==='ALL'||x.subject===focus);
 const summary=[['考试',a.exam.title],['班级范围',d.scope],['学科范围',focus==='ALL'?'全科综合':focus],['实考人数',o.presentCount],['缺考 / 免考'+(focus==='ALL'?'（人次）':'（人）'),o.absentCount],['平均分',o.presentCount?o.avg:'暂无'],['平均得分率 (%)',o.presentCount?o.avgRate:'暂无'],['及格率 (%)',o.presentCount?o.passRate:'暂无'],['优秀率 (%)',o.presentCount?o.excellentRate:'暂无'],['低分率 (%)',o.presentCount?o.lowRate:'暂无'],['阶段目标达成率 (%)',o.presentCount?o.targetAchievedRate:'暂无']];
 if(Number.isFinite(a.eligibleStudentCount)){const i=summary.findIndex(r=>r[0]==='实考人数');summary.splice(i+1,0,['本次参与班级在册人数',a.eligibleStudentCount],focus==='ALL'?['无有效综合成绩人数',Math.max(0,a.eligibleStudentCount-o.presentCount)]:['未录入该科成绩人数',Math.max(0,a.eligibleStudentCount-o.presentCount-o.absentCount)])}
 const trend=(a.examTrends||[]).map(t=>{const v=focus==='ALL'?(t.hasData===false?null:t.avgRate):t.subjects?.[focus]?.avgRate;return [t.title,t.exam_date||'',v==null?'暂无':v]}).filter(row=>row[2]!=='暂无');
 const spread=(a.distribution||[]).map(v=>[v.label,v.count,o.presentCount?v.ratio:'暂无']);
 const subj=stats.map(x=>[x.subject,x.rule.fullScore,x.presentCount,x.absentCount,x.presentCount?x.avg:'暂无',x.presentCount?x.avgRate:'暂无',x.presentCount?x.passRate:'暂无',x.presentCount?x.excellentRate:'暂无',x.presentCount?x.lowRate:'暂无']);
 const kps=stats.flatMap(x=>(x.knowledgePoints||[]).map(k=>[x.subject,k.knowledgePoint,k.questionNo??'',k.lossRate,k.weakStudents])).sort((a,b)=>Number(b[3])-Number(a[3]));
 const reps={...(a.structuredReport||{})};
 if(focus!=='ALL'){
 const cur=trend.findIndex(r=>r[0]===a.exam.title),prev=cur>0?trend[cur-1]:null;
 reps.trends=cur>0?('与「'+prev[0]+'」相比，'+focus+'平均得分率变化 '+v41Delta(Number(trend[cur][2])-Number(prev[2]))+'。'):'当前没有可直接比较的前次'+focus+'成绩。';
 const weak=kps[0];reps.phenomena=weak?'本次'+focus+'「'+weak[1]+'」失分率 '+v43Fmt(weak[3])+'%，需结合试卷核实。':'当前没有可用于定位具体题型的有效小题数据。';
 reps.suggestions=weak?'建议围绕「'+weak[1]+'」组织错题复盘、同类变式练习与复测。':'建议结合本次试卷失分分布，优先复盘基础题和常错题，再安排复测。';
 }
 if(d.mode==='single')reps.trends='仅分析所选考试，不纳入其他考次。';
 if(!o.presentCount){reps.facts='当前班级和学科在本次考试中没有有效实考成绩，平均分、各类比例暂不计算。';reps.trends='本次无有效成绩，不判断跨考变化。';reps.phenomena='请先核实参考情况，以及缺考、免考与成绩漏录记录。';reps.suggestions='核对考试与班级对应关系，补齐可核实的成绩记录后再分析。';}
 const paragraphs=[['本次成绩',reps.facts],['变化趋势',reps.trends],['需要关注',reps.phenomena],['教学建议',reps.suggestions],['分析限制',reps.limitations]].filter(x=>x[1]);
 const subjects=stats.map(x=>x.subject),students=(a.heatmap||[]).filter(r=>d.filter==='UP'?r.deltaPrev>0:d.filter==='DOWN'?r.deltaPrev<0:true).filter(r=>!d.nameSearch||(r.real_name+' '+r.class_name).toLowerCase().includes(d.nameSearch));
 const studentRows=students.map((r,i)=>[detailMode==='name'?r.real_name:'学生 '+String(i+1).padStart(2,'0'),r.class_name,...(focus==='ALL'?[r.compositeRate??'暂无']:[]),...subjects.map(sub=>{const c=r.cells.find(c=>c.subject===sub);return c?.status==='PRESENT'?c.score:v41Status(c?.status,null)})]);
 return {summary,trend,spread,subj,kps,paragraphs,studentRows,studentHeaders:['学生','班级',...(focus==='ALL'?['综合得分率 (%)']:[]),...subjects]};
}
function v43Dataset(d,opts){
 if(d.mode==='multi')return v44Dataset(d,opts);
 const v=v43Rows(d,opts.detailMode),sections=[];
 const add=(id,title,headers,rows,note='')=>{if(opts.ids.includes(id))sections.push({id,title,headers,rows,note})};
 add('overview','成绩概览',['统计项目','数值'],v.summary,'实考成绩才计入统计，不将缺考或免考当作0分。');
 add('spread','分数段分布',['区间','人数','比例 (%)'],v.spread);
 add('trend','本次考试得分率',['考试名称','考试日期','平均得分率 (%)'],v.trend,'仅使用当前选择的一次考试。');
 add('subject','学科表现',['学科','满分','实考人数','缺考 / 免考','平均分','平均得分率 (%)','及格率 (%)','优秀率 (%)','低分率 (%)'],v.subj);
 add('knowledge','常见失分知识点',['学科','知识点','题号','失分率 (%)','低于70%人数'],v.kps,'仅使用已录入的小题数据。没有明细就不推断知识点。');
 add('report','教学分析与改进建议',['内容','分析'],v.paragraphs);
 if(opts.detailMode!=='none')add('students','学生明细（'+(opts.detailMode==='name'?'实名 · 校内使用':'脱敏序号 · 校内使用')+'）',v.studentHeaders,v.studentRows,'学生名单筛选：'+d.filterLabel+'。班级统计不随名单筛选变化。');
 return {title:opts.title.trim()||d.analysis.exam.title+'成绩分析',subtitle:d.scope+' · '+(d.subject==='ALL'?'全科综合':d.subject)+' · '+d.analysis.exam.title,sections,rows:v,detailMode:opts.detailMode,filterLabel:d.filterLabel+(d.nameSearch&&opts.detailMode!=='none'?' · 搜索：'+d.nameSearch:''),created:new Date().toLocaleString('zh-CN')};
}
const v43Xml=x=>String(x??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
function v43Zip(files){
 const enc=new TextEncoder(),chunks=[],central=[];let offset=0,cs=0;
 const tab=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;tab[n]=c>>>0}
 const crc=bytes=>{let c=0xffffffff;for(const b of bytes)c=tab[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0};
 for(const [name,content] of Object.entries(files)){
  const n=enc.encode(name),b=typeof content==='string'?enc.encode(content):content,z=crc(b),l=new Uint8Array(30),ld=new DataView(l.buffer);
  ld.setUint32(0,0x04034b50,true);ld.setUint16(4,20,true);ld.setUint16(6,0x800,true);ld.setUint16(12,0x21,true);ld.setUint32(14,z,true);ld.setUint32(18,b.length,true);ld.setUint32(22,b.length,true);ld.setUint16(26,n.length,true);
  const h=new Uint8Array(46),hd=new DataView(h.buffer);hd.setUint32(0,0x02014b50,true);hd.setUint16(4,20,true);hd.setUint16(6,20,true);hd.setUint16(8,0x800,true);hd.setUint16(14,0x21,true);hd.setUint32(16,z,true);hd.setUint32(20,b.length,true);hd.setUint32(24,b.length,true);hd.setUint16(28,n.length,true);hd.setUint32(42,offset,true);
  chunks.push(l,n,b);central.push(h,n);offset+=l.length+n.length+b.length;cs+=h.length+n.length
 }
 const end=new Uint8Array(22),ed=new DataView(end.buffer),count=Object.keys(files).length;ed.setUint32(0,0x06054b50,true);ed.setUint16(8,count,true);ed.setUint16(10,count,true);ed.setUint32(12,cs,true);ed.setUint32(16,offset,true);
 return [...chunks,...central,end]
}
function v43Xlsx(payload){
 const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main',rels='http://schemas.openxmlformats.org/package/2006/relationships',office='http://schemas.openxmlformats.org/officeDocument/2006/relationships',decl='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',items=[{id:'meta',title:'导出说明',headers:['项目','内容'],rows:[['报告名称',payload.title],['统计范围',payload.subtitle],['生成时间',payload.created],['学生名单范围',payload.filterLabel],['隐私范围',payload.detailMode==='none'?'仅汇总':payload.detailMode==='anonymous'?'匿名明细':'实名校内明细']]},...payload.sections];
 const files={};
 files['[Content_Types].xml']=decl+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+items.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>';
 files['_rels/.rels']=decl+'<Relationships xmlns="'+rels+'"><Relationship Id="rId1" Type="'+office+'/officeDocument" Target="xl/workbook.xml"/></Relationships>';
 const sheetNames=['成绩概览','分数段','历次趋势','学科表现','失分知识点','教学建议','学生明细'];
 const titleMap={meta:'导出说明',overview:sheetNames[0],spread:sheetNames[1],trend:sheetNames[2],subject:sheetNames[3],knowledge:sheetNames[4],report:sheetNames[5],students:sheetNames[6]};
 files['xl/workbook.xml']=decl+'<workbook xmlns="'+ns+'" xmlns:r="'+office+'"><sheets>'+items.map((x,i)=>'<sheet name="'+v43Xml(titleMap[x.id])+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>';
 files['xl/_rels/workbook.xml.rels']=decl+'<Relationships xmlns="'+rels+'">'+items.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+office+'/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join('')+'</Relationships>';
 const col=i=>{let s='';for(let x=i+1;x;x=Math.floor((x-1)/26))s=String.fromCharCode(65+(x-1)%26)+s;return s};
 items.forEach((sec,i)=>{const rows=[sec.headers,...sec.rows];const cells=rows.map((r,j)=>'<row r="'+(j+1)+'">'+r.map((v,k)=>typeof v==='number'&&Number.isFinite(v)?'<c r="'+col(k)+(j+1)+'"><v>'+v+'</v></c>':'<c r="'+col(k)+(j+1)+'" t="inlineStr"><is><t xml:space="preserve">'+v43Xml(v)+'</t></is></c>').join('')+'</row>').join('');
 files['xl/worksheets/sheet'+(i+1)+'.xml']=decl+'<worksheet xmlns="'+ns+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+sec.headers.map((_,k)=>'<col min="'+(k+1)+'" max="'+(k+1)+'" width="'+(sec.id==='report'&&k===1?95:k===0?28:20)+'" customWidth="1"/>').join('')+'</cols><sheetData>'+cells+'</sheetData><autoFilter ref="A1:'+col(sec.headers.length-1)+Math.max(1,rows.length)+'"/></worksheet>'
 });
 return v43Zip(files)
}
function v43Docx(payload){
 const decl='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',w='http://schemas.openxmlformats.org/wordprocessingml/2006/main',rels='http://schemas.openxmlformats.org/package/2006/relationships',o='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const p=(v,sz=22,bold=false)=>'<w:p><w:pPr><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="微软雅黑"/><w:sz w:val="'+sz+'"/>'+(bold?'<w:b/>':'')+'</w:rPr><w:t xml:space="preserve">'+v43Xml(v)+'</w:t></w:r></w:p>';
 const tbl=sec=>{const size=Math.floor(9200/Math.max(sec.headers.length,1)),rows=[sec.headers,...sec.rows];return '<w:tbl><w:tblPr><w:tblW w:w="9200" w:type="dxa"/><w:tblBorders>'+['top','left','bottom','right','insideH','insideV'].map(k=>'<w:'+k+' w:val="single" w:sz="4" w:color="D7E5EF"/>').join('')+'</w:tblBorders></w:tblPr><w:tblGrid>'+sec.headers.map(()=>'<w:gridCol w:w="'+size+'"/>').join('')+'</w:tblGrid>'+rows.map((r,i)=>'<w:tr>'+r.map(v=>'<w:tc><w:tcPr><w:tcW w:w="'+size+'" w:type="dxa"/>'+(i===0?'<w:shd w:fill="DEEBF8"/>':'')+'</w:tcPr>'+p(v,20,i===0)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>'};
 let body=p(payload.title,34,true)+p(payload.subtitle,22)+p('生成时间 '+payload.created,20);
 payload.sections.forEach(sec=>{body+=p(sec.title,27,true);body+=sec.rows.length?(sec.id==='report'?sec.rows.map(r=>p(r[0]+'：'+r[1],22)).join(''):tbl(sec)):p('当前无可用数据。');if(sec.note)body+=p(sec.note,19)});
 body+=p('本报告根据当前授权范围内的数据生成，仅供教师教学参考。',19);
 return v43Zip({'[Content_Types].xml':decl+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>','_rels/.rels':decl+'<Relationships xmlns="'+rels+'"><Relationship Id="rId1" Type="'+o+'/officeDocument" Target="word/document.xml"/></Relationships>','word/document.xml':decl+'<w:document xmlns:w="'+w+'"><w:body>'+body+'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr></w:body></w:document>'})
}
function v43ReportHtml(payload){
 const h=v43Xml,css='*{box-sizing:border-box}body{margin:0;background:#eef4f8;color:#19334a;font:14px/1.65 "Microsoft YaHei",system-ui,sans-serif}.page{max-width:920px;margin:32px auto;background:#fff;border-radius:20px;box-shadow:0 16px 50px #26496517;padding:36px}header{border-bottom:2px solid #cfe1ef;padding-bottom:18px;margin-bottom:20px}h1{font-size:28px;margin:8px 0}h2{font-size:19px;margin:0 0 12px}section{margin:22px 0;padding:18px;border:1px solid #dce7ee;border-radius:14px;break-inside:avoid}.sub{color:#50718a;font-size:12px}table{width:100%;border-collapse:collapse;font-size:12px;table-layout:auto}th,td{padding:8px;border-bottom:1px solid #e5edf3;text-align:left;overflow-wrap:anywhere}th{background:#eaf3fa;color:#294963}tbody tr:nth-child(even){background:#f8fbfd}.barrow{display:grid;grid-template-columns:minmax(100px,1.2fr) 3fr 64px;align-items:center;gap:10px;margin:7px 0}.bar{height:14px;border-radius:8px;background:#e8f2f7;overflow:hidden}.bar i{display:block;background:#4f9de2;height:100%;border-radius:8px}.pie-wrap{display:flex;align-items:center;gap:18px;margin:10px 0}.pie{width:110px;height:110px;display:grid;place-items:center;border-radius:50%;background:conic-gradient(#188e7c 0 var(--p),#dc6b67 var(--p) 100%);position:relative}.pie b{border-radius:50%;width:72px;height:72px;background:white;display:grid;place-items:center;color:#188e7c;font-size:20px}svg{max-width:100%;height:auto}.print{padding:9px 15px;background:#1e62c8;color:#fff;border:0;border-radius:8px;cursor:pointer}footer{font-size:12px;color:#50718a}@media(max-width:650px){.page{margin:0;padding:15px;border-radius:0}section{padding:12px;overflow:auto}table{font-size:11px}}@media print{body{background:#fff}.page{box-shadow:none;margin:0;max-width:none;padding:0}.print{display:none}section{border:1px solid #ddd;break-inside:auto}h2{break-after:avoid}tr{break-inside:avoid}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}@page{margin:13mm}}';
 const table=sec=>sec.rows.length?'<table><thead><tr>'+sec.headers.map(v=>'<th>'+h(v)+'</th>').join('')+'</tr></thead><tbody>'+sec.rows.map(r=>'<tr>'+r.map(v=>'<td>'+h(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>':'<p class="sub">当前无可用数据。</p>';
 function chart(sec){
  if(sec.id==='overview'){const row=sec.rows.find(r=>r[0]==='及格率 (%)');const pass=Number(row?.[1]);if(!Number.isFinite(pass))return '';const n=Math.max(0,Math.min(100,pass));return '<div class="pie-wrap"><div class="pie" style="--p:'+n+'%"><b>'+n.toFixed(1)+'%</b></div><div><strong>本次及格率</strong><br><span class="sub">及格 '+n.toFixed(1)+'% · 未及格 '+(100-n).toFixed(1)+'%</span></div></div>'}
  if(sec.id==='spread'||sec.id==='subject'){const rows=sec.id==='spread'?sec.rows.map(r=>[r[0],r[2]]):sec.rows.map(r=>[r[0],r[5]]);return '<div>'+rows.filter(r=>Number.isFinite(Number(r[1]))).map(([k,v])=>'<div class="barrow"><span>'+h(k)+'</span><span class="bar"><i style="width:'+Math.max(0,Math.min(100,Number(v)))+'%"></i></span><b>'+Number(v).toFixed(1)+'%</b></div>').join('')+'</div>'}
  if(sec.id==='trend'&&sec.rows.some(r=>r[2]!=null&&r[2]!==''&&Number.isFinite(Number(r[2])))){const rows=sec.rows.filter(r=>r[2]!=null&&r[2]!==''&&Number.isFinite(Number(r[2]))), W=680,H=185,vals=rows.map(r=>Number(r[2])),xs=i=>rows.length===1?W/2:45+i*(W-90)/(rows.length-1),ys=n=>H-35-n*(H-55)/100;return '<figure style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+W+' '+H+'" aria-label="历次考试得分率走势">'+[0,25,50,75,100].map(n=>'<line x1="45" y1="'+ys(n)+'" x2="'+(W-45)+'" y2="'+ys(n)+'" stroke="#e0edf4"/><text x="39" y="'+(ys(n)+4)+'" text-anchor="end" font-size="10" fill="#52728a">'+n+'%</text>').join('')+'<polyline points="'+vals.map((v,i)=>xs(i)+','+ys(v)).join(' ')+'" fill="none" stroke="#226bc4" stroke-width="3"/>'+vals.map((v,i)=>'<circle cx="'+xs(i)+'" cy="'+ys(v)+'" r="4" fill="#226bc4"/><text x="'+xs(i)+'" y="'+(ys(v)-9)+'" font-size="11" fill="#19334a" text-anchor="middle">'+v+'%</text>').join('')+'</svg><figcaption class="sub">横轴按考试时间排列，详细名称见下表。</figcaption></figure>'}
  return ''
 }
 return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+h(payload.title)+'</title><style>'+css+'</style></head><body><main class="page"><header><div class="sub">班镜 ClassLens · 成绩分析报告</div><h1>'+h(payload.title)+'</h1><p>'+h(payload.subtitle)+'</p><p class="sub">生成时间 '+h(payload.created)+' · '+(payload.detailMode==='none'?'班级汇总（不含学生姓名）':'含校内学生明细')+'</p><button class="print" onclick="window.print()">打印 / 保存为 PDF</button></header>'+payload.sections.map(sec=>'<section><h2>'+h(sec.title)+'</h2>'+chart(sec)+(sec.id==='report'?sec.rows.map(r=>'<p><b>'+h(r[0])+'：</b>'+h(r[1])+'</p>').join(''):table(sec))+(sec.note?'<p class="sub">'+h(sec.note)+'</p>':'')+'</section>').join('')+'<footer>数据依据：当前所选班级、学科、考试和授权范围。学生明细仅供校内授权教师使用，不应随意传播。</footer></main></body></html>'
}
function v43Csv(payload){
 const quote=v=>{let s=String(v??'');if(typeof v!=='number'&&/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};
 return '\uFEFF'+[[payload.title],[payload.subtitle],[payload.created],...payload.sections.flatMap(sec=>[[''],[sec.title],sec.headers,...sec.rows,...(sec.note?[[sec.note]]:[])])].map(row=>row.map(quote).join(',')).join('\r\n')
}
function v43Download(payload,format){
 const name=payload.title;let blob,ext;
 if(format==='xlsx'){blob=new Blob(v43Xlsx(payload),{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});ext='xlsx'}
 else if(format==='docx'){blob=new Blob(v43Docx(payload),{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});ext='docx'}
 else if(format==='csv'){blob=new Blob([v43Csv(payload)],{type:'text/csv;charset=utf-8'});ext='csv'}
 else{blob=new Blob([v43ReportHtml(payload)],{type:'text/html;charset=utf-8'});ext='html'}
 const url=URL.createObjectURL(blob);if(format==='pdf'){const win=window.open(url,'_blank');if(win){try{win.opener=null}catch{}setTimeout(()=>URL.revokeObjectURL(url),120000);return '已打开打印预览，可选择保存为 PDF。'}}
 const a=document.createElement('a');a.href=url;a.download=v43File(name,ext);document.body.append(a);a.click();setTimeout(()=>{URL.revokeObjectURL(url);a.remove()},1500);return '已导出 '+ext.toUpperCase()+' 文件'
}
function v43OpenExport(){
 const data=v43Snapshot;if(!data||data.key!==v43ScopeKey()){toast('请先完成当前范围的成绩分析');return}
 const d=v4el('dialog',undefined,'v41-correction v42-glass-dialog v43-export');d.setAttribute('aria-label','导出成绩分析');
 const head=v4el('div',undefined,'v41-head');head.append(v4el('h2','导出成绩分析'),v4el('p',data.analysis.exam.title+' · '+data.scope+' · '+(data.subject==='ALL'?'全科综合':data.subject)));
 const formats=[['html','图文报告','内含图表，可独立打开'],['xlsx','Excel 工作簿','分工作表统计，可继续编辑'],['docx','Word 报告','可编辑的正文与数据表'],['pdf','打印 / PDF','浏览器预览后保存为 PDF'],['csv','CSV 数据','适合二次汇总分析']];
 const opts={format:'html',ids:['overview','spread','trend','subject','knowledge','report'],detailMode:'none',title:data.mode==='multi'?data.multi.examRows.length+'次考试综合成绩分析':data.analysis.exam.title+'成绩分析'};
 const title=v4el('input',undefined,'input');title.value=opts.title;title.setAttribute('aria-label','报告名称');
 const formatGrid=v4el('div',undefined,'v43-format-grid');
 let buttons=[];formats.forEach(([k,label,desc])=>{const b=v4el('button',undefined,'v43-format v42-action');b.type='button';b.setAttribute('aria-pressed',k===opts.format?'true':'false');b.append(v4el('strong',label),v4el('small',desc));b.onclick=()=>{opts.format=k;buttons.forEach(([id,el])=>el.setAttribute('aria-pressed',id===k?'true':'false'));update()};buttons.push([k,b]);formatGrid.append(b)});
 const choices=v4el('div',undefined,'v43-checklist');const selections=[['overview',data.mode==='multi'?'综合成绩概览':'成绩概览'],['spread','分数段分布'],['trend',data.mode==='multi'?'所选考试逐次对比':'本次考试得分率'],['subject','学科表现'],['knowledge','失分知识点'],['report','教学分析与改进建议']];
 selections.forEach(([k,label])=>{const wrap=v4el('label'),box=v4el('input');box.type='checkbox';box.checked=true;box.onchange=()=>{opts.ids=box.checked?[...new Set([...opts.ids,k])]:opts.ids.filter(x=>x!==k);update()};wrap.append(box,v4el('span',label));choices.append(wrap)});
 const privacy=v4el('select',undefined,'select');privacy.setAttribute('aria-label','学生明细导出范围');[['none','仅班级汇总（默认，无学生姓名/明细）'],['anonymous','附学生明细（匿名序号）'],['name','附学生明细（实名，仅校内授权使用）']].forEach(([k,label])=>{const o=v4el('option',label);o.value=k;privacy.append(o)});
 const preview=v4el('div',undefined,'v43-preview'),warning=v4el('p',undefined,'v42-note'),footer=v4el('div',undefined,'v41-foot'),cancel=v4btn('取消',()=>{d.close();d.remove()},'btn btn-ghost'),save=v4el('button','确认导出','btn btn-primary v42-action');save.type='button';
 function current(){return v43Dataset(data,{...opts,title:title.value,ids:opts.detailMode==='none'?opts.ids:[...opts.ids,'students']})}
 function update(){opts.detailMode=privacy.value;const p=current();preview.replaceChildren(v4el('strong',p.sections.length+' 个内容模块'),v4el('p',p.sections.map(s=>s.title).join(' · ')||'尚未勾选内容'),v4el('p','学生名单：'+data.filterLabel+'；'+(opts.detailMode==='none'?'不含学生明细':p.rows.studentRows.length+' 条明细')));if(data.mode==='multi')preview.append(v4el('p','仅导出：'+data.multi.examRows.map(e=>e.title+' · '+e.date).join('、'),'section-sub'));warning.textContent=opts.detailMode==='name'?'实名成绩属于敏感信息，仅限校内授权使用。导出后请妥善保管。':'默认只导出当前授权范围的汇总数据；匿名明细仍属于校内资料。';save.disabled=!p.sections.length;save.textContent=opts.format==='pdf'?'打开打印预览':'确认导出'}
 privacy.onchange=update;title.oninput=update;footer.append(cancel,save);
 save.onclick=()=>{try{if(data.key!==v43ScopeKey()){toast('分析范围已变化，请重新打开导出');d.close();d.remove();return}const p=current();if(!p.sections.length)return;const msg=v43Download(p,opts.format);d.close();d.remove();toast(msg)}catch(e){toast('导出失败：'+e.message)}};
 d.addEventListener('cancel',e=>{e.preventDefault();d.close();d.remove()});
 function label(t,el){const l=v4el('label',undefined,'v41-field');l.append(v4el('span',t),el);return l}
 const body=v4el('div',undefined,'v43-export-body');body.append(label('报告名称',title),v4el('h3','选择导出格式','section-title'),formatGrid,v4el('h3','选择报告内容','section-title'),choices,label('学生信息范围',privacy),warning,preview);d.append(head,body,footer);document.body.append(d);update();d.showModal()
}



/* Redesigned analysis stage: one set of filters, one trend chart, readable sections. */
function v43Go(el){if(!el)return;el.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});el.classList.remove('v43-highlight');void el.offsetWidth;el.classList.add('v43-highlight')}
function v43MakeTable(headers,rows){const wrap=v4el('div',undefined,'table-wrap'),t=v4el('table',undefined,'data-table');const thead=v4el('thead'),h=v4el('tr');headers.forEach(v=>h.append(v4el('th',String(v))));thead.append(h);t.append(thead);const body=v4el('tbody');rows.forEach(r=>{const tr=v4el('tr');r.forEach(v=>{const td=v4el('td',undefined,'tabular');if(v instanceof Node)td.append(v);else td.textContent=String(v??'—');tr.append(td)});body.append(tr)});t.append(body);wrap.append(t);return wrap}
async function v4Class(root){
 const data=v43Snapshot;if(!data||data.key!==v43ScopeKey()||!data.analysis?.overview){return}
 const a=data.analysis,ov=a.overview,container=root.firstElementChild;if(!container)return;
 const filterCard=container.firstElementChild,kpis=filterCard?.nextElementSibling,filterParts=filterCard?.firstElementChild;
 const hist=root.querySelector('#ca-hist')?.closest('.card'),trend=root.querySelector('#ca-trend')?.closest('.card'),box=root.querySelector('#ca-box')?.closest('.card'),radar=root.querySelector('#ca-radar')?.closest('.card');
 if(!hist||!trend||!box||!radar||!kpis)return;
 const histGroup=hist.parentElement,boxGroup=box.parentElement;
 const reportCard=[...container.querySelectorAll('.card')].find(e=>e.querySelector('h2.section-title')?.textContent.includes('中文班级学情分析报告'));
 const heatCard=[...container.querySelectorAll('.card')].find(e=>e.querySelector('.hm-cell')||e.querySelector('h2.section-title')?.textContent.includes('学生成绩明细'));
 const mast=v4el('section',undefined,'v43-masthead'),intro=v4el('div'),eyebrow=v4el('p','成绩管理 / 数据分析','v43-eyebrow'),title=v4el('h1','班级成绩分析','v43-title'),context=v4el('p',data.scope+' · '+a.exam.title+' · '+(data.subject==='ALL'?'全科综合':data.subject),'v43-context');
 intro.append(eyebrow,title,context);const actions=v4el('div',undefined,'v43-toolbar');actions.append(v4btn('导出成绩分析',v43OpenExport,'btn btn-primary v42-action'),v4btn('重置筛选',()=>{state.focusSubject='ALL';state.trendFilter='ALL';state.showScaleConversion=false;state.v43NameSearch='';return renderCurrentView()},'btn btn-ghost v42-action'));mast.append(intro,actions,v44ModeBar());
 const filter1=v4el('div',undefined,'v43-filterbar');
 function sel(label,items,value,change){const l=v4el('label'),select=v4el('select',undefined,'select');select.setAttribute('aria-label',label);items.forEach(([k,t])=>{const o=v4el('option',t);o.value=k;o.selected=k===value;select.append(o)});select.onchange=()=>change(select.value);l.append(v4el('span',label),select);filter1.append(l);return select}
 sel('考试',v44AvailableExams().map(e=>[e.exam_id,e.title]),state.activeExamId,setActiveExam);
 sel('班级',...(function(){const c=state.bootstrap.classes||[];return [[...(c.length>1?[['ALL','全部授权班级（'+c.length+'班）']]:[]),...c.map(s=>[s,s])],state.activeClass,setActiveClass]})());
 sel('学科',[['ALL','全科综合'],...(a.subjectStats||[]).map(x=>[x.subject,x.subject])],state.focusSubject,s=>window.app.setFocusSubject(s));mast.append(filter1);
 // Keep comparison / scale controls relevant to student list close to that list.
 const jump=v4el('nav',undefined,'v43-jump');jump.setAttribute('aria-label','成绩分析章节');mast.append(jump);
 filterCard.replaceWith(mast);
 function sectionHeading(title,subtitle){const h=v4el('div',undefined,'v43-section-head');h.append(v4el('h2',title),v4el('small',subtitle));return h}
 const topHead=sectionHeading('整体成绩','按当前班级与学科统计；不把缺考计为0分');kpis.before(topHead);kpis.classList.add('v43-kpis');kpis.id='v43-overview';
 const row=v4el('div',undefined,'grid grid-2 v43-overview-charts'),piePanel=v4card('本次及格情况'),pass=Number(ov.passRate),has=ov.presentCount>0&&Number.isFinite(pass),p=Math.min(100,Math.max(0,pass));
 const pie=v4el('div',undefined,'v41-pie');if(has)pie.dataset.v48Pass=String(p);pie.style.background=has?'conic-gradient(var(--green) 0 '+p+'%,var(--danger) '+p+'% 100%)':'var(--border)';const core=v4el('div',has?v41Pct(pass):'暂无','v41-pie-core');core.append(v4el('small','及格率'));pie.append(core);
 const legend=v4el('div',undefined,'v41-pie-legend'),yes=v4btn('及格 '+(has?v41Pct(pass):'暂无'),()=>{},'btn btn-ghost btn-sm'),no=v4btn('未及格 '+(has?v41Pct(100-pass):'暂无'),()=>{},'btn btn-ghost btn-sm');yes.style.color='var(--green)';no.style.color='var(--danger)';legend.append(yes,no);piePanel.append(pie,legend,v4el('p','实考 '+ov.presentCount+' 人','section-sub'));
 const detail={title:'本次及格情况',rows:[['实考人数',ov.presentCount+' 人'],['及格率',has?v41Pct(pass):'暂无'],['未及格率',has?v41Pct(100-pass):'暂无'],['优秀率',has?v41Pct(ov.excellentRate):'暂无']],note:'缺考、免考不计入实考人数；建议结合分数段安排分层讲评。'};
 v41BindInspector(piePanel,detail,[[yes,{title:'及格情况',rows:[['及格率',has?v41Pct(pass):'暂无']],note:'按当前学科及格规则统计。'}],[no,{title:'未及格情况',rows:[['未及格率',has?v41Pct(100-pass):'暂无']],note:'优先检查基础题掌握情况。'}]]);
 row.append(piePanel,trend);kpis.after(row);
 const trendHeading=trend.querySelector('.section-title');if(trendHeading)trendHeading.textContent='历次考试成绩折线（参考）';
 const trendSub=trend.querySelector('.section-sub');if(trendSub)trendSub.textContent='历史趋势仅供教师参考；单次成绩统计和导出仍只包含当前考试。';
 const oldChart=trend.querySelector('#ca-trend'),chart=v4el('div');chart.id='v46-single-trend';oldChart.replaceWith(chart);
 v46LineChart(chart,data.historyPoints||[],{title:'历史成绩趋势',note:'显示当前及之前最多8次可比考试',defaultSeries:['meanRate']});
 row.classList.add('v46-single-grid');
 
// Preserve chart interactions and reflow cards into two balanced rows.
 histGroup.before(sectionHeading('分布与学科表现','点击分数段下钻，悬停图表查看详细解读'));histGroup.id='v43-distribution';histGroup.append(box);
 const subjectTable=v4card('学科表现一览','展示当前授权学科，点击科目可以切换统计。');const stats=a.subjectStats||[];
 subjectTable.append(v43MakeTable(['学科','实考','得分率','及格率'],stats.map(st=>[v4btn(st.subject,()=>window.app.setFocusSubject(st.subject),'btn btn-ghost btn-sm'+(st.subject===state.focusSubject?' v43-sub-active':'')),st.presentCount,st.presentCount?v41Pct(st.avgRate):'暂无',st.presentCount?v41Pct(st.passRate):'暂无'])));
 boxGroup.append(subjectTable);boxGroup.id='v43-subject';
 if(reportCard){reportCard.id='v43-report';const h=reportCard.querySelector('h2');if(h)h.textContent='学情解读与教学建议';if(data.subject!=='ALL'||!has){const para=v43Rows(data,'none').paragraphs;const nodes=reportCard.querySelectorAll('.inset');para.forEach(([label,value],i)=>{if(nodes[i]){nodes[i].replaceChildren(v4el('strong',label+'：'),document.createTextNode(value))}})}const buttons=v4el('div',undefined,'v43-modebar');buttons.append(v4btn('复制教学建议',async()=>{const text=a.structuredReport.suggestions||'';try{await navigator.clipboard.writeText(text);toast('教学建议已复制')}catch{const ta=v4el('textarea');ta.value=text;ta.setAttribute('readonly','');document.body.append(ta);ta.select();const ok=document.execCommand('copy');ta.remove();toast(ok?'教学建议已复制':'浏览器无法自动复制，请手动选择文字')}},'btn btn-ghost btn-sm'),v4btn('导出报告',v43OpenExport,'btn btn-ghost btn-sm'));reportCard.insertBefore(buttons,reportCard.children[1]||null)}
 if(heatCard){heatCard.id='v43-students';const hdr=heatCard.firstElementChild,toolbar=v4el('div',undefined,'v43-filterbar'),search=v4el('input',undefined,'input');search.placeholder='搜索学生姓名或班级';search.value=state.v43NameSearch||'';search.setAttribute('aria-label','搜索学生名单');
 const listSel=v4el('select',undefined,'select');listSel.setAttribute('aria-label','学生名单趋势');[['ALL','全部学生'],['UP','较上次进步'],['DOWN','较上次下降']].forEach(([k,v])=>{const o=v4el('option',v);o.value=k;o.selected=k===state.trendFilter;listSel.append(o)});listSel.onchange=()=>window.app.setTrendFilter(listSel.value);
 const scale=v4el('label'),check=v4el('input');check.type='checkbox';check.checked=state.showScaleConversion;check.onchange=()=>window.app.toggleScaleConversion(check.checked);scale.append(check,v4el('span','显示标准分与等级'));
 const counter=v4el('span',undefined,'v42-search-count');toolbar.append(search,scale,counter);
 const tbody=heatCard.querySelector('tbody'),rows=[...tbody.querySelectorAll('tr')],blank=v4el('p','没有匹配的学生名单','v42-empty');blank.hidden=true;
 function doFilter(){const q=search.value.trim().toLowerCase();state.v43NameSearch=search.value;data.nameSearch=q;let count=0;rows.forEach(r=>{const match=!q||([r.cells[0]?.textContent,r.cells[1]?.textContent].join(' ')).toLowerCase().includes(q);r.hidden=!match;if(match)count++});counter.textContent='显示 '+count+' / '+rows.length+' 人';blank.hidden=count!==0}
 search.oninput=doFilter;const note=v4el('p','搜索仅改变明细显示；班级统计始终使用当前考试、班级和学科的完整实考数据。','section-sub');
 hdr.after(toolbar,note);heatCard.append(blank);doFilter()
 }
 await v4Papers(root);const paper=root.lastElementChild;if(paper&&paper.querySelector('h3')?.textContent.includes('试卷资料库'))paper.id='v43-papers';
 const stops=[['概览',topHead],['分布',histGroup],['学科',boxGroup],['教学建议',reportCard],['学生明细',heatCard],['试卷',paper]];
 stops.filter(x=>x[1]).forEach(([t,e])=>{const b=v4btn(t,()=>v43Go(e),'btn btn-ghost btn-sm');jump.append(b);e.classList.add('v43-scroll-target')});
 if(!has){kpis.querySelectorAll('.kpi-val').forEach(e=>{e.textContent='暂无有效成绩';e.style.fontSize='18px'});const subs=kpis.querySelectorAll('.kpi-sub');subs.forEach((e,i)=>{if(i!==0&&i!==3)e.textContent='暂无有效实考数据'});kpis.append(v4el('p','当前考试无有效实考成绩，统计数字暂不能用于评价。','v42-note'))}
}
/* Context-aware quick tools across the workbench. */


function v46ChartSource(analysis,subject,available,{limit=8}={}){
 const current=analysis.exam,allowed=new Map(available.filter(e=>e.allow_cross_exam_compare!==false).map(e=>[e.exam_id,e]));
 const hist=(analysis.examTrends||[]).filter(t=>allowed.has(t.exam_id)&&String(t.exam_date)<=String(current.exam_date));
 const currentPoint={exam_id:current.exam_id,title:current.title,exam_date:current.exam_date,hasData:analysis.overview.presentCount>0,avgRate:analysis.overview.mode==='all'?analysis.overview.avgRate:null,passRate:analysis.overview.passRate,excellentRate:analysis.overview.excellentRate,presentCount:analysis.overview.presentCount,subjects:Object.fromEntries((analysis.subjectStats||[]).filter(s=>s.presentCount>0).map(s=>[s.subject,{avgRate:s.avgRate,passRate:s.passRate,excellentRate:s.excellentRate,presentCount:s.presentCount}]))};
 const list=current.allow_cross_exam_compare===false?[currentPoint]:[...hist.filter(t=>t.exam_id!==current.exam_id),currentPoint];
 list.sort((a,b)=>String(a.exam_date).localeCompare(String(b.exam_date))||String(a.exam_id).localeCompare(String(b.exam_id)));
 return list.slice(-limit).map(t=>{const c=subject==='ALL'?t.hasData===false?null:t:t.subjects?.[subject];return {title:t.title,date:t.exam_date,id:t.exam_id,current:t.exam_id===current.exam_id,meanRate:c?.avgRate??null,passRate:c?.passRate??null,excellentRate:c?.excellentRate??null,valid:c?.presentCount??null}})
}
function v46LineChart(container,points,{title='成绩折线趋势',note='',defaultSeries=['meanRate'],scale='focus'}={}){
 if(!container)return;
 container.replaceChildren();container.classList.add('v46-line-card');
 const fmt=n=>n==null||n===''||!Number.isFinite(Number(n))?'暂无':Number(n).toFixed(1).replace(/\.0$/,'')+'%';
 const isNum=n=>n!==null&&n!==''&&n!==undefined&&Number.isFinite(Number(n))&&Number(n)>=0&&Number(n)<=100;
 const definitions=[{key:'meanRate',title:'平均得分率',color:'var(--blue)'},{key:'passRate',title:'及格率',color:'var(--green)'},{key:'excellentRate',title:'优秀率',color:'var(--v46-chart-third,#9766c2)'}].filter(m=>points.some(p=>isNum(p[m.key])));
 const active=new Set(defaultSeries.filter(k=>definitions.some(m=>m.key===k)));if(!active.size&&definitions.length)active.add(definitions[0].key);
 let focus=scale==='focus';const bar=v4el('div',undefined,'v46-line-toolbar'),legend=v4el('div',undefined,'v46-legend'),axis=v4el('button',focus?'聚焦变化':'0–100%全景','btn btn-ghost btn-sm v42-action');axis.type='button';axis.setAttribute('aria-label','切换纵轴范围');axis.setAttribute('aria-pressed',String(focus));
 const noteNode=v4el('p',note,'section-sub v46-chart-note'),wrap=v4el('div',undefined,'v46-line-wrap');wrap.setAttribute('tabindex','0');wrap.setAttribute('aria-label','折线图，可横向滑动');container.append(bar,wrap,noteNode);
 const metricButtons=[];
 definitions.forEach(m=>{const b=v4el('button',undefined,'v46-metric btn btn-ghost btn-sm');b.type='button';b.dataset.series=m.key;const dot=v4el('i');dot.style.background=m.color;b.append(dot,v4el('span',m.title));b.onclick=()=>{if(active.has(m.key)&&active.size===1)return;active.has(m.key)?active.delete(m.key):active.add(m.key);draw()};legend.append(b);metricButtons.push([m,b])});
 axis.onclick=()=>{focus=!focus;draw()};bar.append(legend,axis);
 function draw(){
  v41Hide();wrap.replaceChildren();metricButtons.forEach(([m,b])=>b.setAttribute('aria-pressed',String(active.has(m.key))));axis.textContent=focus?'聚焦变化':'0–100%全景';axis.setAttribute('aria-pressed',String(focus));
  if(!points.length||!definitions.length){wrap.append(v4el('p','暂无有效考试趋势，录入成绩后自动显示。','v46-line-empty'));axis.disabled=true;return}
  const metrics=definitions.filter(m=>active.has(m.key)),values=points.flatMap(p=>metrics.map(m=>p[m.key])).filter(isNum).map(Number);
  if(!values.length){wrap.append(v4el('p','当前指标暂无有效数据。','v46-line-empty'));return}
  let min=0,max=100;if(focus){min=Math.max(0,Math.floor((Math.min(...values)-3)/5)*5);max=Math.min(100,Math.ceil((Math.max(...values)+3)/5)*5);if(max-min<10){min=Math.max(0,max-10);max=Math.min(100,min+10)}}
  const stepAxis=focus?Math.max(5,Math.ceil((max-min)/20)*5):25;if(focus){min=Math.max(0,Math.floor(min/stepAxis)*stepAxis);max=Math.min(100,Math.ceil(max/stepAxis)*stepAxis);if(max<=min)max=Math.min(100,min+stepAxis)}
  const W=Math.max(420,Math.min(12000,points.length*77+80)),H=222,L=46,R=25,T=25,B=45,base=H-B,plotW=W-L-R;
  const x=i=>points.length===1?L+plotW/2:L+plotW*i/(points.length-1);
  const y=v=>base-(Number(v)-min)/(max-min)*(base-T);
  const escAttr=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const id='v46g'+Math.random().toString(36).slice(2,9),ticks=[];for(let v=min;v<=max+.001;v+=stepAxis)ticks.push(v);if(ticks.at(-1)!==max)ticks.push(max);
  let out='<svg class="v47-trend" viewBox="0 0 '+W+' '+H+'" style="min-width:'+Math.min(W,Math.max(320,points.length*70+64))+'px" role="img" aria-label="'+escAttr(title)+'">';
  out+='<defs><linearGradient id="'+id+'" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="'+metrics[0].color+'" stop-opacity=".22"/><stop offset="100%" stop-color="'+metrics[0].color+'" stop-opacity=".02"/></linearGradient></defs>';
  for(const v of ticks)out+='<line x1="'+L+'" y1="'+y(v)+'" x2="'+(W-R)+'" y2="'+y(v)+'" stroke="var(--border-strong)" stroke-dasharray="3 4"/><text x="'+(L-7)+'" y="'+(y(v)+4)+'" text-anchor="end" font-size="11" fill="var(--ink-3)">'+fmt(v)+'</text>';
  out+='<g class="v47-trend-data">';
  // No interpolation over missing observations. Each contiguous run has a separate path.
  for(const metric of metrics){let groups=[],run=[];points.forEach((p,i)=>{if(isNum(p[metric.key]))run.push([x(i),y(p[metric.key])]);else if(run.length){groups.push(run);run=[]}});if(run.length)groups.push(run);
   for(const g of groups){const d=g.map(([a,b],j)=>(j?'L':'M')+a.toFixed(1)+','+b.toFixed(1)).join(' ');if(g.length>1){if(metrics.length===1)out+='<path d="'+d+' L'+g.at(-1)[0].toFixed(1)+','+base+' L'+g[0][0].toFixed(1)+','+base+' Z" fill="url(#'+id+')" opacity=".9"/>';out+='<path class="v46-data-line" d="'+d+'" stroke="'+metric.color+'" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'}}
   points.forEach((p,i)=>{if(!isNum(p[metric.key]))return;out+='<circle class="v46-data-dot" cx="'+x(i)+'" cy="'+y(p[metric.key])+'" r="4.8" fill="var(--surface)" stroke="'+metric.color+'" stroke-width="2.5"/>';if(metrics.length===1)out+='<text x="'+x(i)+'" y="'+(y(p[metric.key])-10)+'" text-anchor="middle" font-size="11.5" font-weight="650" fill="var(--ink-1)">'+fmt(p[metric.key])+'</text>'})
  }
  out+='</g>';
  const step=points.length>1?plotW/(points.length-1):Math.min(90,plotW);
  points.forEach((p,i)=>{const xp=x(i),str=String(p.title||'').replace(/^20\d\d[春秋上下]?/,'').slice(0,8),date=String(p.date||'').slice(5);
   if(p.current)out+='<rect x="'+Math.max(0,xp-Math.min(step/2,35))+'" y="'+T+'" width="'+Math.min(step,70)+'" height="'+(base-T)+'" rx="8" fill="var(--blue)" opacity=".055"/>';
   out+='<text x="'+xp+'" y="'+(base+17)+'" text-anchor="middle" font-size="11" font-weight="'+(p.current?'700':'500')+'" fill="'+(p.current?'var(--blue)':'var(--ink-2)')+'">'+escAttr(str)+'</text>';
   if(date)out+='<text x="'+xp+'" y="'+(base+33)+'" text-anchor="middle" font-size="10" fill="var(--ink-3)">'+escAttr(date)+'</text>';
   if(!metrics.some(m=>isNum(p[m.key])))out+='<text x="'+xp+'" y="'+(base-5)+'" text-anchor="middle" font-size="10.5" fill="var(--ink-3)">暂无</text>';
   const left=Math.max(0,xp-step/2),right=Math.min(W,xp+step/2);out+='<rect class="v46-exam-hit" data-exam-index="'+i+'" x="'+left+'" y="'+T+'" width="'+(right-left)+'" height="'+(H-T)+'" fill="transparent" cursor="help"/>';
  });
  out+='</svg>';const inner=v4el('div');inner.className='v46-line-inner';inner.innerHTML=out;wrap.append(inner);
  const n=points.filter(p=>metrics.some(m=>isNum(p[m.key]))).length;
  const details={title,rows:[['所示考试',points.length+' 次'],['有有效指标数据',n+' 次'],['纵轴范围',min+'–'+max+'%']],note:'横轴按考试日期顺序，未必为等时间间隔；缺失数据留空不连线。'};
  const marks=[...inner.querySelectorAll('.v46-exam-hit')].map((el,i)=>{const p=points[i],prior=points.slice(0,i).reverse().find(z=>isNum(z.meanRate));return [el,{title:p.title+(p.date?' · '+p.date:''),rows:[['平均得分率',fmt(p.meanRate)],['及格率',fmt(p.passRate)],['优秀率',fmt(p.excellentRate)],['实考人数',p.valid??'暂无'],['较前一有效考试',prior&&isNum(p.meanRate)?v41Delta(Number(p.meanRate)-Number(prior.meanRate)):'暂无']],note:p.current?'这是当前考试；历史趋势不改变本次统计。':'不同试卷难度与参考人数可能不同。'}]});
  v41BindInspector(inner,details,marks);
  noteNode.textContent=(note?note+' · ':'')+(n<2?'有效考试不足两次，暂不能形成变化趋势。':'悬停或轻触考试位置查看详情。')+' 纵轴 '+min+'–'+max+'%。'
 }
 draw()
}
async function v46DashboardTrend(root){
 if(!state.activeExamId)return;const available=v44AvailableExams(),exam=available.find(e=>e.exam_id===state.activeExamId);if(!exam)return;
 const data=await api('/api/analysis/class?examId='+encodeURIComponent(exam.exam_id)+'&subject=ALL&className='+encodeURIComponent(state.activeClass)).catch(()=>null);if(!data?.overview)return;
 const points=v46ChartSource(data,'ALL',available,{limit:5});if(!points.length)return;
 const c=v4card('近期考试折线趋势','当前班级、授权学科；仅作历史参考。');const footer=v4el('div',undefined,'v43-modebar');footer.append(v4btn('查看成绩分析',()=>window.app.navigate('class-analysis'),'btn btn-ghost btn-sm'));
 const graph=v4el('div');c.append(graph,footer);const host=root.firstElementChild;const ref=host?.children?.[1];if(ref)ref.after(c);else root.prepend(c);
 v46LineChart(graph,points,{title:'近期考试趋势',note:'只展示当前及以前的可比考试',defaultSeries:['meanRate']});
}


function v43InstallPageTools(root){
 const existing=document.getElementById('v43-page-tools');existing?.remove();
 if(!root||!root.isConnected)return;const shell=v4el('aside',undefined,'v43-page-tools');shell.id='v43-page-tools';shell.setAttribute('aria-label','页面快捷工具');
 const group=v4el('div',undefined,'v43-tool-group'),panel=v4el('div',undefined,'v43-tool-panel');panel.hidden=true;
 const headings=[...root.querySelectorAll('.card > .section-title,.card > h2,.card > h3,.v43-section-head > h2')].filter(h=>h.textContent.trim()&&h.getBoundingClientRect().height>0);
 const targets=[];const seen=new Set();for(const h of headings){const t=h.textContent.trim().slice(0,32);if(!seen.has(t)){seen.add(t);targets.push([t,h]);if(targets.length===12)break}}
 const density=v4btn(document.documentElement.classList.contains('v43-compact')?'舒适视图':'紧凑视图',()=>{const compact=document.documentElement.classList.toggle('v43-compact');try{localStorage.setItem('classlens_v43_density',compact?'compact':'comfortable')}catch{}density.textContent=compact?'舒适视图':'紧凑视图';toast(compact?'已切换紧凑视图':'已切换舒适视图')},'btn btn-ghost btn-sm');
 const nav=v4btn('本页导航',()=>{panel.hidden=!panel.hidden;nav.setAttribute('aria-expanded',String(!panel.hidden))},'btn btn-ghost btn-sm');nav.setAttribute('aria-expanded','false');
 const top=v4btn('↑ 顶部',()=>{window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});root.scrollIntoView({block:'start',behavior:'instant'})},'btn btn-ghost btn-sm');
 if(targets.length>2){panel.append(v4el('strong','本页快速定位'));targets.forEach(([title,h])=>panel.append(v4btn(title,()=>{v43Go(h);panel.hidden=true;nav.setAttribute('aria-expanded','false')},'btn btn-ghost btn-sm')));group.append(nav)}
 group.append(density,top);shell.append(panel,group);document.body.append(shell);
 shell.addEventListener('keydown',e=>{if(e.key==='Escape'){panel.hidden=true;nav.setAttribute('aria-expanded','false');nav.focus()}});
}
try{if(localStorage.getItem('classlens_v43_density')==='compact')document.documentElement.classList.add('v43-compact')}catch{}




function v44AvailableExams(){
 const allowed=new Set(state.activeClass==='ALL'?(state.bootstrap.classes||[]):[state.activeClass]);
 return (state.bootstrap.exams||[]).filter(e=>(e.classes?.length?e.classes:[e.class_name]).some(c=>allowed.has(c))).sort((a,b)=>String(a.exam_date).localeCompare(String(b.exam_date))||String(a.exam_id).localeCompare(String(b.exam_id)))
}
function v44Selectable(){return v44AvailableExams().filter(e=>e.allow_cross_exam_compare!==false)}
function v44Reconcile(){
 const valid=new Set(v44Selectable().map(e=>e.exam_id));
 if(!Array.isArray(state.v44ExamIds))state.v44ExamIds=v44Selectable().slice(-2).map(e=>e.exam_id);
 else state.v44ExamIds=state.v44ExamIds.filter(id=>valid.has(id));
 return v44Selectable().filter(e=>state.v44ExamIds.includes(e.exam_id))
}
function v44SetMode(mode){
 state.v44Mode=mode;v43Snapshot=null;state.v43NameSearch='';state.trendFilter='ALL';
 if(mode==='multi')v44Reconcile();
 return renderCurrentView()
}
function v44ModeBar(){
 const bar=v4el('div',undefined,'v44-mode');bar.setAttribute('role','group');bar.setAttribute('aria-label','考试分析模式');
 for(const [k,label] of [['single','单次考试分析'],['multi','多次考试综合分析']]){const b=v4btn(label,()=>state.v44Mode===k?null:v44SetMode(k),'btn btn-ghost v42-action');b.dataset.mode=k;b.setAttribute('aria-pressed',state.v44Mode===k?'true':'false');bar.append(b)}
 return bar
}
function v44OpenPicker(){
 const available=v44AvailableExams(),selectable=available.filter(e=>e.allow_cross_exam_compare!==false);
 const current=new Set(v44Reconcile().map(e=>e.exam_id)),d=v4el('dialog',undefined,'v41-correction v42-glass-dialog v44-picker');d.setAttribute('aria-label','选择综合分析考试');
 const head=v4el('div',undefined,'v41-head');head.append(v4el('h2','选择综合分析的考试'),v4el('p','可任意勾选非连续考试；至少选择 2 次。仅纳入勾选的当前授权考试。'));
 const body=v4el('div',undefined,'v44-picker-body'),tools=v4el('div',undefined,'v43-modebar'),list=v4el('div',undefined,'v44-exam-list'),count=v4el('span',undefined,'v44-note');
 const boxes=new Map(),foot=v4el('div',undefined,'v41-foot'),cancel=v4btn('取消',()=>{d.close();d.remove()},'btn btn-ghost'),apply=v4el('button','应用并分析','btn btn-primary v42-action');apply.type='button';foot.append(count,cancel,apply);
 function refresh(){boxes.forEach((box,id)=>{box.checked=current.has(id)});count.textContent='已选 '+current.size+' 次 / '+selectable.length+' 次可选';apply.disabled=current.size<2}
 for(const [label,fn] of [['最近两次',()=>{current.clear();selectable.slice(-2).forEach(e=>current.add(e.exam_id));refresh()}],['全选',()=>{selectable.forEach(e=>current.add(e.exam_id));refresh()}],['清空',()=>{current.clear();refresh()}]])tools.append(v4btn(label,fn,'btn btn-ghost btn-sm'));
 available.forEach(e=>{const label=v4el('label',undefined,'v44-exam-row'),check=v4el('input');check.type='checkbox';check.value=e.exam_id;check.setAttribute('aria-label',e.title);check.disabled=e.allow_cross_exam_compare===false;check.onchange=()=>{check.checked?current.add(e.exam_id):current.delete(e.exam_id);refresh()};boxes.set(e.exam_id,check);
 const info=v4el('span');info.append(v4el('strong',e.title),v4el('small',e.exam_date+' · '+(e.exam_type||'考试')+(e.allow_cross_exam_compare===false?' · 已关闭跨考对比':e.include_in_trend===false?' · 未纳入默认趋势（可手动选择）':'')));label.append(check,info);list.append(label)});
 if(!available.length)list.append(v4el('p','当前班级暂无考试记录。','section-sub'));
 body.append(tools,list,v4el('p','已关闭跨考对比的考试不可勾选，可去成绩管理调整规则。','v42-note'));apply.onclick=()=>{if(current.size<2)return;state.v44ExamIds=selectable.filter(e=>current.has(e.exam_id)).map(e=>e.exam_id);v43Snapshot=null;state.v43NameSearch='';d.close();d.remove();renderCurrentView()};d.addEventListener('cancel',e=>{e.preventDefault();d.close();d.remove()});d.append(head,body,foot);document.body.append(d);refresh();d.showModal()
}
function v44Rate(n){return n==null?'暂无':v41Pct(n)}
function v44ScopeLabel(){return state.activeClass==='ALL'?'全部授权班级（'+state.bootstrap.classes.length+'班）':state.activeClass}
function v44FilterSelect(label,options,value,callback){
 const wrap=v4el('label'),select=v4el('select',undefined,'select');select.setAttribute('aria-label',label);
 options.forEach(([id,t])=>{const o=v4el('option',t);o.value=id;o.selected=id===value;select.append(o)});select.onchange=()=>callback(select.value);wrap.append(v4el('span',label),select);return wrap
}
function v44Brief(m){
 const o=m.overall,valid=m.examRows.filter(x=>x.valid>0),first=valid[0],last=valid.at(-1);
 const trend=valid.length>1?'所选有效考试中，首场「'+first.title+'」至末场「'+last.title+'」平均得分率变化 '+v41Delta(last.meanRate-first.meanRate)+'。'+(valid.length<m.examRows.length?' 部分场次无有效成绩，未纳入变化计算。':''):'所选考试中有效参考场次不足两次，暂不能判断变化。';
 const weak=m.knowledge[0];const subject=[...m.subjects].filter(s=>s.valid).sort((a,b)=>a.meanRate-b.meanRate)[0];
 return [['统计事实','已选 '+o.examCount+' 次考试，含 '+o.validExamCount+' 次有有效成绩的考试；实考 '+o.valid+' 人次，涉及 '+o.uniqueValid+' 名学生。'+(o.meanRate==null?'暂无有效得分率。':'按实考人次加权平均得分率 '+v44Rate(o.meanRate)+'，及格率 '+v44Rate(o.passRate)+'。')],
 ['变化趋势',trend],['需关注',weak?weak.subject+'「'+weak.topic+'」在所选试卷小题记录中累计失分率 '+v44Rate(weak.lossRate)+'（'+weak.examCount+' 次考试、'+weak.items+' 条题目成绩）。':subject?'「'+subject.subject+'」的平均得分率为 '+v44Rate(subject.meanRate)+'，目前没有可用于确认具体薄弱题型的小题记录。':'暂无足够数据识别薄弱内容。'],
 ['教学建议',o.valid?weak?'优先复盘「'+weak.topic+'」相关题目，再安排同类练习和阶段复测。':'结合所选考试试卷核查常错题和基础题，分层安排复习与复测。':'请先核实成绩录入、考试班级和参考状态。'],
 ['分析口径',m.method+' 不同考试的难度、参考学生及学科构成可能不同；不能仅凭得分率变化判断教学成效。']]
}
function v44SelectedStudents(data){
 let rows=data.multi.students||[];const q=String(data.nameSearch||'').trim().toLowerCase();
 if(data.filter==='UP')rows=rows.filter(r=>r.delta>0);
 if(data.filter==='DOWN')rows=rows.filter(r=>r.delta<0);
 if(q)rows=rows.filter(r=>(r.name+' '+r.className).toLowerCase().includes(q));return rows
}
function v44Dataset(d,opts){
 const m=d.multi,o=m.overall,focus=d.subject,sections=[],selected=m.examRows.map(e=>e.title+'（'+e.date+'）').join('、');
 const summary=[['分析模式','多次考试综合分析'],['所选考试',selected],['班级范围',d.scope],['学科范围',focus==='ALL'?'全科综合':focus],['所选考试次数',o.examCount],['有实考成绩的考试次数',o.validExamCount],['实考人次',o.valid],['实考学生人数（去重）',o.uniqueValid],['应参考人次（考试班级在册）',o.expected],['无有效成绩的缺考/免考/未交卷人次',o.nonPresent],['未录入人次',o.missing],['待核实异常人次',o.invalid],['部分科目实考人次',o.partial],['综合平均得分率 (%)',o.meanRate??'暂无'],['及格率 (%)',o.passRate??'暂无'],['优秀率 (%)',o.excellentRate??'暂无'],['低分率 (%)',o.lowRate??'暂无'],['阶段目标达成率 (%)',o.targetRate??'暂无']];
 const trend=m.examRows.map(e=>[e.title,e.date,e.meanRate??'暂无',e.valid,e.expected,e.nonPresent,e.missing,e.invalid||0,e.passRate??'暂无',e.excellentRate??'暂无',e.fullScores.join('、'),e.status]);
 const spread=m.distribution.map(b=>[b.label,b.count,b.ratio??'暂无']);
 const subj=m.subjects.map(x=>[x.subject,x.fullScores.join(' / '),x.valid,x.nonPresent,x.missing,x.meanRate??'暂无',x.passRate??'暂无',x.excellentRate??'暂无',x.lowRate??'暂无',x.invalid]);
 const kps=m.knowledge.map(x=>[x.subject,x.type,x.topic,x.examCount,x.items,x.lossRate,x.weakStudents]);
 const paragraphs=v44Brief(m),people=v44SelectedStudents(d);
 const studentRows=people.map((r,i)=>[opts.detailMode==='name'?r.name:'学生 '+String(i+1).padStart(2,'0'),r.className,...r.values.map(v=>v.rate==null?v.status:v.rate),r.valid,r.meanRate??'暂无',r.delta??'不可比']);
 const headers=['学生','班级',...m.examRows.map(e=>e.title+'（'+e.date+'）得分率(%)'),'有效考试次数','个人平均得分率 (%)','首末有效考试变化（百分点）'];
 function add(id,title,headers,rows,note=''){if(opts.ids.includes(id))sections.push({id,title,headers,rows,note})}
 add('overview','综合成绩概览',['统计项目','数值'],summary,m.method);
 add('spread','所选考试得分率分布',['得分率区间','实考人次','比例 (%)'],spread,'按所选考试有效参考人次统计得分率区间；区间不代表固定的学科及格线。');
 add('trend','所选考试逐次对比',['考试名称','考试日期','平均得分率 (%)','实考人数','应参考人数','缺考等','未录入','待核实','及格率 (%)','优秀率 (%)','实际满分','状态'],trend,'只含勾选考试，未参考或没有成绩的场次不以0分代替。');
 add('subject','学科综合表现',['学科','各次满分','实考人次','缺考等记录','未录入记录','平均得分率 (%)','及格率 (%)','优秀率 (%)','低分率 (%)','异常记录'],subj,'不直接累计不同满分的原始分，按有效参考人次折算。');
 add('knowledge','所选考试常见失分知识点',['学科','题型','知识点','涉及考试数','有效小题成绩条数','失分率 (%)','得分低于70%学生数（去重）'],kps,'仅基于所选考试已录入、且实考科目的有效小题记录；同类知识点按小题满分加权。');
 add('report','教学分析与改进建议',['内容','分析'],paragraphs);
 if(opts.detailMode!=='none')add('students','学生明细（'+(opts.detailMode==='name'?'实名 · 校内使用':'脱敏序号 · 校内使用')+'）',headers,studentRows,'每个选中考试一列；缺考等状态不算零分。首末变化比较本人首末有效参考考试。');
 return {title:opts.title.trim()||o.examCount+'次考试综合成绩分析',subtitle:d.scope+' · '+(focus==='ALL'?'全科综合':focus)+' · '+selected,sections,rows:{studentRows},detailMode:opts.detailMode,filterLabel:d.filterLabel+(d.nameSearch&&opts.detailMode!=='none'?' · 搜索：'+d.nameSearch:''),created:new Date().toLocaleString('zh-CN')}
}
async function v44Papers(root,m){
 const c=v4card('试卷资料库（所选考试）','资料按具体考试归档；综合分析仅使用已录入成绩与小题记录，不会自动识别试卷文件。');
 const choices=v4el('select',undefined,'select');choices.setAttribute('aria-label','试卷归属考试');m.examRows.forEach(ex=>{const o=v4el('option',ex.title+' · '+ex.date);o.value=ex.examId;choices.append(o)});
 const toolbar=v4el('div',undefined,'v43-modebar');toolbar.append(choices,v4btn('上传试卷',()=>v45OpenWizard(choices.value,1),'btn btn-primary btn-sm'));c.append(toolbar);
 for (const ex of m.examRows) {
    const block = v4el('div', undefined, 'inset');
    block.append(v4el('strong', ex.title + ' · ' + ex.date));
    const added = await v45RenderPaperItems(block, ex.examId).catch(() => 0);
    if (!added) block.append(v4el('p', '暂无试卷附件', 'section-sub'));
    c.append(block);
  }
 c.id='v44-papers';root.append(c)
}
async function v44RenderMulti(root){
 const outer=root,layout=v4el('div',undefined,'v44-multi-layout');outer.replaceChildren(layout);root=layout;
 const chosen=v44Reconcile(),mast=v4el('section',undefined,'v43-masthead'),intro=v4el('div'),title=v4el('h1','多次考试综合分析','v43-title');
 intro.append(v4el('p','成绩管理 / 自选考试范围','v43-eyebrow'),title,v4el('p',v44ScopeLabel()+' · 已选择 '+chosen.length+' 次考试','v43-context'));const toolbar=v4el('div',undefined,'v43-toolbar'),exp=v4btn('导出成绩分析',v43OpenExport,'btn btn-primary v42-action'),pick=v4btn('选择考试（'+chosen.length+'）',v44OpenPicker,'btn btn-ghost v42-action');exp.disabled=chosen.length<2;toolbar.append(pick,exp);mast.append(intro,toolbar,v44ModeBar());
 const allowedSubs=state.bootstrap.currentUser.allowed_subjects||[],subNames=[...new Set(chosen.flatMap(e=>Object.keys(e.subjects||{})))].filter(s=>allowedSubs.includes('*')||allowedSubs.includes(s));if(state.focusSubject!=='ALL'&&!subNames.includes(state.focusSubject))state.focusSubject='ALL';
 const filters=v4el('div',undefined,'v43-filterbar');const cls=state.bootstrap.classes||[];
 filters.append(v44FilterSelect('班级',[...(cls.length>1?[['ALL','全部授权班级（'+cls.length+'班）']]:[]),...cls.map(c=>[c,c])],state.activeClass,setActiveClass),v44FilterSelect('学科',[['ALL','全科综合'],...subNames.map(s=>[s,s])],state.focusSubject,s=>{state.focusSubject=s;state.v43NameSearch='';return renderCurrentView()}));mast.append(filters);
 const chips=v4el('div',undefined,'v44-selected');chosen.forEach(e=>chips.append(v4el('span',e.title+' · '+e.exam_date,'pill pill-blue')));mast.append(chips);root.replaceChildren(mast);
 if(chosen.length<2){v43Snapshot=null;root.append(v4card('请先选择至少两次考试','当前未选足两次可综合分析的考试。选择后才会计算综合成绩，不自动代入其他考试。'));return}
 const key=v43ScopeKey();
 let m;try{m=await api('/api/analysis/multi?examIds='+encodeURIComponent(JSON.stringify(chosen.map(e=>e.exam_id)))+'&subject='+encodeURIComponent(state.focusSubject)+'&className='+encodeURIComponent(state.activeClass))}catch(e){v43Snapshot=null;root.append(v4card('无法分析',e.message));exp.disabled=true;return}
 if(key!==v43ScopeKey())return;const o=m.overall;const data={mode:'multi',multi:m,analysis:{exam:{title:o.examCount+'次考试综合分析'}},subject:state.focusSubject,scope:v44ScopeLabel(),filter:state.trendFilter,filterLabel:({ALL:'全部学生',UP:'首末有效考试进步',DOWN:'首末有效考试下降'})[state.trendFilter]||'全部学生',nameSearch:String(state.v43NameSearch||'').trim().toLowerCase(),key};v43Snapshot=data;
 const jump=v4el('nav',undefined,'v43-jump');jump.setAttribute('aria-label','综合分析章节');mast.append(jump);
 const note=v4el('p',m.method+' 不同试卷难度、学科构成和参考名单可能不同，不以原始总分简单相加。','v42-note');root.append(note);
 const kpis=v4el('div',undefined,'grid grid-4 v44-multi-kpis');function k(label,num,hint){const c=v4el('div',undefined,'kpi-card');c.append(v4el('div',label,'kpi-label'),v4el('div',String(num),'kpi-val tabular'),v4el('div',hint,'kpi-sub'));return c}
 kpis.append(k('综合平均得分率',v44Rate(o.meanRate),'按有效参考人次加权'),k('有效实考人次',o.valid+' 人次','涉及 '+o.uniqueValid+' 名学生（去重）'),k('综合及格 / 优秀率',v44Rate(o.passRate)+' / '+v44Rate(o.excellentRate),'依据各科及格规则'),k('选中考试',o.examCount+' 次','有有效成绩 '+o.validExamCount+' 次'));kpis.id='v44-overview';root.append(kpis);
 const chartRow=v4el('div',undefined,'grid grid-2 v44-compare v46-chart-grid'),trend=v4card('所选考试成绩折线','仅绘制勾选的考试；可同时开启平均得分率、及格率、优秀率。'),graph=v4el('div');
 trend.append(graph);v46LineChart(graph,m.examRows.map(e=>({title:e.title,date:e.date,id:e.examId,meanRate:e.meanRate,passRate:e.passRate,excellentRate:e.excellentRate,valid:e.valid})),{title:'所选考试成绩趋势',note:'未参考或没有成绩的考试保留空位，不按0分处理',defaultSeries:['meanRate']});
 
const pieCard=v4card('综合及格情况','按有效人次统计。'),pie=v4el('div',undefined,'v41-pie');if(o.passRate!=null)pie.dataset.v48Pass=String(o.passRate);pie.style.background=o.passRate==null?'var(--border)':'conic-gradient(var(--green) 0 '+o.passRate+'%,var(--danger) '+o.passRate+'% 100%)';const core=v4el('div',v44Rate(o.passRate),'v41-pie-core');core.append(v4el('small','综合及格率'));pie.append(core);pieCard.append(pie,v4el('p','未及格 '+(o.passRate==null?'暂无':v44Rate(100-o.passRate))+' · 有效人次 '+o.valid,'section-sub'));v41BindInspector(pieCard,{title:'所选考试综合及格情况',rows:[['有效参考人次',o.valid],['及格率',v44Rate(o.passRate)],['优秀率',v44Rate(o.excellentRate)],['阶段目标达成率',v44Rate(o.targetRate)]],note:'按各次实际满分归一化，不简单合并原始分。'});
 chartRow.append(trend,pieCard);root.append(chartRow);
 const compare=v4card('逐次考试对比','按日期显示全部选中考试；未开考或未录入不算零分。');compare.id='v44-comparison';
 compare.append(v43MakeTable(['考试','实考人数 / 应参考','得分率','及格率','缺考等','未录入','科目 / 满分'],m.examRows.map(e=>[e.title+' · '+e.date,e.valid+' / '+e.expected,v44Rate(e.meanRate),v44Rate(e.passRate),e.nonPresent,e.missing,e.fullScores.join('、')||'该科未开考'])));root.append(compare);
 const dist=v4card('所选考试得分率分布','横轴为得分率区间；统计对象为有效实考人次。'),distGraph=v4el('div',undefined,'v44-hist');dist.append(distGraph);
 const buckets=m.distribution.map(b=>({label:b.label,short:b.label,count:b.count,ratio:b.ratio??0,records:b.records||[]}));const drill=v4el('div');drill.id='v48-multi-drill';dist.append(drill);v48BucketHint(drill);renderHistogram(distGraph,buckets,{onBucketClick:b=>v48BucketList(drill,distGraph,b,b.records,{multi:true})});v41BindInspector(distGraph,{title:'选中考试得分率分布',rows:[['统计人次',o.valid],['低于60%',m.distribution[0].count],['满分',m.distribution.at(-1).count]],note:'区间是得分率区间，单科及格线可能按学校规则调整。'},[...distGraph.querySelectorAll('.hist-col')].map((node,i)=>[node,{title:buckets[i].label,rows:[['实考人次',buckets[i].count],['比例',v44Rate(m.distribution[i].ratio)]],note:'仅统计已勾选考试。'}]));
 const subj=v4card('学科综合表现','各场满分可能不同，汇总采用得分率。');subj.append(v43MakeTable(['学科','各次满分','实考人次','得分率','及格率'],m.subjects.map(s=>[s.subject,s.fullScores.join(' / '),s.valid,v44Rate(s.meanRate),v44Rate(s.passRate)])));
 const r2=v4el('div',undefined,'grid grid-2 v44-compare');r2.id='v44-distribution';r2.append(dist,subj);root.append(r2);
 const know=v4card('薄弱题型和知识点','仅汇总所选考试已登记且实际参考的小题得分。');know.id='v44-knowledge';if(m.knowledge.length)know.append(v43MakeTable(['学科','题型与知识点','涉及考试','有效题目记录','失分率','低于70%学生数'],m.knowledge.map(x=>[x.subject,x.type+' · '+x.topic,x.examCount,x.items,v44Rate(x.lossRate),x.weakStudents])));else know.append(v4el('p','暂无有效小题得分明细，请在成绩导入时录入题型或知识点。','section-sub'));root.append(know);
 const report=v4card('综合学情解读与教学建议');report.id='v44-report';v44Brief(m).forEach(([a,b])=>{const box=v4el('div',undefined,'inset');box.append(v4el('strong',a+'：'),document.createTextNode(b));report.append(box)});root.append(report);
 const peopleCard=v4card('学生多次考试明细','仅按当前勾选考试计算个人首末有效成绩变化；缺考、免考和缺失记录不作为 0 分。');peopleCard.id='v44-students';
 const line=v4el('div',undefined,'v43-filterbar'),search=v4el('input',undefined,'input');search.placeholder='搜索学生姓名或班级';search.setAttribute('aria-label','搜索学生名单');search.value=state.v43NameSearch||'';
 const dropdown=v44FilterSelect('名单',[['ALL','全部学生'],['UP','首末有效考试进步'],['DOWN','首末有效考试下降']],state.trendFilter,value=>{state.trendFilter=value;data.filter=value;data.filterLabel=({ALL:'全部学生',UP:'首末有效考试进步',DOWN:'首末有效考试下降'})[value];data.key=v43ScopeKey();draw()});const counter=v4el('span',undefined,'v42-search-count');line.append(search,dropdown,counter);peopleCard.append(line);const table=v4el('div');peopleCard.append(table);
 function draw(){data.nameSearch=search.value.trim().toLowerCase();state.v43NameSearch=search.value;const people=v44SelectedStudents(data);counter.textContent='显示 '+people.length+' / '+m.students.length+' 人';table.replaceChildren(v43MakeTable(['姓名','班级',...m.examRows.map(e=>e.title+' · 得分率'), '有效次数','个人均值','首末变化'],people.map(r=>[v4btn(r.name,()=>window.app.navigate('students',{studentUid:r.uid}),'btn btn-ghost btn-sm'),r.className,...r.values.map(v=>v.rate==null?v.status:v44Rate(v.rate)),r.valid,v44Rate(r.meanRate),r.delta==null?'不可比':v41Delta(r.delta)])));if(!people.length)table.append(v4el('p','没有匹配学生','section-sub'))}
 search.oninput=draw;draw();root.append(peopleCard);await v44Papers(root,m);
 const stops=[['综合概览',kpis],['逐次对比',compare],['分布与学科',r2],['薄弱题型',know],['教学建议',report],['学生明细',peopleCard],['试卷',root.querySelector('#v44-papers')]];stops.forEach(([t,e])=>{if(e)jump.append(v4btn(t,()=>v43Go(e),'btn btn-ghost btn-sm'))})
}


async function v4Students(root){
 if(!state.selectedStudentUid)return;const uid=state.selectedStudentUid;
 const [prof,topicRes]=await Promise.all([
   api('/api/students/'+encodeURIComponent(uid)+'?examId='+encodeURIComponent(state.activeExamId)),
   api('/api/students/'+encodeURIComponent(uid)+'/practice-topics').catch(()=>({topics:[]}))
 ]);
 const c=v4card('需要巩固的题型与练习','仅依据已录入小题得分及教师标注题型整理，已同步保存到服务端数据库。');
 const rows=(prof.knowledgeMastery||[]).filter(x=>x.fullScore>0&&x.score!=null);const weak=rows.filter(x=>Number(x.score)/Number(x.fullScore)<.7).sort((a,b)=>a.score/a.fullScore-b.score/b.fullScore);
 weak.forEach(x=>c.append(v4el('div',x.subject+' · '+x.questionType+' · '+x.knowledgePoint+' · '+x.score+'/'+x.fullScore+' 分','inset')));
 if(!weak.length)c.append(v4el('p',rows.length?'已有小题数据中没有低于70%的题型。':'暂无小题数据，可录入试卷小题得分或由教师手动标注巩固题型。','section-sub'));
 const notes=topicRes.topics||[];const select=v4el('select',undefined,'select');for(const t of [...new Set([...weak.map(x=>x.questionType+' '+x.knowledgePoint),...notes])]){const o=v4el('option',t);o.value=t;select.append(o)}
 const bar=v4el('div',undefined,'v43-modebar');
 bar.append(
   select,
   v4btn('添加巩固题型',async()=>{const v=await window.v4Form('添加教师确认的巩固题型',[['type','题型或知识点','']]);if(v?.type.trim()){await api('/api/students/'+encodeURIComponent(uid)+'/practice-topics',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({topic:v.type.trim()})});await renderCurrentView();toast('已保存巩固题型')}}),
   v4btn('用 AI 出 3 道变式题',async()=>{if(!select.value){toast('请先添加或选择题型');return}await navigate('ai-chat');window.extra?.askAgent?.('请围绕「'+select.value+'」为学生设计 3 道由易到难的同类巩固变式练习题，并附简明解析。')},'btn btn-primary btn-sm'),
   v4btn('网页检索同类题',()=>{if(!select.value){toast('请先选择题型');return}window.open('https://www.baidu.com/s?wd='+encodeURIComponent(select.value+' 中学 同类练习题'),'_blank','noopener,noreferrer')})
 );
 c.append(bar,v4el('p','支持交由已配置大模型出题，或在浏览器打开检索页面筛选同类题。','section-sub'));root.append(c);await v4Papers(root,uid)
}
async function v4Extend(root){if(!state.bootstrap)return;const ex=document.getElementById('global-exam-select');if(ex)ex.style.display='none';
 if(state.view==='settings')window.v4ThemeUI(root);if(state.view==='scores'){await v4Scores(root);v45ExamHero(root);}if(state.view==='class-analysis'&&state.v44Mode!=='multi')await v4Class(root);if(state.view==='students')await v4Students(root);if(state.view==='dashboard')await v46DashboardTrend(root);
}

let v42RenderToken=0,v42RenderTail=Promise.resolve();
/* Local, non-blocking notification banner. Scope and acknowledgement are independent of task completion. */
let v47NoticeTimer=null,v47NoticeCheckTimer=null,v47NoticeEpoch=0,v47NoticeBusy=false,v47NoticeQueue=[],v47NoticeVisible=null;
const v47NoticeSession=new Set();
function v47NoticeOwner(){return [state.currentUserId,state.bootstrap?.currentUser?.role_code||state.activeRole||''].join('|')}
function v47NoticeScope(){return v47NoticeOwner()+'|'+state.activeClass}
function v47NoticeRead(key,def){try{return JSON.parse(localStorage.getItem(key))??def}catch{return def}}
function v47NoticeWrite(key,val){try{localStorage.setItem(key,JSON.stringify(val))}catch{}}
function v47NoticePrefs(){return {...{messages:true,tasks:true},...v47NoticeRead('classlens_v47_notice_prefs_'+v47NoticeOwner(),{})}}
function v47NoticeMuted(){return new Set(v47NoticeRead('classlens_v47_notice_muted_'+v47NoticeOwner(),[]))}
function v47NoticeHide(){clearTimeout(v47NoticeTimer);v47NoticeTimer=null;document.querySelector('.v47-notice')?.remove();v47NoticeVisible=null}
function v47NoticeReset(){v47NoticeEpoch++;v47NoticeQueue=[];v47NoticeHide()}
function v47NoticeKey(kind,id,date=''){return kind+':'+id+(date?':'+date:'')}
function v47NoticeDismiss(items){const muted=v47NoticeMuted();items.forEach(i=>muted.add(i.key));v47NoticeWrite('classlens_v47_notice_muted_'+v47NoticeOwner(),[...muted].slice(-2000))}
function v47NoticeSettings(root){
 if(root.querySelector('.v47-notice-settings'))return;
 const card=v4card('通知与提醒','只在当前工作台内弹出，不发送系统、短信或微信通知。已关闭时，仍可在通知中心查看消息。');card.classList.add('v47-notice-settings');
 const opts=[['messages','顶部消息通知','有未读的新消息时显示简短提示，可标记已读。'],['tasks','临近截止任务提醒','提醒今天、明天到期，以及超过截止日期但尚未完成的待办。']];
 for(const [key,title,detail] of opts){const row=v4el('label',undefined,'v47-notice-switch'),txt=v4el('div');txt.append(v4el('strong',title),v4el('small',detail));const input=v4el('input');input.type='checkbox';input.checked=v47NoticePrefs()[key]!==false;input.setAttribute('aria-label',title);input.onchange=()=>{const prefs=v47NoticePrefs();prefs[key]=input.checked;v47NoticeWrite('classlens_v47_notice_prefs_'+v47NoticeOwner(),prefs);if(!input.checked){v47NoticeQueue=v47NoticeQueue.filter(x=>x.kind!==key);if(v47NoticeVisible?.kind===key)v47NoticeHide()}v47CheckNotice()};row.append(txt,input);card.append(row)}
 const reset=v4btn('恢复已静音提醒',()=>{v47NoticeWrite('classlens_v47_notice_muted_'+v47NoticeOwner(),[]);for(const key of [...v47NoticeSession])if(key.startsWith(v47NoticeOwner()+'|'))v47NoticeSession.delete(key);toast('已恢复静音提醒');v47CheckNotice()},'btn btn-ghost btn-sm');card.append(reset);
 const a=root.querySelector('.v45-appearance');if(a)a.after(card);else root.prepend(card);
}
function v47NoticeNext(){
 if(v47NoticeVisible||!v47NoticeQueue.length||document.hidden||document.querySelector('dialog[open]')||(CSS.supports('selector(select:open)')&&document.querySelector('select:open')))return;
 const g=v47NoticeQueue.shift();if(g.scope!==v47NoticeScope()||v47NoticePrefs()[g.kind]===false){v47NoticeNext();return}
 const muted=v47NoticeMuted(),items=g.items.filter(i=>!muted.has(i.key)&&!v47NoticeSession.has(v47NoticeOwner()+'|'+i.key));if(!items.length){v47NoticeNext();return}
 g.items=items;v47NoticeVisible=g;items.forEach(i=>v47NoticeSession.add(v47NoticeOwner()+'|'+i.key));
 const el=v4el('aside',undefined,'v47-notice');el.setAttribute('aria-label',g.kind==='tasks'?'待办截止提醒':'新消息提醒');
 if(g.kind==='tasks'&&items[0].delta<0)el.classList.add('v49-notice-due');const icon=v4el('span',g.kind==='tasks'?'◷':'●','v47-notice-icon');icon.setAttribute('aria-hidden','true');
 const text=v4el('div',undefined,'v47-notice-copy');text.setAttribute('role','status');text.setAttribute('aria-live','polite');text.append(v4el('strong',g.kind==='tasks'?items[0].when+' · 待办提醒':'新消息'),v4el('span',items[0].title+(g.kind==='tasks'&&items[0].delta<0?' · 原截止 '+items[0].dueDate:'')+(items.length>1?'（另有 '+(items.length-1)+' 条）':'')));
 const buttons=v4el('div',undefined,'v47-notice-actions');
 function dismiss(){v47NoticeHide();setTimeout(v47NoticeNext,260)}
 const open=v4btn('查看',()=>{dismiss();navigate('schedule',{subTab:g.kind==='tasks'?'todos':'notifs'})},'btn btn-ghost btn-sm');
 const mute=v4btn(items.length>1?'本组不再提醒':'不再提醒',()=>{v47NoticeDismiss(items);dismiss()},'btn btn-ghost btn-sm');buttons.append(open);
 if(g.kind==='messages'){const read=v4btn(items.length>1?'全部已读':'已读',async()=>{read.disabled=true;try{if(g.scope!==v47NoticeScope())return;for(const item of items)await api('/api/notifications/'+encodeURIComponent(item.id)+'/read',{method:'PUT'});dismiss();await refreshBootstrap();if(state.view==='schedule'&&state.subTab==='notifs')await renderCurrentView()}catch(e){read.disabled=false;toast('标记已读失败：'+e.message)}},'btn btn-ghost btn-sm');buttons.append(read)}
 buttons.append(mute);
 const close=v4btn('×',dismiss,'v47-notice-close');close.setAttribute('aria-label','关闭顶部提醒');el.append(icon,text,buttons,close);document.body.append(el);
 const arm=()=>{clearTimeout(v47NoticeTimer);v47NoticeTimer=setTimeout(dismiss,8500)};
 const hold=()=>clearTimeout(v47NoticeTimer);el.addEventListener('pointerenter',hold);el.addEventListener('pointerleave',()=>{if(!el.contains(document.activeElement))arm()});el.addEventListener('focusin',hold);el.addEventListener('focusout',()=>{if(!el.matches(':hover'))arm()});arm();
}
async function v47CheckNotice(){
 if(!state.bootstrap?.currentUser||document.hidden)return;
 if(v47NoticeBusy)return;
 const prefs=v47NoticePrefs(),scope=v47NoticeScope(),epoch=v47NoticeEpoch,owner=v47NoticeOwner();
 if(!prefs.messages&&!prefs.tasks)return;
 v47NoticeBusy=true;
 try{
  const [notifs,todos]=await Promise.all([prefs.messages?api('/api/notifications').catch(()=>({notifications:[]})):{notifications:[]},prefs.tasks?api('/api/todos?className='+encodeURIComponent(state.activeClass)+'&scope=all').catch(()=>({todos:[]})):{todos:[]}]);
  if(epoch!==v47NoticeEpoch||scope!==v47NoticeScope())return;
  const muted=v47NoticeMuted(),queued=new Set(v47NoticeQueue.flatMap(g=>g.items.map(i=>i.key)));
  const eligible=i=>!muted.has(i.key)&&!queued.has(i.key)&&!v47NoticeSession.has(owner+'|'+i.key);
  const now=new Date(),day=Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()),cls=state.activeClass;
  const tasks=(todos.todos||[]).filter(t=>!['DONE','CANCELLED'].includes(t.status)&&/^\d{4}-\d{2}-\d{2}$/.test(t.due_date||'')).map(t=>{const delta=Math.round((Date.parse(t.due_date+'T00:00:00Z')-day)/86400000);return {key:v47NoticeKey('task',t.todo_id,t.due_date),id:t.todo_id,title:t.title||'未命名待办',dueDate:t.due_date,delta,when:delta<0?'待补办':delta===0?'今天到期':'明天到期'}}).filter(t=>t.delta<=1&&eligible(t)).sort((a,b)=>a.delta-b.delta);
  const messages=(notifs.notifications||[]).filter(n=>!n.read&&(!n.target_user_id||n.target_user_id==='ALL'||n.target_user_id===state.currentUserId)&&(!n.class_name||n.class_name==='ALL'||(state.bootstrap.classes||[]).includes(n.class_name))&&(cls==='ALL'||!n.class_name||n.class_name==='ALL'||n.class_name===cls)).sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))).map(n=>({key:v47NoticeKey('message',n.notif_id),id:n.notif_id,title:n.title||'新通知'})).filter(eligible);
  if(tasks.length)v47NoticeQueue.push({kind:'tasks',scope,items:tasks});
  if(messages.length)v47NoticeQueue.push({kind:'messages',scope,items:messages});
  v47NoticeNext();
 }finally{v47NoticeBusy=false}
}
function v47NoticeInit(root){if(state.view==='settings')v47NoticeSettings(root);if(!v47NoticeCheckTimer){v47NoticeCheckTimer=setInterval(()=>{v47NoticeNext();v47CheckNotice()},15000);document.addEventListener('visibilitychange',()=>{if(!document.hidden){v47NoticeNext();v47CheckNotice()}});document.addEventListener('close',()=>setTimeout(v47NoticeNext,180),true)}v47CheckNotice()}


function v48BucketHint(panel){panel.replaceChildren(v4el('p','点击任意柱形或分数段，下方将显示对应学生名单。','v48-drill-hint'))}
function v48BucketList(panel,chart,bucket,rows,{multi=false}={}){
 if(!panel)return;v41Hide();panel.replaceChildren();const card=v4el('section',undefined,'v48-drill');card.setAttribute('aria-label','分数段人员名单');const head=v4el('div',undefined,'v48-drill-header'),unique=new Set(rows.map(r=>r.uid)).size,hr=v4el('strong',bucket.label+' · '+(multi?rows.length+' 人次 / '+unique+' 名学生':rows.length+' 名学生'));
 const close=v4btn('收起名单',()=>{v48BucketHint(panel);chart.querySelectorAll('.hist-col').forEach(n=>{n.dataset.v48Selected='false';n.setAttribute('aria-pressed','false')})},'btn btn-ghost btn-sm');head.append(hr,close);card.append(head);
 if(rows.length){const table=v43MakeTable(multi?['学生','班级','考试','得分率']:['学生','班级','成绩','得分率'],rows.map(r=>[v4btn(r.name,async()=>{if(multi&&r.examId!==state.activeExamId)await setActiveExam(r.examId);await navigate('students',{studentUid:r.uid})},'btn btn-ghost btn-sm'),r.className||'—',multi?r.examTitle:r.score==null?'—':String(r.score)+' 分',v41Pct(r.rate)]));card.append(table)}
 else card.append(v4el('p','该分数段暂无实考学生。','section-sub'));
 if(multi)card.append(v4el('p','同一学生在不同考试中可能重复出现；名单仅来自本次所选考试。','section-sub'));
 panel.append(card);panel.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
}


function renderCurrentView(){
 const token=++v42RenderToken,root=document.getElementById('page-root');
 if(root)root.setAttribute('aria-busy','true');
 v42RenderTail=v42RenderTail.catch(()=>{}).then(async()=>{
   if(token!==v42RenderToken)return;
   await v42RenderOnce(token);
   if(token===v42RenderToken&&root){root.removeAttribute('aria-busy');root.classList.remove('v42-private-transition');root.querySelectorAll('button:not(.nav-btn):not(.seg-tab)').forEach(b=>b.classList.add('v42-action'));if(state.view==='teaching'&&state.subTab==='resources')window.v42FilterRows('resource',state.resourceSearch);if(!matchMedia('(prefers-reduced-motion: reduce)').matches){root.classList.remove('v42-arrive');void root.offsetWidth;root.classList.add('v42-arrive')}v43InstallPageTools(root);v47NoticeInit(root);window.v48Charts?.refresh(root);window.v49Feedback?.refresh(root)}
 });
 return v42RenderTail;
}
async function v42RenderOnce(token) {
  const root = document.getElementById('page-root');
  if (!root) return;
  v41Hide();
  root.innerHTML='<div class="card v42-loading" role="status"><i aria-hidden="true"></i><span>正在加载当前班级与考试数据…</span></div>';
  try {
    switch (state.view) {
      case 'dashboard': await renderUnifiedDashboard(root); break;
      case 'schedule': await renderScheduleView(root); break;
      case 'teaching': await renderTeachingView(root); break;
      case 'class-affairs': await renderClassAffairsView(root); break;
      case 'scores': await renderScoresView(root); break;
      case 'class-analysis': if(state.v44Mode==='multi')await v44RenderMulti(root);else await renderClassAnalysisView(root); break;
      case 'students': await renderStudentsView(root); break;
      case 'alerts': await renderAlertsView(root); break;
      case 'interventions': await renderInterventionsView(root); break;
      case 'communications': await renderCommunicationsView(root); break;
      case 'ai-chat': await renderAiChatView(root); break;
      case 'reports': await renderReportsView(root); break;
      case 'templates': await renderTemplatesView(root); break;
      case 'rbac': await renderRbacView(root); break;
      case 'settings': await renderSettingsView(root); break;
    }
    if(token!==v42RenderToken)return;
    try{await v4Extend(root)}catch(e){toast('新增功能：'+e.message)}
    if(token!==v42RenderToken)return;
    animateCounters(root);
    syncNavPill();
  } catch (err) {
    root.innerHTML = `<div class="card" style="border-color:var(--danger);color:var(--danger);"><strong>访问受限或加载失败：</strong>${esc(err.message)}</div>`;
  }
}

/* ==================== 1. 工作台 ==================== */
/* ==================== 2. 成绩管理（多Sheet/映射/质量报告/撤销与版本恢复/考试开关） ==================== */
async function renderScoresView(root) {
  const exams = state.bootstrap?.exams || [];
  const versions = state.bootstrap?.dataVersions || [];
  const studentsRes = state.activeExamId
    ? await api(`/api/students?examId=${encodeURIComponent(state.activeExamId)}&className=${encodeURIComponent(state.activeClass)}`)
    : { students: [] };
  const activeExam = exams.find((e) => e.exam_id === state.activeExamId);
  const participating=new Set(activeExam?.classes?.length?activeExam.classes:[activeExam?.class_name]);
  const examRoster=(studentsRes.students||[]).filter(st=>participating.has(st.class_name));
  const allowedSubs = state.bootstrap.currentUser.allowed_subjects;
  const subjects = activeExam
    ? Object.keys(activeExam.subjects || {}).filter((s) => allowedSubs.includes('*') || allowedSubs.includes(s))
    : [];

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <div class="card">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;">
          <div>
            <h2 class="section-title">成绩表导入</h2>
            <p class="section-sub">导入前核对名单、分数和考试状态，确认后保存。已有历史版本可恢复。</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <a class="btn btn-ghost btn-sm" href="/api/import/template">下载标准模板 (.xlsx)</a>
            ${state.lastUndoVersionId ? `<button class="btn btn-danger btn-sm" onclick="window.app.restoreVersion('${esc(state.lastUndoVersionId)}')">撤销刚才导入</button>` : ''}
            <button class="btn btn-green btn-sm" onclick="window.app.promptCreateClass()">+ 新建班级</button>
          </div>
        </div>

        <div id="import-dropzone" class="dropzone" onclick="window.app.v42ImportPick()">
          <input id="score-file-input" type="file" accept=".xlsx,.csv" style="display:none;" onchange="window.app.handleFileSelect(this.files[0])" />
          <div style="font-weight:700;color:var(--blue);font-size:14px;">选择或拖入 Excel (.xlsx) / CSV 成绩表</div>
          <div style="font-size:12px;color:var(--ink-3);margin-top:4px;">支持横表多科、纵表单科和小题得分列；不支持宏工作簿。</div>
        </div>
        <div id="import-preview-container" style="margin-top:14px;"></div>
      </div>

      <!-- 考试管理与参与规则开关 + 历史版本恢复 -->
      <div class="grid grid-main-split" style="align-items:start;">
        <div class="card">
          <h2 class="section-title" style="margin-bottom:10px;">考试批次与分析参与规则（${exams.length} 次）</h2>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${exams.map((e) => `
              <div class="inset" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;${e.exam_id === state.activeExamId ? 'border-color:var(--blue);background:var(--blue-soft);' : ''}">
                <div>
                  <strong style="font-size:13px;cursor:pointer;" onclick="window.app.setActiveExam('${esc(e.exam_id)}')">${esc(e.title)}</strong>
                  <span class="pill pill-muted">${esc(e.exam_type || '月考')}</span>
                  <div style="font-size:11.5px;color:var(--ink-3);margin-top:2px;">${esc(e.exam_date)} · ${esc((e.classes || [e.class_name]).join(' / '))}</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;">
                  <label style="cursor:pointer;"><input type="checkbox" ${e.include_in_trend !== false ? 'checked' : ''} onchange="window.app.toggleExamFlag('${esc(e.exam_id)}','include_in_trend',this.checked)"/> 趋势</label>
                  <label style="cursor:pointer;"><input type="checkbox" ${e.include_in_term_summary !== false ? 'checked' : ''} onchange="window.app.toggleExamFlag('${esc(e.exam_id)}','include_in_term_summary',this.checked)"/> 学期汇总</label>
                  <label style="cursor:pointer;"><input type="checkbox" ${e.allow_cross_exam_compare !== false ? 'checked' : ''} onchange="window.app.toggleExamFlag('${esc(e.exam_id)}','allow_cross_exam_compare',this.checked)"/> 跨考对比</label>
                  <button class="btn btn-danger btn-sm" onclick="window.app.deleteExam('${esc(e.exam_id)}','${esc(e.title)}')">删除</button>
                </div>
              </div>
            `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无考试</div>'}
          </div>
        </div>

        <div class="card">
          <h2 class="section-title" style="margin-bottom:10px;">数据版本记录与一键恢复（${versions.length}）</h2>
          <div style="display:flex;flex-direction:column;gap:7px;max-height:260px;overflow-y:auto;">
            ${versions.slice(0, 8).map((v) => `
              <div class="inset" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <div style="font-weight:600;font-size:12.5px;">${esc(v.label)}</div>
                  <div style="font-size:11px;color:var(--ink-3);" class="tabular">${esc(v.created_at.replace('T', ' ').slice(0, 19))} · ${v.exam_count}考 / ${v.score_count}条</div>
                </div>
                <button class="btn btn-ghost btn-sm" onclick="window.app.restoreVersion('${esc(v.version_id)}')">恢复</button>
              </div>
            `).join('') || '<div class="inset" style="color:var(--ink-3);">暂无历史快照</div>'}
          </div>
        </div>
      </div>

      ${activeExam ? `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
            <div>
              <h2 class="section-title">「${esc(activeExam.title)}」授权成绩明细（点击单元格可在线修正）</h2>
              <p class="section-sub">支持修正分数或考试状态；上传证明并经管理员批准后，所有图表自动重算。</p>
            </div>
            <span class="pill pill-blue tabular">${examRoster.length} 名考试班级学生</span>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr><th>学号</th><th>姓名</th><th>班级</th>${subjects.map((s) => `<th class="num">${esc(s)}(${activeExam.subjects[s]})</th>`).join('')}<th class="num">综合得分率</th><th>操作</th></tr>
              </thead>
              <tbody>
                ${examRoster.map((st) => `
                  <tr>
                    <td class="tabular" style="color:var(--ink-3);">${esc(st.student_no)}</td>
                    <td><strong>${esc(st.real_name)}</strong></td>
                    <td>${esc(st.class_name)}</td>
                    ${subjects.map((sub) => {
                      const c = st.subjects[sub];
                      if(!c)return `<td class="num"><button class="btn btn-ghost btn-sm" style="color:var(--ink-3)" onclick="window.app.v45OpenWizard('${esc(activeExam.exam_id)}',2)">未录入</button></td>`;
                      const label = c.status !== 'PRESENT' ? (c?.status === 'EXEMPT' ? '免考' : c?.status === 'NO_SUBMIT' ? '未交卷' : '缺考') : c.score;
                      return `<td class="num"><button class="btn btn-ghost btn-sm tabular" style="min-width:52px;${typeof label === 'string' ? 'color:var(--warn);' : ''}" onclick="window.app.editCellScore('${esc(activeExam.exam_id)}','${esc(st.student_uid)}','${esc(st.real_name)}','${esc(sub)}','${label}',${activeExam.subjects[sub]})">${label}</button></td>`;
                    }).join('')}
                    <td class="num"><strong>${st.compositeRate !== null ? st.compositeRate + '%' : '—'}</strong></td>
                    <td><button class="btn btn-ghost btn-sm" onclick="window.app.navigate('students',{studentUid:'${esc(st.student_uid)}'})">档案</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  const dz = document.getElementById('import-dropzone');
  if (dz) {
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); if (e.dataTransfer.files?.[0]) handleFileSelect(e.dataTransfer.files[0]); });
  }
  if (state.importPreview) renderImportPreviewBox();
}

async function handleFileSelect(file, sheetName = null, customMapping = null) {
  if (!file) return;
  state.importFile = file;
  const fd = new FormData();
  fd.append('file', file);
  if (sheetName) fd.append('sheetName', sheetName);
  if (customMapping) fd.append('customMapping', JSON.stringify(customMapping));
  try {
    state.importPreview = await api('/api/import/preview', { method: 'POST', body: fd });
    renderImportPreviewBox();
    toast(`已解析「${file.name}」（工作表：${state.importPreview.sheetName}，表头第 ${state.importPreview.headerRowIndex} 行）`);
  } catch (err) {
    toast(err.message);
  }
}

function renderImportPreviewBox() {
  const box = document.getElementById('import-preview-container');
  const pv = state.importPreview;
  if (!box || !pv) return;
  const qr = pv.qualityReport;
  const subs = pv.mapping.subjects;

  box.innerHTML = `
    <div class="inset" style="border-color:var(--blue);background:#f8fbff;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
        <div>
          <strong>数据质量报告与预览：${esc(pv.fileName)}</strong>
          <div style="font-size:12px;color:var(--ink-2);margin-top:3px;">
            总记录 ${qr.totalRows} · 拟导入 ${qr.readyToImport} · 待修正 ${qr.needsFixCount} · 重复 ${qr.duplicateRows} · 异常分 ${qr.anomalyCells} · 缺考/免考 ${qr.absentCells} · 新增学生 ${qr.unmatchedOrNewStudents} · 转班 ${qr.transferredStudents}${qr.injectionWarnings ? ` · 已中和注入风险 ${qr.injectionWarnings}` : ''}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${pv.sheetNames.length > 1 ? `<select class="select" onchange="window.app.handleFileSelect(window.app._file(), this.value)">${pv.sheetNames.map((sn) => `<option value="${esc(sn)}" ${sn === pv.sheetName ? 'selected' : ''}>工作表: ${esc(sn)}</option>`).join('')}</select>` : ''}
          <input id="imp-exam-title" class="input" value="${esc(pv.defaultExamTitle)}" placeholder="考试名称" />
          <input id="imp-exam-date" class="input" type="date" value="${esc(pv.defaultExamDate)}" />
          <select id="imp-exam-type" class="select"><option>月考</option><option>期中</option><option>期末</option><option>单元测</option><option>摸底考</option></select>
          <button class="btn btn-primary btn-sm" onclick="window.app.commitImport()">确认入库</button>
          <button class="btn btn-ghost btn-sm" onclick="window.app.cancelImport()">取消</button>
        </div>
      </div>

      <!-- 手动字段映射条 -->
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;font-size:12px;align-items:center;">
        <span style="color:var(--ink-3);">字段映射：</span>
        <label>姓名列 <select id="map-name" class="select" style="padding:3px 6px;" onchange="window.app.remapImport()">${pv.headers.map((h) => `<option ${h === pv.mapping.nameCol ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></label>
        <label>学号列 <select id="map-no" class="select" style="padding:3px 6px;" onchange="window.app.remapImport()"><option value="">(自动)</option>${pv.headers.map((h) => `<option ${h === pv.mapping.studentNoCol ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></label>
        <label>班级列 <select id="map-cls" class="select" style="padding:3px 6px;" onchange="window.app.remapImport()"><option value="">(默认)</option>${pv.headers.map((h) => `<option ${h === pv.mapping.classCol ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></label>
      </div>

      ${qr.confirmItems.length ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">${qr.confirmItems.map((c) => `<span class="pill pill-warn">${esc(c)}</span>`).join('')}</div>` : '<div class="pill pill-green" style="margin-bottom:10px;">数据体检全部通过</div>'}

      <div class="table-wrap" style="max-height:300px;overflow-y:auto;">
        <table class="data-table">
          <thead><tr><th>导入</th><th>行号</th><th>姓名</th><th>班级</th>${subs.map((s) => `<th class="num">${esc(s.subject)}(${s.fullScore})</th>`).join('')}</tr></thead>
          <tbody>
            ${pv.rows.map((r, rIdx) => `
              <tr style="${r.isDuplicate ? 'background:var(--warn-soft);' : ''}">
                <td><input type="checkbox" ${r.include ? 'checked' : ''} onchange="window.app.toggleImportRow(${rIdx}, this.checked)"/></td>
                <td class="tabular">${r.rowNo}</td>
                <td>${esc(r.realName)} ${r.matchStatus === 'NEW' ? '<span class="pill pill-blue">新</span>' : r.matchStatus === 'TRANSFERRED' ? '<span class="pill pill-warn">转班</span>' : ''}</td>
                <td>${esc(r.className)}</td>
                ${subs.map((s) => {
                  const c = r.subjectCells[s.subject];
                  const bad = c.status === 'ANOMALY' || c.status === 'INVALID';
                  const v = c.status === 'PRESENT' ? c.score : (c.status === 'EXEMPT' ? '免考' : c.status === 'NO_SUBMIT' ? '未交卷' : c.status === 'ABSENT' ? '缺考' : c.raw);
                  return `<td class="num"><input class="input tabular" style="width:72px;padding:3px 6px;text-align:right;${bad ? 'border-color:var(--danger);background:var(--danger-soft);' : ''}" value="${esc(v)}" onchange="window.app.updateImportCell(${rIdx},'${esc(s.subject)}',this.value)"/></td>`;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function remapImport() {
  if (!state.importFile) return;
  handleFileSelect(state.importFile, state.importPreview?.sheetName, {
    nameCol: document.getElementById('map-name')?.value || null,
    studentNoCol: document.getElementById('map-no')?.value || null,
    classCol: document.getElementById('map-cls')?.value || null
  });
}

function toggleImportRow(idx, checked) { if (state.importPreview?.rows[idx]) state.importPreview.rows[idx].include = checked; }
function updateImportCell(rIdx, subject, rawVal) {
  const cell = state.importPreview?.rows[rIdx]?.subjectCells?.[subject];
  if (!cell) return;
  const t = String(rawVal || '').trim();
  if (!t || t === '缺考' || t === '-') { cell.status = 'ABSENT'; cell.score = null; }
  else if (t === '免考') { cell.status = 'EXEMPT'; cell.score = null; }
  else if (t === '未交卷') { cell.status = 'NO_SUBMIT'; cell.score = null; }
  else {
    const n = Number(t);
    cell.status = Number.isNaN(n) ? 'INVALID' : (n < 0 || n > cell.fullScore ? 'ANOMALY' : 'PRESENT');
    cell.score = Number.isNaN(n) ? null : n;
  }
}

async function commitImport() {
  if (!state.importPreview) return;
  try {
    const res = await api('/api/import/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: state.importPreview.fileName,
        sheetName: state.importPreview.sheetName,
        examTitle: document.getElementById('imp-exam-title')?.value?.trim() || state.importPreview.defaultExamTitle,
        examDate: document.getElementById('imp-exam-date')?.value || state.importPreview.defaultExamDate,
        examType: document.getElementById('imp-exam-type')?.value || '月考',
        subjectsMeta: state.importPreview.mapping.subjects,
        rows: state.importPreview.rows
      })
    });
    state.lastUndoVersionId = res.undoVersionId;
    state.importPreview = null;
    state.activeExamId = res.importedExams[res.importedExams.length - 1]?.exam_id || state.activeExamId;
    await refreshBootstrap();
    await renderCurrentView();
    toast(`导入成功！共入库 ${res.totalScoreRecords} 条成绩，支持随时点击「撤销刚才导入」`);
  } catch (err) { toast(err.message); }
}

function cancelImport() { state.importPreview = null; const b = document.getElementById('import-preview-container'); if (b) b.innerHTML = ''; }
async function restoreVersion(versionId) {
  if (!window.confirm('确定恢复到该历史数据版本吗？')) return;
  const res = await api(`/api/versions/${encodeURIComponent(versionId)}/restore`, { method: 'POST' });
  state.lastUndoVersionId = null;
  await refreshBootstrap();
  await renderCurrentView();
  toast(`已恢复至版本「${res.restored.label}」`);
}
async function toggleExamFlag(examId, field, checked) {
  await api(`/api/exams/${encodeURIComponent(examId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: checked }) });
  await refreshBootstrap();
  toast('考试分析参与规则已更新');
}

async function v41CorrectionDialog({name,subject,curVal,fullScore,examTitle}){
 return new Promise(resolve=>{
 const d=v4el('dialog',undefined,'v41-correction v42-glass-dialog');d.setAttribute('aria-labelledby','v41-form-title');
 const form=v4el('form');form.noValidate=true;
 const head=v4el('div',undefined,'v41-head'),title=v4el('h2','申请成绩修正');title.id='v41-form-title';
 head.append(title,v4el('p',name+' · '+subject+' · '+examTitle),v4el('p','① 填写新成绩   ② 上传证明   ③ 管理员审核后生效'));
 const compare=v4el('div',undefined,'v41-compare'),old=v4el('div'),next=v4el('div');
 old.append(v4el('small','原成绩（当前生效）'),v4el('strong',String(curVal)),v4el('p','满分 '+fullScore+' 分'));const live=v4el('strong','—'),delta=v4el('p','待填写');next.append(v4el('small','申请修正为'),live,delta);compare.append(old,next);
 function field(label,control){const wrap=v4el('label',undefined,'v41-field');wrap.append(v4el('span',label),control);return wrap}
 const status=v4el('select',undefined,'select'),labels={PRESENT:'正常成绩',ABSENT:'缺考',EXEMPT:'免考',NO_SUBMIT:'未交卷'};
 Object.entries(labels).forEach(([k,v])=>{const o=v4el('option',v);o.value=k;status.append(o)});
 const score=v4el('input');score.type='number';score.step='any';score.min=0;score.max=fullScore;score.placeholder='请输入 0–'+fullScore+' 分';score.value=String(curVal).trim()!==''&&Number.isFinite(Number(curVal))?curVal:'';
 const statusField=field('修正后的成绩状态',status),scoreField=field('新成绩（分）',score);
 const reason=v4el('textarea');reason.placeholder='例如：登分时漏加了第 18 题的得分。';reason.required=true;reason.maxLength=1000;
 const file=v4el('input');file.type='file';file.accept='.pdf,.png,.jpg,.jpeg,.doc,.docx,.txt,.csv,.xlsx';const evidence=v4el('div',undefined,'v41-evidence');const fileName=v4el('p','未选择文件');evidence.append(v4el('strong','证明材料（必填）'),v4el('p','上传订正后的试卷、评分记录等，单个文件不超过 350 KB。'),file,fileName);
 const error=v4el('p','','v41-error');error.setAttribute('role','alert');const foot=v4el('div',undefined,'v41-foot'),cancel=v4btn('取消',()=>finish(null),'btn btn-ghost'),submit=v4el('button','提交审核','btn btn-primary');submit.type='submit';foot.append(v4el('p','审核前原成绩不变。'),cancel,submit);
 function refresh(){const x=score.value.trim(),isScore=status.value==='PRESENT';scoreField.hidden=!isScore;scoreField.style.display=isScore?'grid':'none';score.disabled=!isScore;live.textContent=isScore?(x===''?'—':x+' 分'):labels[status.value];let oldValid=String(curVal).trim()!==''&&Number.isFinite(Number(curVal));delta.textContent=isScore&&x!==''&&oldValid?'变化 '+(Number(x)-Number(curVal)>0?'+':'')+(Number(x)-Number(curVal)).toFixed(1)+' 分':'审核通过后生效';error.textContent=''}
 status.value=({缺考:'ABSENT',免考:'EXEMPT',未交卷:'NO_SUBMIT'}[curVal]||'PRESENT');status.onchange=refresh;score.oninput=refresh;file.onchange=()=>{fileName.textContent=file.files[0]?.name||'未选择文件';error.textContent=''};refresh();
 let done=false;function finish(value){if(done)return;done=true;d.close();d.remove();resolve(value)}
 d.addEventListener('cancel',e=>{e.preventDefault();finish(null)});
 form.onsubmit=e=>{e.preventDefault();if(submit.disabled)return;const s=score.value.trim(),f=file.files[0];if(status.value==='PRESENT'&&(!s||!Number.isFinite(Number(s))||Number(s)<0||Number(s)>fullScore)){error.textContent='请输入 0–'+fullScore+' 之间的有效成绩。';score.focus();return}if(!reason.value.trim()){error.textContent='请填写修正原因。';reason.focus();return}if(!f||f.size>350*1024){error.textContent='请选择不超过 350 KB 的证明文件。';file.focus();return}submit.disabled=true;submit.textContent='正在读取证明…';const reader=new FileReader();reader.onerror=()=>{submit.disabled=false;submit.textContent='提交审核';error.textContent='文件读取失败，请重新选择。'};reader.onload=()=>finish({score:status.value==='PRESENT'?Number(s):null,status:status.value,reason:reason.value.trim(),proof:{data:String(reader.result),name:f.name,size:f.size,type:f.type}});reader.readAsDataURL(f)};
 form.append(head,compare,statusField,scoreField,field('修正原因（必填）',reason),evidence,error,foot);d.append(form);document.body.append(d);d.showModal();
 })
}


async function editCellScore(examId, studentUid, name, subject, curVal, fullScore) {
 const examTitle=state.bootstrap.exams.find(e=>e.exam_id===examId)?.title||'当前考试';
 const value=await v41CorrectionDialog({name,subject,curVal,fullScore,examTitle});
 if(!value)return;
 try{await api('/api/v4/corrections',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({examId,studentUid,subject,...value})});await renderCurrentView();toast('已提交修正申请，原成绩保留');}catch(e){toast(e.message)}
}

async function deleteExam(examId, title) {
  if (!window.confirm(`确定删除考试「${title}」吗？`)) return;
  await api(`/api/exams/${encodeURIComponent(examId)}`, { method: 'DELETE' });
  await refreshBootstrap(); await renderCurrentView();
  toast(`已删除「${title}」`);
}


/* ==================== 3. 班级分析（四分位 + 箱线图 + 钻取 + 5段报告 + 跨班对比） ==================== */
async function renderClassAnalysisView(root) {
  const permitted=v44AvailableExams();if(!permitted.some(e=>e.exam_id===state.activeExamId))state.activeExamId=permitted.at(-1)?.exam_id||null;
  state.trendFilter='ALL';
  if (!state.activeExamId) { root.innerHTML = '<div class="card">暂无考试数据。</div>'; return; }
  const analysis = await api(`/api/analysis/class?examId=${encodeURIComponent(state.activeExamId)}&subject=${encodeURIComponent(state.focusSubject)}&className=${encodeURIComponent(state.activeClass)}&trendFilter=ALL`);
  if(analysis.empty||!analysis.overview){root.innerHTML='<div class="card">暂无考试成绩，请先在成绩管理中导入。</div>';v43Snapshot=null;return}
  const ov=analysis.overview;
  const historyPoints=v46ChartSource(analysis,state.focusSubject,permitted,{limit:8});
  analysis.examTrends=[{exam_id:analysis.exam.exam_id,title:analysis.exam.title,exam_date:analysis.exam.exam_date,avgRate:ov.mode==='all'?ov.avgRate:null,hasData:ov.presentCount>0,subjects:Object.fromEntries(analysis.subjectStats.filter(x=>x.presentCount>0).map(x=>[x.subject,{avgRate:x.avgRate}]))}];
  analysis.structuredReport.trends='本次统计仅使用所选考试，历史折线只作参考，不计入本次统计或导出。';
  const filteredHeat=analysis.heatmap.filter(r=>state.trendFilter==='UP'?r.deltaPrev>0:state.trendFilter==='DOWN'?r.deltaPrev<0:true);
  const subjects = analysis.subjectStats.map((s) => s.subject);
  const canCompare = state.bootstrap.currentUser.perms.canCompareClasses && state.bootstrap.classes.length > 1;
  const cmp = canCompare ? await api(`/api/analysis/compare-classes?examId=${encodeURIComponent(state.activeExamId)}&subject=${encodeURIComponent(state.focusSubject)}`).catch(() => null) : null;

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <!-- 筛选条 -->
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
          <button class="btn btn-sm ${state.focusSubject === 'ALL' ? 'btn-primary' : 'btn-ghost'}" onclick="window.app.setFocusSubject('ALL')">全科综合</button>
          ${subjects.map((s) => `<button class="btn btn-sm ${state.focusSubject === s ? 'btn-primary' : 'btn-ghost'}" onclick="window.app.setFocusSubject('${esc(s)}')">${esc(s)}</button>`).join('')}
          <select class="select" style="font-size:12px;padding:4px 8px;margin-left:6px;" onchange="window.app.setTrendFilter(this.value)">
            <option value="ALL" ${state.trendFilter === 'ALL' ? 'selected' : ''}>全部趋势</option>
            <option value="UP" ${state.trendFilter === 'UP' ? 'selected' : ''}>仅看较上次进步</option>
            <option value="DOWN" ${state.trendFilter === 'DOWN' ? 'selected' : ''}>仅看较上次下降</option>
          </select>
          <label style="font-size:12px;color:var(--ink-2);display:flex;align-items:center;gap:4px;margin-left:4px;cursor:pointer;">
            <input type="checkbox" ${state.showScaleConversion ? 'checked' : ''} onchange="window.app.toggleScaleConversion(this.checked)"/> 显示标准分/百分位/等级
          </label>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-ghost btn-sm" onclick="window.app.exportHeatmapCsv()">导出当前表 CSV</button>
          <a class="btn btn-primary btn-sm" href="${authHref(`/api/reports/export?type=${state.focusSubject === 'ALL' ? 'class_quality' : 'subject_quality'}&examId=${encodeURIComponent(analysis.exam.exam_id)}&className=${encodeURIComponent(state.activeClass)}&subject=${encodeURIComponent(state.focusSubject)}&format=pdf`)}">导出 PDF</a>
        </div>
      </div>

      <!-- 核心指标含四分位与目标达成率 -->
      <div class="grid grid-4">
        <div class="kpi-card"><div class="kpi-label">平均分 / 平均得分率</div><div class="kpi-val tabular">${ov.avg} <span style="font-size:14px;color:var(--blue);">(${ov.avgRate}%)</span></div><div class="kpi-sub tabular">实考 ${ov.presentCount} 人 · 缺考/免考 ${ov.absentCount}${ov.mode==='all'?' 人次':' 人'}</div></div>
        <div class="kpi-card"><div class="kpi-label">中间一半学生的成绩范围（低端 / 中间 / 高端${ov.mode === 'all' ? ' · 得分率' : ''}）</div><div class="kpi-val tabular" style="font-size:19px;">${ov.q1}${ov.mode === 'all' ? '%' : ''} / ${ov.median}${ov.mode === 'all' ? '%' : ''} / ${ov.q3}${ov.mode === 'all' ? '%' : ''}</div><div class="kpi-sub tabular">最高 ${ov.max} · 最低 ${ov.min} · 成绩分散程度：${ov.stdDev}</div></div>
        <div class="kpi-card"><div class="kpi-label">及格率 / 优秀率 / 低分率</div><div class="kpi-val tabular" style="font-size:19px;color:var(--green);">${ov.passRate}% / ${ov.excellentRate}%</div><div class="kpi-sub tabular">低分率 ${ov.lowRate}%</div></div>
        <div class="kpi-card"><div class="kpi-label">阶段目标达成比例</div><div class="kpi-val tabular" style="color:var(--blue);">${ov.targetAchievedRate}%</div><div class="kpi-sub">目标得分率线 ≥ ${state.bootstrap.settings.analysisRules.targetScoreRate}%</div></div>
      </div>

      <!-- 图表组 1：可点击下钻柱状图 + 历次折线图 -->
      <div class="grid grid-2">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div><h2 class="section-title">分数段分布（点击查看学生）</h2><p class="section-sub">来源：${esc(analysis.exam.title)} · 按人数统计</p></div>
          </div>
          <div id="ca-hist"></div>
          <div id="ca-drill-box" style="margin-top:10px;"></div>
        </div>
        <div class="card">
          <h2 class="section-title">历次考试得分趋势</h2>
          <p class="section-sub">${state.focusSubject === 'ALL' ? '全科得分率走势' : `${esc(state.focusSubject)}得分率走势`}</p>
          <div id="ca-trend"></div>
        </div>
      </div>

      <!-- 图表组 2：箱线图 + 学科雷达图 -->
      <div class="grid grid-2">
        <div class="card">
          <h2 class="section-title">各科成绩集中程度（得分率 %）</h2>
          <p class="section-sub">蓝色区域为中间一半学生的得分范围，绿线为中间成绩，虚线为60%参考线；悬停查看具体数值</p>
          <div id="ca-box" style="margin-top:6px;"></div>
        </div>
        <div class="card">
          <h2 class="section-title">学科表现对比</h2>
          <p class="section-sub">优势：${esc(analysis.strongestSubjects.map((s) => s.subject).join('、') || '—')} · 需加强：${esc(analysis.weakestSubjects.map((s) => s.subject).join('、') || '—')}</p>
          <div id="ca-radar" style="margin-top:6px;"></div>
        </div>
      </div>

      ${cmp ? `
        <div class="card">
          <h2 class="section-title" style="margin-bottom:8px;">跨班级学科表现对比（年级组长/管理员专属视图）</h2>
          <div class="table-wrap"><table class="data-table"><thead><tr><th>班级</th><th class="num">实考/缺考</th><th class="num">均分</th><th class="num">平均得分率</th><th class="num">中位数</th><th class="num">标准差</th><th class="num">及格率</th><th class="num">优秀率</th></tr></thead><tbody>
            ${cmp.classes.map((c) => `<tr><td><strong>${esc(c.className)}</strong></td><td class="num">${c.presentCount}/${c.absentCount}</td><td class="num">${c.avg}</td><td class="num"><strong>${c.avgRate}%</strong></td><td class="num">${c.median}</td><td class="num">${c.stdDev}</td><td class="num">${c.passRate}%</td><td class="num">${c.excellentRate}%</td></tr>`).join('')}
          </tbody></table></div>
        </div>
      ` : ''}

      <!-- 5 段式中文班级学情分析报告 -->
      <div class="card">
        <h2 class="section-title" style="margin-bottom:10px;">中文班级学情分析报告（明确区分事实、趋势、现象、建议与限制）</h2>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;color:var(--ink-2);">
          <div class="inset"><strong>1. 数据事实：</strong>${esc(analysis.structuredReport.facts)}</div>
          <div class="inset"><strong>2. 变化趋势：</strong>${esc(analysis.structuredReport.trends)}</div>
          <div class="inset"><strong>3. 可能需要关注的现象：</strong>${esc(analysis.structuredReport.phenomena)}</div>
          <div class="inset" style="border-left:3px solid var(--green);"><strong>4. 可执行的教学建议：</strong>${esc(analysis.structuredReport.suggestions)}</div>
          <div class="inset" style="color:var(--ink-3);"><strong>5. 当前分析的限制：</strong>${esc(analysis.structuredReport.limitations)}</div>
        </div>
      </div>

      <!-- 热力图（含可选 Z-score / 百分位 / 等级转换） -->
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
          <div>
            <h2 class="section-title">学生成绩明细（点击姓名查看档案）</h2>
            ${state.showScaleConversion ? `<p class="section-sub">${esc(analysis.scaleConversionRule)}</p>` : '<p class="section-sub">深绿≥88% · 蓝78-87% · 黄60-77% · 红&lt;60% · 灰为缺考/免考</p>'}
          </div>
        </div>
        <div class="table-wrap" style="max-height:420px;overflow-y:auto;">
          <table class="data-table">
            <thead><tr><th>姓名</th><th>班级</th><th class="num">综合率</th>${state.showScaleConversion ? '<th class="num">标准分Z</th><th class="num">百分位</th><th>等级</th>' : ''}${subjects.map((s) => `<th style="text-align:center;">${esc(s)}</th>`).join('')}</tr></thead>
            <tbody>
              ${filteredHeat.map((r) => `
                <tr>
                  <td><button class="btn btn-ghost btn-sm" onclick="window.app.navigate('students',{studentUid:'${esc(r.student_uid)}'})">${esc(r.real_name)}</button></td>
                  <td>${esc(r.class_name)}</td>
                  <td class="num"><strong>${r.compositeRate}%</strong></td>
                  ${state.showScaleConversion ? `<td class="num">${r.zScore}</td><td class="num">P${r.percentile}</td><td><span class="pill pill-muted">${esc(r.gradeLevel.slice(0, 4))}</span></td>` : ''}
                  ${r.cells.map((c) => `<td style="text-align:center;"><span class="hm-cell" style="${heatmapCellStyle(c.rate, c.status)}">${c.status==='PRESENT'?c.score:({EXEMPT:'免考',ABSENT:'缺考',NO_SUBMIT:'未交卷',MISSING:'未录入'}[c.status]||'未记录')}</span></td>`).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  window.__lastHeatmap = { subjects, rows: filteredHeat, title: analysis.exam.title };
  const v48Hist=document.getElementById('ca-hist'),v48Panel=document.getElementById('ca-drill-box');if(v48Panel)v48BucketHint(v48Panel);
  renderHistogram(v48Hist, analysis.distribution, {
    onBucketClick: bucket => {const rows=(bucket.students||[]).map(st=>({uid:st.student_uid,name:st.real_name,className:analysis.heatmap?.find(x=>x.student_uid===st.student_uid)?.class_name||'',score:st.score,rate:st.rate}));v48BucketList(v48Panel,v48Hist,bucket,rows)}
  });
  const trendPts = analysis.examTrends.map((t) => ({ title: t.title, val: state.focusSubject === 'ALL' ? (t.hasData===false?null:t.avgRate) : t.subjects[state.focusSubject]?.avgRate })).filter(t=>t.val!=null&&Number.isFinite(Number(t.val)));
  renderTrendLine(document.getElementById('ca-trend'), trendPts, { labelKey: 'title', valueKey: 'val', unit: '%', color: 'var(--blue)' });
  renderBoxPlot(document.getElementById('ca-box'), analysis.boxPlots);
  renderRadarChart(document.getElementById('ca-radar'), analysis.subjectStats.map((s) => ({ label: s.subject, value: s.avgRate })));
  v41ClassInspect(root,{...analysis,heatmap:filteredHeat},trendPts);
  const filterLabel=({ALL:'全部学生',UP:'较上次进步',DOWN:'较上次下降'})[state.trendFilter]||'全部学生';
  v43Snapshot={mode:'single',key:v43ScopeKey(),analysis,historyPoints,subject:state.focusSubject,scope:state.activeClass==='ALL'?'全部授权班级（'+state.bootstrap.classes.length+'班）':state.activeClass,filter:state.trendFilter,filterLabel,nameSearch:String(state.v43NameSearch||'').trim().toLowerCase(),trendPts};

}

function exportHeatmapCsv() {
  const hm = window.__lastHeatmap;
  if (!hm) return;
  downloadTableCsv(`${hm.title}_热力图明细.csv`, ['姓名', '班级', '综合得分率(%)', ...hm.subjects], hm.rows.map((r) => [r.real_name, r.class_name, r.compositeRate, ...r.cells.map((c) => (c.status === 'PRESENT' ? c.score : c.status))]));
  toast('已导出热力图数据 CSV');
}

/* ==================== 4. 学生档案（含阶段目标跟踪 + 干预与沟通记录） ==================== */
async function renderStudentsView(root) {
  const { students } = await api('/api/students?examId=' + encodeURIComponent(state.activeExamId || '') + '&className=' + encodeURIComponent(state.activeClass));
  if (!students.length) {
    root.innerHTML = '<div class="card" style="text-align:center;padding:36px;"><h2 class="section-title">当前授权范围内暂无学生档案</h2><p class="section-sub" style="margin-bottom:14px;">可以手动添加学生，或直接前往「成绩管理」批量导入成绩表自动建立档案。</p><div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;"><button class="btn btn-primary btn-sm" onclick="window.app.promptAddStudent()">+ 添加学生</button><button class="btn btn-green btn-sm" onclick="window.app.promptCreateClass()">+ 新建班级</button><button class="btn btn-ghost btn-sm" onclick="window.app.navigate(\'scores\')">前往成绩管理</button></div></div>';
    return;
  }
  if (!state.activeExamId) {
    root.innerHTML = '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;"><div><h2 class="section-title">学生花名册（' + students.length + ' 人）</h2><p class="section-sub">录入考试成绩后，每位学生将自动生成多科趋势、均衡度与知识点档案。</p></div><div style="display:flex;gap:8px;"><button class="btn btn-primary btn-sm" onclick="window.app.promptAddStudent()">+ 添加学生</button><button class="btn btn-ghost btn-sm" onclick="window.app.navigate(\'scores\')">新建考试</button></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>学号</th><th>姓名</th><th>班级</th></tr></thead><tbody>' + students.map((s) => '<tr><td class="tabular">' + esc(s.student_no) + '</td><td><strong>' + esc(s.real_name) + '</strong></td><td>' + esc(s.class_name) + '</td></tr>').join('') + '</tbody></table></div></div>';
    return;
  }
  if (!state.selectedStudentUid || !students.some((s) => s.student_uid === state.selectedStudentUid)) state.selectedStudentUid = students[0].student_uid;

  const filtered = students.filter((s) => !state.studentSearch || (s.real_name+' '+s.student_no+' '+s.class_name).toLowerCase().includes(state.studentSearch.trim().toLowerCase()));
  const prof = await api(`/api/students/${encodeURIComponent(state.selectedStudentUid)}?examId=${encodeURIComponent(state.activeExamId)}`);
  if (prof.insufficientData) {
 root.innerHTML=`<div class="grid grid-roster-split"><div class="card"><div class="v42-searchbar"><input class="input" placeholder="搜索姓名或学号…" value="${esc(state.studentSearch)}" oninput="window.app.filterStudents(this.value)"/></div><span class="v42-search-count" data-v42-count="student"></span><div style="max-height:540px;overflow:auto">${students.map(st=>`<button class="nav-btn ${st.student_uid===state.selectedStudentUid?'active':''}" data-v42-student="${esc(st.real_name+' '+st.student_no+' '+st.class_name)}" onclick="window.app.selectStudent('${esc(st.student_uid)}')">${esc(st.real_name)} · ${esc(st.class_name)}</button>`).join('')}<p class="v42-empty" data-v42-empty="student" hidden>没有匹配学生</p></div></div><div class="card"><h2 class="section-title">${esc(prof.student.real_name)} · 本次暂无有效成绩</h2><p class="section-sub">${esc(prof.message)}</p><p>未将缺考或免考按0分处理，也不拿历史分数替代本次考试。</p><label>切换考试 <select class="select" onchange="window.app.setActiveExam(this.value)">${state.bootstrap.exams.map(e=>`<option value="${esc(e.exam_id)}" ${e.exam_id===state.activeExamId?'selected':''}>${esc(e.title)}</option>`).join('')}</select></label><div id="stu-trend-chart" style="max-width:460px"></div></div></div>`;
 window.v42FilterRows('student',state.studentSearch);renderTrendLine(document.getElementById('stu-trend-chart'),prof.history||[],{labelKey:'title',valueKey:'compositeRate',unit:'%'});return;
 }

  root.innerHTML = `
    <div class="grid grid-roster-split" style="align-items:start;">
      <div class="card" style="padding:14px;">
        <input class="input" style="width:100%;margin-bottom:10px;" placeholder="搜索姓名或学号…" value="${esc(state.studentSearch)}" oninput="window.app.filterStudents(this.value)" /><div class="v42-search-count" data-v42-count="student">显示 ${filtered.length} / ${students.length} 项</div><label class="section-sub">考试 <select class="select" style="width:100%;margin-bottom:9px" onchange="window.app.setActiveExam(this.value)">${state.bootstrap.exams.map(e=>`<option value="${esc(e.exam_id)}" ${e.exam_id===state.activeExamId?'selected':''}>${esc(e.title)}</option>`).join('')}</select></label><p class="v42-empty" data-v42-empty="student" ${filtered.length?'hidden':''}>没有匹配学生</p>
        <div style="display:flex;flex-direction:column;gap:4px;max-height:660px;overflow-y:auto;">
          ${students.map((s) => `
            <button data-v42-student="${esc(s.real_name+' '+s.student_no+' '+s.class_name)}" ${filtered.includes(s)?'':'hidden'} onclick="window.app.selectStudent('${esc(s.student_uid)}')" class="nav-btn ${s.student_uid === state.selectedStudentUid ? 'active' : ''}" style="padding:8px 10px;">
              <div>
                <div style="font-weight:700;font-size:13px;">${esc(s.real_name)} <span style="font-weight:400;font-size:11px;color:var(--ink-3);">${esc(s.class_name)}</span></div>
                <div style="font-size:11.5px;color:var(--ink-3);" class="tabular">综合 ${s.compositeRate ?? '—'}% ${s.deltaRate !== null ? `(${s.deltaRate >= 0 ? '+' : ''}${s.deltaRate}%)` : ''}</div>
              </div>
              ${s.alertBadges.length ? `<span class="nav-badge">${s.alertBadges.length}</span>` : ''}
            </button>
          `).join('')}
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:14px;">
        <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h2 style="margin:0;font-size:18px;">${esc(prof.student.real_name)}</h2>
              <span class="pill pill-blue">${esc(prof.student.class_name)} · ${esc(prof.tier)}</span>
              <span class="pill pill-green">${esc(prof.balance.label)}</span>
              <span class="pill pill-muted">${esc(prof.stability.label)}</span>
            </div>
            <div style="font-size:12.5px;color:var(--ink-3);margin-top:4px;">本次综合得分率 <strong class="tabular" style="color:var(--ink-1);">${prof.current.compositeRate}%</strong>（较个人历史均分率 ${prof.deltaVsHistMean >= 0 ? '+' : ''}${prof.deltaVsHistMean}%）</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-green btn-sm" onclick="window.app.navigate('communications',{commStudentUid:'${esc(prof.student.student_uid)}'})">写家校沟通</button>
            <a class="btn btn-ghost btn-sm" href="${authHref(`/api/reports/export?type=student_report&examId=${encodeURIComponent(prof.exam.exam_id)}&studentUid=${encodeURIComponent(prof.student.student_uid)}&format=docx`)}">Word 档案</a>
            <a class="btn btn-primary btn-sm" href="${authHref(`/api/reports/export?type=study_plan&examId=${encodeURIComponent(prof.exam.exam_id)}&studentUid=${encodeURIComponent(prof.student.student_uid)}&format=pdf`)}">建议书 PDF</a>
          </div>
        </div>

        <div class="grid grid-2">
          <div class="card"><h3 class="section-title">个人历次考试趋势</h3><div id="stu-trend-chart"></div></div>
          <div class="card"><h3 class="section-title">学科对比雷达（蓝:本人 · 绿虚线:班均）</h3><div id="stu-radar-chart"></div></div>
        </div>

        <!-- 阶段目标设置与自动完成追踪 -->
        <div class="card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <h3 class="section-title">阶段目标与自动完成对比（${prof.goals.length}）</h3>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <select id="goal-sub" class="select" style="padding:4px 8px;font-size:12px;"><option value="ALL">综合得分率(%)</option>${prof.subjectDetails.map((s) => `<option value="${esc(s.subject)}">${esc(s.subject)}分数</option>`).join('')}</select>
              <input id="goal-target" class="input tabular" style="width:82px;padding:4px 8px;font-size:12px;" type="number" placeholder="目标值"/>
              <input id="goal-note" class="input" style="width:150px;padding:4px 8px;font-size:12px;" placeholder="阶段说明"/>
              <button class="btn btn-primary btn-sm" onclick="window.app.addStudentGoal('${esc(prof.student.student_uid)}')">添加目标</button>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${prof.goals.map((g) => `<div class="inset" style="display:flex;justify-content:space-between;align-items:center;font-size:12.5px;"><span><strong>${esc(g.subject)}</strong> · 目标 ${g.target_value} · 当前实测 ${g.actual_value ?? '待测'} · ${esc(g.note || '—')}</span><span class="pill ${g.achieved ? 'pill-green' : 'pill-warn'}">${g.achieved ? '已达成目标 ✓' : '持续推进中'}</span></div>`).join('') || '<div class="inset" style="font-size:12px;color:var(--ink-3);">尚未设置阶段目标，可在右上角快速添加。</div>'}
          </div>
        </div>

        ${prof.hasQuestionData ? `<div class="card"><h3 class="section-title" style="margin-bottom:10px;">小题与知识点掌握情况</h3><div id="stu-kp-bars"></div></div>` : '<div class="inset" style="font-size:12.5px;color:var(--ink-3);">提示：当前授权学科尚未导入小题与知识点明细，系统仅基于学科总分进行客观统计分析。</div>'}

        <div class="grid grid-3">
          <div class="card"><h3 class="section-title" style="color:var(--green);margin-bottom:6px;">值得肯定的进步</h3><ul style="margin:0;padding-left:18px;font-size:12.5px;color:var(--ink-2);">${prof.highlights.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>
          <div class="card"><h3 class="section-title" style="color:var(--warn);margin-bottom:6px;">需关注的学习表现</h3><ul style="margin:0;padding-left:18px;font-size:12.5px;color:var(--ink-2);">${prof.concerns.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></div>
          <div class="card"><h3 class="section-title" style="color:var(--blue);margin-bottom:6px;">建议练习与干预记录</h3><ul style="margin:0;padding-left:18px;font-size:12.5px;color:var(--ink-2);">${prof.suggestions.map((sg) => `<li>${esc(sg)}</li>`).join('')}</ul><div style="font-size:11.5px;color:var(--ink-3);margin-top:8px;">关联干预：${prof.interventions.length} 次 · 沟通记录：${prof.communications.length} 条</div></div>
        </div>

        <div class="card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <h3 class="section-title">个性化成长记录时间轴（${(prof.growthNotes || []).length} 条 · 客观尊重无负面标签）</h3>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <select id="grw-cat" class="select" style="padding:4px 8px;font-size:12px;"><option>课堂表现</option><option>阶段进步</option><option>任务完成</option><option>教师支持</option><option>复查结果</option></select>
              <input id="grw-content" class="input" style="width:230px;padding:4px 8px;font-size:12px;" placeholder="记录可观察的具体进步或教师支持措施"/>
              <button class="btn btn-green btn-sm" onclick="window.app.addGrowthNote('${esc(prof.student.student_uid)}')">添加成长记录</button>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${(prof.growthNotes || []).map((n) => `<div class="inset" style="font-size:12.5px;"><span class="pill pill-green">${esc(n.category)}</span> <span style="color:var(--ink-3);font-size:11.5px;">${esc(n.date)} · ${esc(n.created_by)}</span><div style="margin-top:4px;color:var(--ink-1);">${esc(n.content)}</div></div>`).join('') || '<div class="inset" style="font-size:12px;color:var(--ink-3);">暂无成长记录，可记录值得肯定的课堂表现与支持措施。</div>'}
          </div>
        </div>

        <div class="inset" style="font-size:12px;color:var(--ink-3);">${esc(prof.ethicsNotice)}</div>
      </div>
    </div>
  `;

  renderTrendLine(document.getElementById('stu-trend-chart'), prof.history, { labelKey: 'title', valueKey: 'compositeRate', unit: '%', color: 'var(--green)' });
  renderRadarChart(document.getElementById('stu-radar-chart'), prof.subjectDetails.filter((s) => s.status === 'PRESENT').map((s) => ({ label: s.subject, value: s.rate, secondary: s.classAvgRate })));
  if (prof.hasQuestionData) {
    renderHorizontalBars(document.getElementById('stu-kp-bars'), prof.knowledgeMastery.map((k) => ({ label: `${k.subject}·${k.knowledgePoint}`, sub: `${k.questionNo}(${k.questionType}) ${k.score}/${k.fullScore}`, value: k.masteryRate, max: 100, display: `掌握 ${k.masteryRate}%` })), { colorFn: (it) => (it.value >= 80 ? 'var(--green)' : it.value >= 65 ? 'var(--blue)' : 'var(--danger)') });
  }
}

async function addStudentGoal(uid) {
  const target = Number(document.getElementById('goal-target').value);
  const subject=document.getElementById('goal-sub').value;const max=subject==='ALL'?100:Number(state.bootstrap.settings.subjectRules?.[subject]?.fullScore||100);if(!Number.isFinite(target)||target<=0||target>max){toast('目标值应大于0且不超过'+max);return;}
  await api(`/api/students/${encodeURIComponent(uid)}/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subject: document.getElementById('goal-sub').value, target_value: target, note: document.getElementById('goal-note').value, baseline_exam_id: state.activeExamId })
  });
  await renderCurrentView();
  toast('已添加学生阶段目标，后续考试将自动追踪达标情况');
}

async function addGrowthNote(uid) {
  const content = document.getElementById('grw-content')?.value?.trim();
  if (!content) { toast('请输入客观成长观察记录'); return; }
  try {
    await api(`/api/students/${encodeURIComponent(uid)}/growth-notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: document.getElementById('grw-cat').value, content })
    });
    await renderCurrentView();
    toast('已记录客观学生成长观察');
  } catch (err) { toast(err.message); }
}

window.app = {
  v45OpenWizard, v43OpenExport, v44OpenPicker, v44SetMode, navigate, toggleMobileMenu, toggleNotifications,
  toggleUserMenu, promptChangePassword, logout, promptCreateClass, promptAddStudent,
  setActiveRole, setActiveClass, setActiveExam, onGlobalSearch, searchRemote, askFromCommand,
  v42ImportPick: async () => {
    const [f] = await window.v42PickFiles({ title: '上传成绩表', context: '支持 .xlsx、.xls 或 .csv 成绩表，确认后进入字段预览与校验。', accept: '.xlsx,.xls,.csv', maxSize: 20 * 1024 * 1024, submitLabel: '解析并预览' });
    if (f) await handleFileSelect(f);
  },
  handleFileSelect, remapImport, toggleImportRow, updateImportCell, commitImport, cancelImport,
  restoreVersion, toggleExamFlag, editCellScore, deleteExam, exportHeatmapCsv, addStudentGoal, addGrowthNote,
  _file: () => state.importFile,
  setFocusSubject: (s) => { state.focusSubject = s; renderCurrentView(); },
  setTrendFilter: (f) => { state.trendFilter = f; renderCurrentView(); },
  toggleScaleConversion: (v) => { state.showScaleConversion = v; renderCurrentView(); },
  filterStudents: (q) => { state.studentSearch = q; window.v42FilterRows('student', q); },
  selectStudent: (uid) => { state.selectedStudentUid = uid; renderCurrentView(); }
};

document.querySelectorAll('#nav-list .nav-btn').forEach((btn) => btn.addEventListener('click', () => navigate(btn.dataset.view)));
let v4Hover=null,v4Timer=null;document.querySelectorAll('#nav-list .nav-btn').forEach(btn=>{const view=btn.dataset.view;if(!['scores','class-analysis','students'].includes(view))return;const hide=()=>{clearTimeout(v4Timer);v4Timer=setTimeout(()=>{v4Hover?.remove();v4Hover=null},180)};const show=async()=>{if(innerWidth<=860||!matchMedia('(hover:hover) and (pointer:fine)').matches)return;clearTimeout(v4Timer);v4Hover?.remove();const r=btn.getBoundingClientRect(),card=v4el('div',undefined,'v4-hover-card');card.style.left=Math.min(r.right+8,innerWidth-278)+'px';card.style.top=Math.max(8,Math.min(r.top,innerHeight-155))+'px';card.append(v4el('h3',VIEW_TITLES[view]),v4el('p',state.activeClass==='ALL'?'全部授权班级':state.activeClass));const graph=v4el('div');graph.style.cssText='height:12px;border-radius:8px;background:var(--blue-soft);overflow:hidden';const fill=v4el('div');fill.style.cssText='height:100%;background:var(--blue);width:0';graph.append(fill);card.append(graph);const detail=v4el('p','查看当前考试统计、范围及详情');card.append(detail,v4btn('打开'+VIEW_TITLES[view],()=>{card.remove();v4Hover=null;return navigate(view)},'btn btn-primary btn-sm'));card.onmouseenter=()=>clearTimeout(v4Timer);card.onmouseleave=hide;document.body.append(card);v4Hover=card;
 try{const a=await api('/api/analysis/class?examId='+encodeURIComponent(state.activeExamId)+'&className='+encodeURIComponent(state.activeClass));if(a.overview){fill.style.width=Math.min(100,Math.max(0,Number(a.overview.avgRate)))+'%';detail.textContent='实考 '+a.overview.presentCount+' 人 · 平均得分率 '+a.overview.avgRate+'% · 及格 '+a.overview.passRate+'%'}}catch{}};
 btn.addEventListener('mouseenter',show);btn.addEventListener('mouseleave',hide);btn.addEventListener('focus',show);btn.addEventListener('blur',hide)});

window.v4Form=(title,fields)=>new Promise(resolve=>{const d=document.createElement('dialog');d.className='v42-glass-dialog';d.style.cssText='max-width:min(540px,92vw);max-height:88vh;overflow:auto;width:100%;padding:22px;border:1px solid var(--border);border-radius:20px;background:var(--glass-card-bg);color:var(--ink-1)';const h=document.createElement('h2');h.textContent=title;d.append(h);const form=document.createElement('form');form.style.cssText='display:grid;gap:12px';d.append(form);const inputs={};fields.forEach(([key,label,val,type])=>{const l=document.createElement('label');l.textContent=label;const i=document.createElement(type==='textarea'?'textarea':'input');i.className='input';i.style.cssText='display:block;width:100%;margin-top:4px';if(type!=='textarea')i.type=type||'text';i.value=val??'';if(type==='number')i.min=1;if(type==='date')i.required=true;inputs[key]=i;l.append(i);form.append(l)});const row=document.createElement('div');row.style.cssText='display:flex;justify-content:flex-end;gap:8px';const cancel=document.createElement('button');cancel.type='button';cancel.className='btn btn-ghost';cancel.textContent='取消';const save=document.createElement('button');save.className='btn btn-primary';save.textContent='保存';row.append(cancel,save);form.append(row);let done=false;const finish=v=>{if(done)return;done=true;d.close();d.remove();resolve(v)};cancel.onclick=()=>finish(null);d.addEventListener('cancel',e=>{e.preventDefault();finish(null)});form.onsubmit=e=>{e.preventDefault();finish(Object.fromEntries(Object.entries(inputs).map(([k,i])=>[k,i.value])))};document.body.append(d);d.showModal()});
  window.v4Date=async(cur)=>{const value=await window.v4Form('选择新的截止日期',[['date','延期到',cur,'date']]);if(!value)return null;if(value.date<=cur){alert('新日期必须晚于原截止日期');return null}return value.date};


/* Appearance preferences stored only in this browser; previous theme settings are migrated. */
(function(){
 const key='classLens.v45.appearance',html=document.documentElement;
 const presets=[
 {id:'blue',name:'晴空蓝',bg:'#dbeaf6',accent:'#2165b6',dark:false},
 {id:'mint',name:'青瓷绿',bg:'#dceae1',accent:'#26785f',dark:false},
 {id:'warm',name:'米色书桌',bg:'#eee2d2',accent:'#a45f35',dark:false},
 {id:'violet',name:'雾紫',bg:'#e7e2f1',accent:'#6752ab',dark:false},
 {id:'dark',name:'深蓝夜读',bg:'#162337',accent:'#79b3ed',dark:true}
 ];
 const defaults={theme:'blue',background:'#dbeaf6',accent:'#2165b6',customBackground:'#dbeaf6',customAccent:'#2165b6',glass:78,wallKind:'theme',wall:'',wallStrength:65};
 const hex=v=>/^#[0-9a-f]{6}$/i.test(String(v));
 const image=v=>typeof v==='string'&&/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i.test(v)&&v.length<1000000;
 const num=(v,fallback)=>Number.isFinite(Number(v))?Math.max(0,Math.min(100,Number(v))):fallback;
 let cfg={...defaults};try{const old=localStorage.getItem(key);if(old){const x=JSON.parse(old);cfg={...defaults,...x}}else{const oldConf=JSON.parse(localStorage.getItem('classLens.v4.theme')||'null');if(oldConf){const theme=['blue','warm','dark'][oldConf[0]]||'blue',p=presets.find(x=>x.id===theme);cfg={...defaults,theme,background:p.bg,accent:p.accent,wall:image(oldConf[1])?oldConf[1]:'',wallKind:image(oldConf[1])?'custom':'theme'}}}}catch{}
 if(!hex(cfg.background))cfg.background=defaults.background;if(!hex(cfg.accent))cfg.accent=defaults.accent;if(!hex(cfg.customBackground))cfg.customBackground=cfg.background;if(!hex(cfg.customAccent))cfg.customAccent=cfg.accent;if(cfg.theme==='custom'){cfg.customBackground=cfg.background;cfg.customAccent=cfg.accent}if(!['blue','mint','warm','violet','dark','custom'].includes(cfg.theme))cfg.theme='blue';if(!['theme','morning','paper','forest','dusk','custom'].includes(cfg.wallKind))cfg.wallKind='theme';if(!image(cfg.wall)){cfg.wall='';if(cfg.wallKind==='custom')cfg.wallKind='theme'}cfg.glass=num(cfg.glass,78);cfg.wallStrength=num(cfg.wallStrength,65);
 const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
 const rgba=(h,a)=>'rgba('+rgb(h).join(',')+','+a.toFixed(3)+')';
 const mix=(a,b,t)=>'#'+rgb(a).map((v,i)=>Math.round(v+(rgb(b)[i]-v)*t).toString(16).padStart(2,'0')).join('');
 const luminance=h=>rgb(h).map(v=>{const x=v/255;return x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)}).reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0);
 const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
 function readable(a,b,dark){let c=a;for(let i=0;i<20&&contrast(c,b)<4.5;i++)c=mix(c,dark?'#ffffff':'#000000',.1);return c}
 function apply(){
  const p=presets.find(x=>x.id===cfg.theme),bg=p?.bg||cfg.background,accent=p?.accent||cfg.accent,dark=p?p.dark:luminance(bg)<.25;
  const surface=dark?mix(bg,'#ffffff',.075):mix(bg,'#ffffff',.86),surface2=dark?mix(bg,'#ffffff',.11):mix(surface,bg,.27),ink=dark?'#f0f5ff':'#14273a',secondary=readable(dark?'#c3d1e3':'#416078',surface,dark),muted=readable(dark?'#a9b9c8':'#62778a',surface,dark),blue=readable(accent,surface,dark),cta=dark?mix(blue,'#000000',.12):blue,ctaText=contrast(cta,'#ffffff')>=4.5?'#ffffff':'#102336';
  const green=readable(dark?'#62d3ab':'#1c8069',surface,dark);
  const border=dark?'rgba(231,244,255,.14)':'rgba(31,58,85,.12)',strong=dark?'rgba(231,244,255,.26)':'rgba(31,58,85,.22)';
  const glass=cfg.glass/100,edge=dark?'rgba(240,252,255,.28)':'rgba(255,255,255,.86)',rim=dark?'rgba(162,206,255,.16)':'rgba(43,98,145,.16)';
  const glassNav=rgba(surface,.93-.38*glass),glassCard=rgba(surface,.98-.20*glass);
  html.dataset.v4Theme=dark?'dark':cfg.theme==='warm'?'warm':'blue';html.dataset.v45Theme=cfg.theme;html.dataset.v45Dark=String(dark);html.style.colorScheme=dark?'dark':'light';
  const values={'--page':bg,'--page-deep':mix(bg,dark?'#000000':accent,.13),'--surface':surface,'--surface-2':surface2,'--surface-table':surface,'--ink-1':ink,'--ink-2':secondary,'--ink-3':muted,'--blue':blue,'--blue-2':cta,'--blue-hover':mix(cta,dark?'#ffffff':'#000000',.12),'--blue-soft':rgba(blue,.15),'--blue-glow':rgba(blue,.22),'--green':green,'--green-2':green,'--green-hover':mix(green,dark?'#ffffff':'#000000',.12),'--green-soft':rgba(green,.15),'--warn':readable(dark?'#f3bd74':'#9a5d13',surface,dark),'--danger':readable(dark?'#fb9b99':'#b63238',surface,dark),'--warn-soft':dark?'#f3bd7422':'#ad6d1618','--danger-soft':dark?'#fb9b9922':'#c6413818','--glass-bg':glassNav,'--glass-card-bg':glassCard,'--glass-pill-bg':rgba(surface,.83),'--glass-border':edge,'--glass-rim-cool':rim,'--border':border,'--border-strong':strong,'--v45-blur':Math.round(16+glass*18)+'px','--v45-cta':cta,'--v45-cta-text':ctaText,'--shadow-glass':dark?'inset 0 1px 0 rgba(255,255,255,.22),0 18px 45px -22px #030b17b0':'inset 0 1px 0 rgba(255,255,255,.94),inset 0 -1px 0 rgba(56,103,142,.09),0 18px 45px -24px rgba(34,70,107,.28)','--shadow-card':dark?'0 8px 24px -15px #030b1780':'0 8px 24px -17px rgba(24,58,90,.25)'};
  Object.entries(values).forEach(([k,v])=>html.style.setProperty(k,v));
  const wallpapers={theme:'linear-gradient(140deg,'+bg+','+mix(bg,accent,.13)+','+mix(bg,dark?'#000000':'#ffffff',.48)+')',morning:'linear-gradient(140deg,#bcd4eb,#dcebe9 55%,#f0eee8)',paper:'linear-gradient(138deg,#e9d7c0,#ece4d7 53%,#cfd8d2)',forest:'linear-gradient(135deg,#b4d3c2,#dbe7d8 55%,#d5e2ef)',dusk:'linear-gradient(150deg,#10223e,#34536f 56%,#283544)'};
  const base=cfg.wallKind==='custom'&&image(cfg.wall)?'url("'+cfg.wall+'")':wallpapers[cfg.wallKind]||wallpapers.theme;
  const customWall=cfg.wallKind==='custom'&&image(cfg.wall),amount=customWall?.24:dark?.48:.58;
  html.style.setProperty('--v46-hue-a',rgba(mix(accent,dark?'#334c8a':'#a8d9ff',.62),amount));html.style.setProperty('--v46-hue-b',rgba(mix(green,dark?'#245a6a':'#c1f0d6',.67),amount*.89));html.style.setProperty('--v46-hue-c',rgba(mix(accent,dark?'#584573':'#efd5f4',.78),amount*.83));html.style.setProperty('--v46-chart-third',readable(dark?'#cba7ee':'#8b51aa',surface,dark));
  const overlay=rgba(bg,1-cfg.wallStrength/100);html.style.setProperty('--v45-wallpaper','linear-gradient('+overlay+','+overlay+'),'+base);html.style.setProperty('--v45-preview-wall','linear-gradient('+rgba(bg,.25)+','+rgba(bg,.25)+'),'+base);
 }
 function save(){try{localStorage.setItem(key,JSON.stringify(cfg));return true}catch{return false}}
 function selectPreset(id){if(cfg.theme==='custom'){cfg.customBackground=cfg.background;cfg.customAccent=cfg.accent}cfg.theme=id;const p=presets.find(x=>x.id===id);if(p){cfg.background=p.bg;cfg.accent=p.accent}else{cfg.background=cfg.customBackground;cfg.accent=cfg.customAccent}apply();save()}
 async function compress(f){
  if(!f||!/^image\/(png|jpeg|webp|gif)$/i.test(f.type)||f.size>12*1024*1024)throw Error('请选择不超过12MB的 PNG、JPEG 或 WebP 图片');
  const url=URL.createObjectURL(f);try{const im=new Image();im.src=url;await im.decode();let scale=Math.min(1,1600/Math.max(im.width,im.height));const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');let result;
   for(let i=0;i<6;i++){canvas.width=Math.max(1,Math.round(im.width*scale));canvas.height=Math.max(1,Math.round(im.height*scale));ctx.fillStyle=cfg.background;ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(im,0,0,canvas.width,canvas.height);result=canvas.toDataURL('image/jpeg',.83-i*.09);if(result.length<550000&&image(result))return result;scale*=.76}throw Error('图片压缩后仍过大，请更换较小图片')
  }finally{URL.revokeObjectURL(url)}
 }
 function render(root){
  if(!root)return;root.querySelector('[data-cl-theme]')?.remove();
  const c=document.createElement('section');c.className='card v45-appearance';c.dataset.clTheme='1';
  const mk=(tag,t,cls)=>{const e=document.createElement(tag);if(t!=null)e.textContent=t;if(cls)e.className=cls;return e};
  const status=mk('p','外观设置保存在当前浏览器，不影响考试和成绩。','section-sub');status.setAttribute('role','status');
  function changed(message='外观已保存'){apply();const ok=save();status.textContent=ok?message:'本地存储不足，外观仅临时生效';refresh()}
  const head=mk('div',undefined,'v45-app-head');head.append(mk('h2','外观与个性化','section-title'),mk('p','选择主题，调整玻璃材质和桌面背景。','section-sub'));c.append(head);
  const themegrid=mk('div',undefined,'v45-theme-grid'),tiles=[];[...presets,{id:'custom',name:'自定义主题',bg:cfg.background,accent:cfg.accent}].forEach(p=>{const b=mk('button',undefined,'v45-theme-tile');b.type='button';b.setAttribute('aria-label',p.name);const sample=mk('span',undefined,'v45-theme-sample');sample.style.background='linear-gradient(135deg,'+p.bg+','+p.accent+'66)';const dot=mk('span',undefined,'v45-swatch');dot.style.background=p.accent;sample.append(dot);b.append(sample,mk('strong',p.name));b.onclick=()=>{selectPreset(p.id);changed()};tiles.push([p.id,b]);themegrid.append(b)});
  const preview=mk('div',undefined,'v45-preview'),previewRail=mk('div',undefined,'v45-preview-rail'),previewCard=mk('div',undefined,'v45-preview-card');previewRail.append(mk('b','班镜'),mk('span','成绩管理'),mk('span','教学计划'));previewCard.append(mk('b','工作台预览'),mk('p','今日课程 · 考试资料 · 待办'),mk('span','主题预览','v45-preview-pill'));preview.append(previewRail,previewCard);
  const control=mk('div',undefined,'v45-field-grid');function lab(t,el){const l=mk('label',undefined,'v41-field');l.append(mk('span',t),el);return l}
  const accent=mk('input');accent.type='color';accent.setAttribute('aria-label','自定义主题色');const bg=mk('input');bg.type='color';bg.setAttribute('aria-label','自定义背景色');
  accent.oninput=()=>{cfg.theme='custom';cfg.accent=accent.value;cfg.customAccent=cfg.accent;cfg.customBackground=cfg.background;apply()};accent.onchange=()=>changed();bg.oninput=()=>{cfg.theme='custom';cfg.background=bg.value;cfg.customAccent=cfg.accent;cfg.customBackground=cfg.background;apply()};bg.onchange=()=>changed();
  const glass=mk('input');glass.type='range';glass.min=0;glass.max=100;glass.setAttribute('aria-label','玻璃通透度');const strength=mk('input');strength.type='range';strength.min=0;strength.max=100;strength.setAttribute('aria-label','壁纸显示强度');
  glass.oninput=()=>{cfg.glass=Number(glass.value);apply()};glass.onchange=()=>changed();strength.oninput=()=>{cfg.wallStrength=Number(strength.value);apply()};strength.onchange=()=>changed();
  const wall=mk('select',undefined,'select');wall.setAttribute('aria-label','壁纸样式');[['theme','跟随主题'],['morning','晨光'],['paper','书桌暖调'],['forest','青绿'],['dusk','暮蓝'],['custom','自定义图片']].forEach(([k,v])=>{const o=mk('option',v);o.value=k;wall.append(o)});wall.onchange=()=>{if(wall.value==='custom'&&!cfg.wall){status.textContent='先选择本地壁纸图片';wall.value=cfg.wallKind;return}cfg.wallKind=wall.value;changed()};
  const upload=mk('button','上传自定义壁纸','btn btn-ghost v42-action');upload.type='button';upload.onclick=async()=>{try{const [f]=await window.v42PickFiles({title:'选择壁纸',context:'图片仅保存在当前浏览器，将自动缩小以减少占用。',accept:'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif',maxSize:12*1024*1024});if(!f)return;cfg.wall=await compress(f);cfg.wallKind='custom';changed('壁纸已保存')}catch(e){status.textContent=e.message}};
  const remove=mk('button','移除自定义壁纸','btn btn-ghost v42-action');remove.type='button';remove.onclick=()=>{cfg.wall='';cfg.wallKind='theme';changed()};
  const reset=mk('button','恢复默认','btn btn-ghost v42-action');reset.type='button';reset.onclick=()=>{cfg={...defaults};changed('已恢复默认外观')};
  control.append(lab('自定义主题色',accent),lab('自定义背景色',bg),lab('玻璃通透度',glass),lab('壁纸显示强度',strength),lab('壁纸样式',wall));
  const actions=mk('div',undefined,'v43-modebar');actions.append(upload,remove,reset);
  const motion=mk('label',undefined,'v46-motion-settings'),check=mk('input');check.type='checkbox';check.checked=!html.classList.contains('v46-motion-off');check.setAttribute('aria-label','启用柔和动态色彩');check.onchange=()=>{html.classList.toggle('v46-motion-off',!check.checked);try{localStorage.setItem('classlens_v46_motion',check.checked?'on':'off')}catch{}status.textContent=check.checked?'已开启柔和动态色彩':'已切换静态背景'};motion.append(check,mk('span','柔和动态色彩（可关闭，遵循系统减弱动效设置）'));c.append(themegrid,preview,control,motion,actions,status);

  function refresh(){tiles.forEach(([id,b])=>{b.setAttribute('aria-pressed',String(id===cfg.theme));if(id==='custom'){b.querySelector('.v45-theme-sample').style.background='linear-gradient(135deg,'+cfg.customBackground+','+cfg.customAccent+'66)';b.querySelector('.v45-swatch').style.background=cfg.customAccent}});accent.value=cfg.accent;bg.value=cfg.background;glass.value=cfg.glass;strength.value=cfg.wallStrength;wall.value=cfg.wallKind;remove.disabled=!cfg.wall}
  root.prepend(c);refresh()
 }
 try{html.classList.toggle('v46-motion-off',localStorage.getItem('classlens_v46_motion')==='off')}catch{}
 document.addEventListener('visibilitychange',()=>html.classList.toggle('v46-paused',document.hidden));
 apply();window.v4ThemeUI=render;window.v45ApplyAppearance=apply;
})();


window.v42PickFiles=(opts={})=>new Promise(resolve=>{
 const {title='上传材料',context='',accept='',maxSize=350*1024,multiple=false,capture='',submitLabel='确认上传'}=opts;
 const d=document.createElement('dialog');d.className='v41-correction v42-glass-dialog';d.setAttribute('aria-label',title);
 const make=(tag,t,cls)=>{const e=document.createElement(tag);if(t!=null)e.textContent=t;if(cls)e.className=cls;return e};
 const h=make('div',null,'v41-head');h.append(make('h2',title),make('p',context||'选择文件、核对材料，再确认提交。'));
 const field=make('div',null,'v41-evidence'),input=make('input');input.type='file';input.accept=accept;input.multiple=multiple;if(capture)input.setAttribute('capture',capture);input.style.display='none';
 const drop=make('button',null,'v42-file-drop');drop.type='button';drop.append(make('strong','点击选择或拖入文件'),make('small','单个文件 ≤ '+(maxSize>=1048576?Math.round(maxSize/1048576)+' MB':Math.round(maxSize/1024)+' KB')+' · '+(multiple?'可选择多个文件':'一次选择一个文件')));
 drop.onclick=()=>input.click();
 const list=make('div',null,'v42-file-list'),error=make('p','','v41-error');error.setAttribute('role','alert');
 const footer=make('div',null,'v41-foot'),cancel=make('button','取消','btn btn-ghost v42-action'),save=make('button',submitLabel,'btn btn-primary v42-action');save.disabled=true;
 footer.append(cancel,save);field.append(drop,input,list,error);d.append(h,field,make('p','请确认上传的教学或成绩资料属于当前授权范围。','section-sub'),footer);
 let files=[],done=false;
 function finish(v){if(done)return;done=true;d.close();d.remove();resolve(v)}
 function accepted(f){if(!accept)return true;return accept.split(',').filter(Boolean).some(a=>{a=a.trim().toLowerCase();return a[0]==='.'?f.name.toLowerCase().endsWith(a):a.endsWith('/*')?f.type.startsWith(a.slice(0,-1)):f.type===a})}
 function draw(){list.replaceChildren();files.forEach((f,i)=>{const row=make('div',null,'v42-file-row'),name=make('span',f.name);name.append(make('small',Math.max(1,Math.ceil(f.size/1024))+' KB'));const remove=make('button','移除','btn btn-ghost btn-sm v42-action');remove.onclick=()=>{files.splice(i,1);draw()};row.append(name,remove);list.append(row)});save.disabled=!files.length}
 function add(incoming){const problems=[];const valid=Array.from(incoming).filter(f=>{if(f.size===0){problems.push(f.name+' 是空文件');return false}if(f.size>maxSize){problems.push(f.name+' 超出大小限制');return false}if(!accepted(f)){problems.push(f.name+' 文件类型不支持');return false}return true});if(valid.length){if(!multiple)files=[valid[0]];else for(const f of valid){if(!files.some(x=>x.name===f.name&&x.size===f.size&&x.lastModified===f.lastModified)){if(files.length>=10||files.reduce((n,x)=>n+x.size,0)+f.size>20*1024*1024){problems.push('最多 10 个文件，总计 20 MB');break}files.push(f)}}}error.textContent=problems.join('；');draw()}
 input.onchange=()=>{add(input.files);input.value=''};drop.ondragover=e=>{e.preventDefault();drop.classList.add('v42-drag')};drop.ondragleave=()=>drop.classList.remove('v42-drag');drop.ondrop=e=>{e.preventDefault();drop.classList.remove('v42-drag');add(e.dataTransfer.files)};
 save.onclick=()=>{if(files.length)finish(files.slice())};cancel.onclick=()=>finish([]);d.addEventListener('cancel',e=>{e.preventDefault();finish([])});
 document.body.append(d);d.showModal()
});
window.v42ReadFile=f=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve({name:f.name,size:f.size,type:f.type,data:String(r.result)});r.onerror=()=>reject(new Error('文件读取失败，请重试'));r.readAsDataURL(f)});
window.v42PickProof=async(title,context)=>{const [f]=await window.v42PickFiles({title,context,accept:'.pdf,.png,.jpg,.jpeg,.doc,.docx,.txt,.csv,.xlsx',maxSize:350*1024});return f?window.v42ReadFile(f):null};
window.v42DownloadProof=f=>{if(!f?.data||!String(f.data).startsWith('data:'))return;const a=document.createElement('a');a.href=f.data;a.download=f.name||'证明材料';a.click()};
window.v42FilterRows=(kind,q)=>{const kw=String(q||'').trim().toLowerCase(),els=[...document.querySelectorAll('[data-v42-'+kind+']')];let count=0;for(const el of els){const v=el.getAttribute('data-v42-'+kind)||'';el.hidden=!!kw&&!v.toLowerCase().includes(kw);if(!el.hidden)count++}const status=document.querySelector('[data-v42-count="'+kind+'"]');if(status)status.textContent='显示 '+count+' / '+els.length+' 项';const empty=document.querySelector('[data-v42-empty="'+kind+'"]');if(empty)empty.hidden=count>0;return count}



/* Browser-local paper storage and safe spreadsheet parsing. */
window.v45CsvRead=text=>{
 const rows=[];let r=[],cell='',quote=false;const s=String(text).replace(/^\uFEFF/,'');
 for(let i=0;i<s.length;i++){const c=s[i];if(quote){if(c==='"'&&s[i+1]==='"'){cell+='"';i++}else if(c==='"')quote=false;else cell+=c}else if(c==='"')quote=true;else if(c===','){r.push(cell);cell=''}else if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;r.push(cell);if(r.some(x=>x.trim()))rows.push(r);r=[];cell=''}else cell+=c}
 if(quote)throw new Error('CSV 中存在未闭合的引号');r.push(cell);if(r.some(x=>x.trim()))rows.push(r);return rows
};
window.v45Spreadsheet=async file=>{
 if(!file||file.size>20*1024*1024)throw new Error('成绩表最大 20 MB');
 if(/\.csv$/i.test(file.name)){const buffer=await file.arrayBuffer();let text=new TextDecoder('utf-8').decode(buffer);if(text.includes('\uFFFD'))text=new TextDecoder('gb18030').decode(buffer);return [{name:'CSV',rows:window.v45CsvRead(text)}]}
 if(!/\.xlsx$/i.test(file.name))throw new Error('请将旧版 .xls 或宏工作簿另存为 .xlsx / CSV 后导入');
 const bytes=new Uint8Array(await file.arrayBuffer()),view=new DataView(bytes.buffer),max=20*1024*1024;let eocd=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(view.getUint32(i,true)===0x06054b50){eocd=i;break}
 if(eocd<0)throw new Error('不是有效的 Excel .xlsx 文件');const entries=view.getUint16(eocd+10,true);if(entries>1000)throw new Error('工作簿结构过大');
 let off=view.getUint32(eocd+16,true);const map=new Map(),dec=new TextDecoder();
 for(let i=0;i<entries;i++){if(off+46>bytes.length||view.getUint32(off,true)!==0x02014b50)throw new Error('工作簿目录损坏');const flags=view.getUint16(off+8,true),method=view.getUint16(off+10,true),compressed=view.getUint32(off+20,true),size=view.getUint32(off+24,true),nl=view.getUint16(off+28,true),el=view.getUint16(off+30,true),cl=view.getUint16(off+32,true),local=view.getUint32(off+42,true),name=dec.decode(bytes.slice(off+46,off+46+nl));if(flags&1)throw new Error('不支持加密工作簿');map.set(name,{method,compressed,size,local});off+=46+nl+el+cl}
 let total=0;
 async function xml(name,required=true){
  const e=map.get(name);if(!e){if(required)throw new Error('工作簿缺少必要文件');return null}
  if(e.size>max||total+e.size>max*2||e.local+30>bytes.length||view.getUint32(e.local,true)!==0x04034b50)throw new Error('工作簿展开后过大或已损坏');total+=e.size;
  const start=e.local+30+view.getUint16(e.local+26,true)+view.getUint16(e.local+28,true);if(start+e.compressed>bytes.length)throw new Error('工作簿数据损坏');
  let raw=bytes.slice(start,start+e.compressed);
  if(e.method===8){if(!window.DecompressionStream)throw new Error('当前浏览器暂不支持解压，请另存 CSV');const stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));const reader=stream.getReader(),chunks=[];let size=0;while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>max||size>e.size){await reader.cancel();throw new Error('工作簿展开后超出限制')}chunks.push(part.value)}raw=new Uint8Array(size);let p=0;for(const c of chunks){raw.set(c,p);p+=c.length}}
  else if(e.method!==0)throw new Error('不支持该 Excel 压缩方式');
  const text=dec.decode(raw);if(/<!DOCTYPE/i.test(text))throw new Error('工作簿包含不受支持的声明');const d=new DOMParser().parseFromString(text,'application/xml');if(d.querySelector('parsererror'))throw new Error('工作簿 XML 损坏');return d
 }
 const book=await xml('xl/workbook.xml'),rels=await xml('xl/_rels/workbook.xml.rels'),ss=await xml('xl/sharedStrings.xml',false),strings=ss?[...ss.getElementsByTagNameNS('*','si')].map(x=>[...x.getElementsByTagNameNS('*','t')].map(t=>t.textContent).join('')):[];
 const links=new Map([...rels.getElementsByTagNameNS('*','Relationship')].filter(x=>x.getAttribute('TargetMode')!=='External').map(x=>[x.getAttribute('Id'),x.getAttribute('Target')]));
 const sheets=[...book.getElementsByTagNameNS('*','sheet')].slice(0,16),output=[];
 for(const sh of sheets){
  const target=links.get(sh.getAttribute('r:id')||sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'));if(!target||target.includes('..')||/^[a-z]+:/i.test(target))continue;
  const name=target.startsWith('/')?target.slice(1):'xl/'+target;const sheet=await xml(name),rows=[];
  for(const row of sheet.getElementsByTagNameNS('*','row')){
   if(rows.length>=10000)throw new Error('单张工作表最多读取一万行');let arr=[];
   for(const c of row.getElementsByTagNameNS('*','c')){
    const addr=c.getAttribute('r')||'',letters=addr.match(/^[A-Z]+/i)?.[0]?.toUpperCase()||'A';let col=0;for(const l of letters)col=col*26+l.charCodeAt(0)-64;col--;if(col>150)continue;
    if(c.getElementsByTagNameNS('*','f').length)throw new Error('成绩表包含公式，请在 Excel 中复制并粘贴为数值后导入');
    const t=c.getAttribute('t'),v=c.getElementsByTagNameNS('*','v')[0]?.textContent||'';arr[col]=t==='s'?(strings[Number(v)]??''):t==='inlineStr'?[...c.getElementsByTagNameNS('*','t')].map(t=>t.textContent).join(''):v;
   }
   arr=Array.from({length:arr.length},(_,i)=>arr[i]??'');if(arr.some(x=>String(x).trim()))rows.push(arr)
  }
  output.push({name:sh.getAttribute('name')||'工作表',rows})
 }
 if(!output.length)throw new Error('未找到可读取的工作表');return output
};
window.v45CsvEncode=rows=>'\uFEFF'+rows.map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\r\n');
window.v45SheetChoice=async sheets=>{
 if(sheets.length===1)return sheets[0];
 return new Promise(resolve=>{const d=document.createElement('dialog');d.className='v41-correction v42-glass-dialog';d.setAttribute('aria-label','选择成绩工作表');const h=document.createElement('h2');h.textContent='选择成绩工作表';const sel=document.createElement('select');sel.className='select';sheets.forEach((x,i)=>{const o=document.createElement('option');o.value=i;o.textContent=x.name+' · '+x.rows.length+' 行';sel.append(o)});const foot=document.createElement('div');foot.className='v41-foot';const cancel=document.createElement('button'),ok=document.createElement('button');cancel.className='btn btn-ghost';cancel.textContent='取消';ok.className='btn btn-primary';ok.textContent='读取选中工作表';foot.append(cancel,ok);d.append(h,sel,foot);function done(v){d.close();d.remove();resolve(v)}cancel.onclick=()=>done(null);ok.onclick=()=>done(sheets[Number(sel.value)]);d.oncancel=e=>{e.preventDefault();done(null)};document.body.append(d);d.showModal()})
};



function bindAuthForms() {
  const setupForm = document.getElementById('setup-form');
  const loginForm = document.getElementById('login-form');
  if (setupForm && !setupForm.dataset.bound) {
    setupForm.dataset.bound = '1';
    setupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('setup-error');
      const btn = document.getElementById('setup-submit');
      errEl.textContent = '';
      const pwd = document.getElementById('setup-password').value;
      const pwd2 = document.getElementById('setup-password2').value;
      if (pwd !== pwd2) { errEl.textContent = '两次输入的密码不一致'; return; }
      const classesRaw = document.getElementById('setup-classes').value || '';
      const initialClasses = classesRaw.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
      btn.disabled = true; btn.textContent = '正在初始化…';
      try {
        await api('/api/auth/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schoolName: document.getElementById('setup-school').value.trim(),
            displayName: document.getElementById('setup-display').value.trim(),
            username: document.getElementById('setup-username').value.trim(),
            password: pwd,
            initialClasses
          })
        });
        showAppShell(); await refreshBootstrap(); await renderCurrentView();
        toast('初始化完成，欢迎使用班镜工作台');
      } catch (err) { errEl.textContent = err.message; }
      finally { btn.disabled = false; btn.textContent = '完成初始化并进入工作台'; }
    });
  }
  if (loginForm && !loginForm.dataset.bound) {
    loginForm.dataset.bound = '1';
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('login-error');
      const btn = document.getElementById('login-submit');
      errEl.textContent = ''; btn.disabled = true; btn.textContent = '正在登录…';
      try {
        await api('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: document.getElementById('login-username').value.trim(), password: document.getElementById('login-password').value })
        });
        document.getElementById('login-password').value = '';
        showAppShell(); await refreshBootstrap(); await renderCurrentView(); toast('登录成功');
      } catch (err) { errEl.textContent = err.message; }
      finally { btn.disabled = false; btn.textContent = '登录工作台'; }
    });
  }
}

document.addEventListener('click', (e) => {
  const wrap = document.getElementById('user-menu-wrap');
  const pop = document.getElementById('user-menu-popover');
  if (pop?.classList.contains('open') && wrap && !wrap.contains(e.target)) pop.classList.remove('open');
});

async function bootApp() {
  initFluidUi();
  bindAuthForms();
  try {
    const status = await api('/api/auth/status');
    if (!status.initialized) { showAuthGate('setup'); return; }
    if (!status.authenticated) { showAuthGate('login', status.organizationName || ''); return; }
    showAppShell();
    await refreshBootstrap();
    await renderCurrentView();
  } catch (err) {
    showAuthGate('login');
    toast(err.message || '无法连接后端服务');
  }
}

bootApp();

export {
  api, authHref, toast, esc, refreshBootstrap, setActiveRole, setActiveClass, setActiveExam,
  navigate, toggleNotifications, searchRemote, askFromCommand, toggleMobileMenu, onGlobalSearch,
  renderCurrentView, handleFileSelect, remapImport, toggleImportRow, updateImportCell, commitImport,
  cancelImport, restoreVersion, toggleExamFlag, editCellScore, deleteExam, exportHeatmapCsv,
  addStudentGoal, addGrowthNote, promptCreateClass, promptAddStudent, VIEW_TITLES, state
};
