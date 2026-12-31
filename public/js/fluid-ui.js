// 液态玻璃灵动交互引擎：弹性导航胶囊、光标折光高光、KPI 数字滚动、侧边栏折叠、Ctrl+K 快捷指令浮层与通知抽屉

const RM = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;
const FINE = window.matchMedia?.('(hover: hover) and (pointer: fine)')?.matches || false;

/**
 * 1. 侧边栏液态玻璃高亮胶囊：弹性追踪当前激活导航按钮的位置与高度
 */
function syncNavPill() {
  const pill = document.getElementById('nav-active-pill');
  const active = document.querySelector('#nav-list .nav-btn.active');
  if (!pill || !active) return;
  const top = active.offsetTop;
  const height = active.offsetHeight;
  pill.style.opacity = '1';
  pill.style.height = `${height}px`;
  pill.style.transform = `translate3d(0, ${top}px, 0)`;
}

/**
 * 2. 侧边栏优雅折叠/展开（桌面端释放大表格与图表画布空间）
 */

let v46Hidden=false;
try{v46Hidden=localStorage.getItem('classlens_v46_sidebar_hidden')==='1'||(localStorage.getItem('classlens_v46_sidebar_hidden')==null&&localStorage.getItem('classlens_sidebar_collapsed')==='1')}catch{}
function v46SidebarSync(){
 const layout=document.querySelector('.app-layout'),side=document.getElementById('sidebar'),toggle=document.getElementById('v46-sidebar-toggle'),mobile=document.querySelector('.mobile-menu-btn');if(!layout||!side)return;
 const desktop=innerWidth>860;
 layout.classList.remove('sidebar-collapsed');layout.classList.toggle('v46-sidebar-hidden',desktop&&v46Hidden);
 const visible=desktop?!v46Hidden:side.classList.contains('open');
 side.inert=!visible;side.setAttribute('aria-hidden',String(!visible));if(!visible||!desktop)document.querySelectorAll('.v4-hover-card').forEach(e=>e.remove());
 if(toggle){toggle.setAttribute('aria-expanded',String(!v46Hidden));toggle.setAttribute('aria-label',v46Hidden?'展开侧边栏':'收起侧边栏');toggle.title=v46Hidden?'展开侧边栏':'收起侧边栏';const label=toggle.querySelector('span');if(label)label.textContent=v46Hidden?'展开侧栏':'收起侧栏'}
 if(mobile)mobile.setAttribute('aria-expanded',String(!desktop&&visible));
 if(desktop){side.classList.remove('open');document.getElementById('mobile-backdrop')?.classList.remove('open')}
 if(visible)requestAnimationFrame(syncNavPill)
}
window.v46SidebarRefresh=v46SidebarSync;
function toggleSidebarCollapse(){
 if(innerWidth<=860){window.app?.toggleMobileMenu(true);return}
 v46Hidden=!v46Hidden;try{localStorage.setItem('classlens_v46_sidebar_hidden',v46Hidden?'1':'0')}catch{}
 v46SidebarSync();[0,100,240].forEach(ms=>setTimeout(syncNavPill,ms))
}

/**
 * 3. 光标折光高光跟随（仅在桌面精细指针且非减弱动效模式启用，零 touch 干扰）
 */
function bindSpecularGlint() {
 const fine=matchMedia('(hover:hover) and (pointer:fine)'),reduce=matchMedia('(prefers-reduced-motion:reduce)');
 let card=null,last=null,frame=0;
 const active=()=>fine.matches&&!reduce.matches&&!document.documentElement.classList.contains('v49-motion-off')&&!document.hidden;
 const clear=()=>{if(card)card.classList.remove('glint-on');card=null;last=null;if(frame)cancelAnimationFrame(frame);frame=0};
 function render(){frame=0;if(!active()||!last||!last.el.isConnected){clear();return}
  if(card!==last.el){card?.classList.remove('glint-on');card=last.el}
  const rect=card.getBoundingClientRect();card.style.setProperty('--mx',Math.max(0,Math.min(rect.width,last.x-rect.left))+'px');card.style.setProperty('--my',Math.max(0,Math.min(rect.height,last.y-rect.top))+'px');card.classList.add('glint-on');
 }
 document.addEventListener('pointermove',e=>{if(!active()||e.pointerType!=='mouse'){clear();return}const el=e.target.closest?.('.card,.kpi-card,.v48-model-item,.v45-theme-tile');if(!el){clear();return}last={el,x:e.clientX,y:e.clientY};if(!frame)frame=requestAnimationFrame(render)},{passive:true});
 document.addEventListener('pointerout',e=>{if(!e.relatedTarget)clear()},{passive:true});document.addEventListener('visibilitychange',()=>{if(document.hidden)clear()});reduce.addEventListener?.('change',clear);fine.addEventListener?.('change',clear);
 window.addEventListener('scroll',clear,{passive:true,capture:true});
}


/**
 * 4. 关键 KPI 数字丝滑滚动动画（支持整数、小数和百分比后缀，减弱动效模式直接定格终值）
 */
function animateCounters(container = document) {
  const els = container.querySelectorAll('[data-count-to]');
  els.forEach((el) => {
    const target = Number(el.dataset.countTo);
    const suffix = el.dataset.countSuffix || '';
    const decimals = Number(el.dataset.countDecimals ?? (String(el.dataset.countTo).includes('.') ? 1 : 0));
    if (!Number.isFinite(target)) return;
    if (RM) {
      el.textContent = `${target.toFixed(decimals)}${suffix}`;
      return;
    }
    const start = performance.now();
    const duration = 560;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      // easeOutExpo
      const eased = t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
      const val = target * eased;
      el.textContent = `${val.toFixed(decimals)}${suffix}`;
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/**
 * 5. 全局 Spotlight 快捷指令浮层（Ctrl/Cmd + K）
 */
const QUICK_COMMANDS = [
  { title: '返回总工作台', sub: '查看今日课程、待办、学情与下一步行动', view: 'dashboard', tag: '首页' },
  { title: '打开我的课表与待办中心', sub: '管理今日排课、待办事项、截止提醒与通知', view: 'schedule', tag: '日常' },
  { title: '进入教学中心（计划 / 备课 / 作业 / 审卷 / 知识库）', sub: 'AI 辅助备课、分层作业与确定性试卷审核', view: 'teaching', tag: '教学' },
  { title: '打开班级事务与点名考勤', sub: '今日点名、请假联动、班会、值日、周报与教师协作', view: 'class-affairs', tag: '班务' },
  { title: '上传 Excel/CSV 成绩表', sub: '多工作表识别、异常定位、防宏/注入与一键撤销', view: 'scores', tag: '成绩' },
  { title: '查看班级分析与图表钻取', sub: '四分位箱线图、雷达图、热力图与跨班对比', view: 'class-analysis', tag: '分析' },
  { title: '查询学生个人成长档案', sub: '历次趋势、阶段目标、成长记录与知识点掌握', view: 'students', tag: '档案' },
  { title: '处理智能学情提醒', sub: '动态规则预警、延后、忽略与批量跟进', view: 'alerts', tag: '提醒' },
  { title: '查看 7 类临时分组与教学干预', sub: '分层策略与干预前后真实得分率变化评估', view: 'interventions', tag: '干预' },
  { title: '生成家校沟通草稿（需审核）', sub: '14 场景 × 7 风格，隐私合规检查，绝不自动发送', view: 'communications', tag: '家校' },
  { title: '问 AI 教研与工作台助手', sub: '接入真实大模型，结合授权教学数据自由提问与多轮追问', view: 'ai-chat', tag: 'AI' },
  { title: '导出 Word / Excel / PDF / CSV 报告', sub: '12 类专业报告与班级周报，导出前自动隐私审查', view: 'reports', tag: '报告' }
];

let cmdSearchTimer = null;

function openCommandPalette() {
  const modal = document.getElementById('cmd-backdrop');
  const inp = document.getElementById('cmd-input');
  if (!modal) return;
  modal.classList.add('open');
  if (inp) {
    inp.value = '';
    setTimeout(() => inp.focus(), 30);
  }
  renderCommandResults('');
}

function closeCommandPalette() {
  document.getElementById('cmd-backdrop')?.classList.remove('open');
}

function renderCommandResults(rawQ) {
  const box = document.getElementById('cmd-results');
  if (!box) return;
  const q = String(rawQ || '').trim();
  const qLow = q.toLowerCase();
  const matchedCmds = QUICK_COMMANDS.filter((c) => !qLow || c.title.toLowerCase().includes(qLow) || c.sub.toLowerCase().includes(qLow) || c.tag.includes(qLow));

  const renderHtml = (remote = null) => {
    const parts = [];
    if (remote?.students?.length) {
      parts.push('<div style="font-size:11px;font-weight:700;color:var(--ink-3);margin:6px 4px 4px;">授权学生档案</div>');
      remote.students.forEach((s) => {
        parts.push(`<button class="nav-btn" style="padding:8px 10px;" onclick="window.fluid.closeCommandPalette();window.app.navigate('students',{studentUid:'${s.student_uid}'})"><span class="nav-btn-left"><strong>${s.real_name}</strong><span style="font-size:12px;color:var(--ink-3);">${s.class_name}</span></span><span class="pill pill-blue tabular">${s.compositeRate ?? '—'}%</span></button>`);
      });
    }
    if (remote?.todos?.length) {
      parts.push('<div style="font-size:11px;font-weight:700;color:var(--ink-3);margin:8px 4px 4px;">匹配待办</div>');
      remote.todos.forEach((t) => {
        parts.push(`<button class="nav-btn" style="padding:8px 10px;" onclick="window.fluid.closeCommandPalette();window.app.navigate('schedule')"><span>${t.title}</span><span class="pill pill-warn">${t.due_date}</span></button>`);
      });
    }
    if (remote?.resources?.length) {
      parts.push('<div style="font-size:11px;font-weight:700;color:var(--ink-3);margin:8px 4px 4px;">教师知识库</div>');
      remote.resources.forEach((r) => {
        parts.push(`<button class="nav-btn" style="padding:8px 10px;" onclick="window.fluid.closeCommandPalette();window.app.navigate('teaching',{subTab:'resources'})"><span>${r.title}</span><span class="pill pill-green">${r.category}</span></button>`);
      });
    }
    if (matchedCmds.length) {
      parts.push('<div style="font-size:11px;font-weight:700;color:var(--ink-3);margin:8px 4px 4px;">快捷导航与工作指令</div>');
      matchedCmds.slice(0, 8).forEach((c) => {
        parts.push(`<button class="nav-btn" style="padding:9px 10px;" onclick="window.fluid.closeCommandPalette();window.app.navigate('${c.view}')"><div><div style="font-weight:650;font-size:13px;color:var(--ink-1);">${c.title}</div><div style="font-size:11.5px;color:var(--ink-3);">${c.sub}</div></div><span class="pill pill-muted">${c.tag}</span></button>`);
      });
    }
    if (q) {
      parts.push(`<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border);"><button class="btn btn-primary btn-sm" style="width:100%;" onclick="window.fluid.closeCommandPalette();window.app.askFromCommand('${q.replace(/'/g, '')}')">直接向 AI 助手提问：「${q}」</button></div>`);
    }
    box.innerHTML = parts.join('') || '<div class="inset" style="color:var(--ink-3);text-align:center;">未找到匹配项，可直接点击下方询问 AI 助手</div>';
  };

  renderHtml(null);
  if (q && window.app?.searchRemote) {
    clearTimeout(cmdSearchTimer);
    cmdSearchTimer = setTimeout(async () => {
      const remote = await window.app.searchRemote(q).catch(() => null);
      if (remote) renderHtml(remote);
    }, 160);
  }
}

function initFluidUi() {
  v46SidebarSync();
  bindSpecularGlint();
  window.addEventListener('resize', ()=>{v46SidebarSync();syncNavPill()});
  requestAnimationFrame(() => syncNavPill());

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    } else if (e.key === 'Escape') {
      closeCommandPalette();window.app?.toggleMobileMenu(false);
      document.getElementById('notif-popover')?.classList.remove('open');
    }
  });

  // Click outside closes notification popover
  document.addEventListener('click', (e) => {
    const pop = document.getElementById('notif-popover');
    if (pop?.classList.contains('open') && e.target?.isConnected && !e.target.closest('#notif-wrap')) {
      pop.classList.remove('open');
    }
  });
}

window.fluid = {
  syncNavPill,
  toggleSidebarCollapse,
  animateCounters,
  openCommandPalette,
  closeCommandPalette,
  renderCommandResults
};

export {  syncNavPill, toggleSidebarCollapse, bindSpecularGlint, animateCounters, openCommandPalette, closeCommandPalette, renderCommandResults, initFluidUi  };
