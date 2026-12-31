/* 图表平滑生长动画与界面局部交互反馈 */
(function () {
  const sel = 'svg.v47-trend,svg.v47-legacy-trend,svg.v47-boxplot,svg.v47-radar,.hist-wrap,.v41-pie,.v47-meter-fill,table:has(.hm-cell)';
  const seen = new WeakSet();
  const pending = new Map();
  const active = new Map();
  let raf = 0;
  let hiddenAt = 0;
  const duration = 1250;
  const delay = 140;
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => x * x * (3 - 2 * x);

  const enabled = () => {
    try {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      return localStorage.getItem('classlens_chart_animation') !== 'off';
    } catch {
      return true;
    }
  };

  function setEnabled(v) {
    try {
      localStorage.setItem('classlens_chart_animation', v ? 'on' : 'off');
    } catch {}
    if (!v) {
      for (const [el, a] of [...pending, ...active]) {
        a.restore();
        el.removeAttribute('data-v48-motion');
      }
      pending.clear();
      active.clear();
    }
  }

  function pairMap(str, fn) {
    return str.replace(/(-?(?:\d+\.?\d*|\.\d+)),\s*(-?(?:\d+\.?\d*|\.\d+))/g, (_m, x, y) => fn(Number(x), Number(y)));
  }

  function prepare(el) {
    const draws = [];
    const restores = [];
    const add = (draw, restore) => {
      draws.push(draw);
      restores.push(restore);
    };

    function attr(n, name, fn) {
      const orig = n.getAttribute(name);
      if (orig == null) return;
      add((t) => n.setAttribute(name, fn(orig, t)), () => n.setAttribute(name, orig));
    }

    function style(n, name, fn) {
      const orig = n.style.getPropertyValue(name);
      const priority = n.style.getPropertyPriority(name);
      add(
        (t) => n.style.setProperty(name, fn(t)),
        () => (orig ? n.style.setProperty(name, orig, priority) : n.style.removeProperty(name))
      );
    }

    if (el.matches('svg.v47-trend,svg.v47-legacy-trend')) {
      const vb = el.viewBox.baseVal;
      const legacy = el.classList.contains('v47-legacy-trend');
      const base = vb.height - (legacy ? 38 : 45);
      const l = 46;
      const w = Math.max(1, vb.width - 75);
      const local = (x, t) => ease(clamp((t - clamp((x - l) / w) * 0.19) / 0.81));
      const data = legacy ? el : el.querySelector('.v47-trend-data');
      if (!data) return null;
      for (const path of data.querySelectorAll(legacy ? '.svg-draw-line,.svg-area-fade' : 'path')) {
        attr(path, 'd', (orig, t) => pairMap(orig, (x, y) => x.toFixed(2) + ',' + (base + (y - base) * local(x, t)).toFixed(2)));
      }
      for (const c of data.querySelectorAll(legacy ? 'circle.svg-dot' : 'circle.v46-data-dot')) {
        const x = Number(c.getAttribute('cx'));
        attr(c, 'cy', (orig, t) => (base + (Number(orig) - base) * local(x, t)).toFixed(2));
        style(c, 'opacity', (t) => String(clamp(local(x, t) * 4)));
      }
      for (const n of data.querySelectorAll(legacy ? '.v47-value-label' : 'text')) {
        const x = Number(n.getAttribute('x'));
        attr(n, 'y', (orig, t) => (base + (Number(orig) - base) * local(x, t)).toFixed(2));
        style(n, 'opacity', (t) => String(clamp((local(x, t) - 0.25) * 2)));
      }
    } else if (el.matches('.hist-wrap')) {
      [...el.querySelectorAll('.hist-bar')].forEach((n, i) => {
        style(n, 'transform-origin', () => 'bottom center');
        style(n, 'transform', (t) => 'scaleY(' + ease(clamp((t - Math.min(i, 7) * 0.035) / 0.755)) + ')');
      });
    } else if (el.matches('.v47-meter-fill')) {
      style(el, 'transform-origin', () => 'left center');
      style(el, 'transform', (t) => 'scaleX(' + ease(t) + ')');
    } else if (el.matches('svg.v47-boxplot')) {
      [...el.querySelectorAll('.v47-box-mark')].forEach((n, i) => {
        style(n, 'transform-box', () => 'fill-box');
        style(n, 'transform-origin', () => 'center bottom');
        style(n, 'transform', (t) => 'scaleY(' + Math.max(0.015, ease(clamp((t - Math.min(i, 7) * 0.035) / 0.755))) + ')');
      });
    } else if (el.matches('svg.v47-radar')) {
      const vb = el.viewBox.baseVal;
      const cx = vb.width / 2;
      const cy = vb.height / 2;
      for (const n of el.querySelectorAll('.v47-radar-value')) {
        attr(n, 'points', (orig, t) =>
          pairMap(orig, (x, y) => (cx + (x - cx) * ease(t)).toFixed(2) + ',' + (cy + (y - cy) * ease(t)).toFixed(2))
        );
      }
      for (const n of el.querySelectorAll('circle.svg-dot')) {
        attr(n, 'cx', (orig, t) => (cx + (Number(orig) - cx) * ease(t)).toFixed(2));
        attr(n, 'cy', (orig, t) => (cy + (Number(orig) - cy) * ease(t)).toFixed(2));
      }
    } else if (el.matches('.v41-pie')) {
      const pass = Number(el.dataset.v48Pass);
      if (!Number.isFinite(pass) || el.dataset.v48Pass === '') return null;
      style(el, 'background', (t) => {
        const end = 100 * ease(t);
        const green = Math.min(pass, end);
        return `conic-gradient(var(--green) 0% ${green}%, var(--danger) ${green}% ${end}%, var(--border) ${end}% 100%)`;
      });
    } else if (el.matches('table:has(.hm-cell)')) {
      const tbody = el.tBodies[0];
      if (tbody) style(tbody, 'opacity', (t) => String(0.12 + 0.88 * ease(t)));
    }

    if (!draws.length) return null;
    return {
      ready: null,
      start: null,
      draw: (t) => {
        for (const fn of draws) fn(t);
      },
      restore: () => {
        for (const fn of restores) fn();
      }
    };
  }

  function isVisible(el) {
    if (!el.isConnected || document.hidden || document.querySelector('dialog[open]') || el.closest('[aria-busy=true]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
    return h >= Math.min(r.height * 0.35, 90) && w >= Math.min(r.width * 0.25, 70);
  }

  function register(el) {
    if (!el?.isConnected || seen.has(el)) return;
    seen.add(el);
    if (!enabled()) return;
    const a = prepare(el);
    if (!a) return;
    a.draw(0);
    el.dataset.v48Motion = 'waiting';
    pending.set(el, a);
    kick();
  }

  function scan(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(sel)) register(node);
    node.querySelectorAll(sel).forEach((el) => register(el));
  }

  function tick(now) {
    raf = 0;
    if (document.hidden) return;
    let again = false;
    for (const [el, a] of pending) {
      if (!el.isConnected) {
        a.restore();
        pending.delete(el);
        continue;
      }
      if (!isVisible(el)) {
        a.ready = null;
        continue;
      }
      if (a.ready == null) a.ready = now;
      if (now - a.ready < delay) {
        again = true;
        continue;
      }
      pending.delete(el);
      active.set(el, a);
      a.start = now;
      el.dataset.v48Motion = 'running';
      again = true;
    }
    for (const [el, a] of active) {
      if (!el.isConnected) {
        a.restore();
        active.delete(el);
        continue;
      }
      const t = clamp((now - a.start) / duration);
      a.draw(t);
      if (t >= 1) {
        a.restore();
        el.dataset.v48Motion = 'done';
        active.delete(el);
      } else {
        again = true;
      }
    }
    if (again) kick();
  }

  function kick() {
    if (!raf && !document.hidden) raf = requestAnimationFrame(tick);
  }

  function settings(root) {
    const card = root?.querySelector?.('.v45-appearance');
    if (!card || card.querySelector('.v48-chart-setting')) return;
    const label = document.createElement('label');
    label.className = 'v46-motion-settings v48-chart-setting';
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = enabled();
    c.setAttribute('aria-label', '启用图表生长动画');
    c.onchange = () => setEnabled(c.checked);
    const text = document.createElement('span');
    text.textContent = '图表生长动画（打开统计视图时平滑展开，遵循系统减弱动效设置）';
    label.append(c, text);
    card.append(label);
  }

  function refresh(root) {
    if (!root) return;
    scan(root);
    settings(root);
    kick();
  }

  window.v48Charts = { refresh, setEnabled };
  refresh(document.getElementById('page-root'));
  scan(document.body);

  new MutationObserver((rs) => {
    for (const r of rs) {
      for (const node of r.addedNodes) scan(node);
    }
    const root = document.getElementById('page-root');
    if (root && !root.hasAttribute('aria-busy')) settings(root);
    kick();
  }).observe(document.body, { childList: true, subtree: true });

  window.addEventListener('scroll', kick, { passive: true, capture: true });
  window.addEventListener('resize', kick, { passive: true });
  document.addEventListener('close', kick, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = performance.now();
    else {
      const elapsed = performance.now() - hiddenAt;
      for (const a of active.values()) a.start += elapsed;
      for (const a of pending.values()) a.ready = null;
      kick();
    }
  });
})();

/* 局部按键涟漪与轻量回弹反馈 */
(function () {
  const root = document.documentElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const targets = 'button.btn,button.nav-btn,button.seg-tab,button.v45-theme-tile,button.v46-sidebar-toggle,.hist-col.v48-clickable';
  let off = false;
  try {
    off = localStorage.getItem('classlens_ui_motion') === 'off';
  } catch {}
  root.classList.toggle('v49-motion-off', off);
  const enabled = () => !root.classList.contains('v49-motion-off') && !reduce.matches;
  const ripples = new Map();
  const rebounds = new WeakMap();
  let down = null;

  function clearPulse(el) {
    const r = ripples.get(el);
    if (!r) return;
    clearTimeout(r.timer);
    r.layer.remove();
    if (r.tempPosition && el.style.position === 'relative') {
      if (r.position) el.style.setProperty('position', r.position, r.priority);
      else el.style.removeProperty('position');
    }
    ripples.delete(el);
  }

  function pulse(el, evt) {
    clearPulse(el);
    if (!enabled()) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.min(rect.width, Math.max(0, evt.clientX - rect.left));
    const y = Math.min(rect.height, Math.max(0, evt.clientY - rect.top));
    const size = 2 * Math.sqrt(Math.max(x, rect.width - x) ** 2 + Math.max(y, rect.height - y) ** 2);
    const layer = document.createElement('span');
    const wave = document.createElement('span');
    layer.className = 'v49-ripple';
    layer.setAttribute('aria-hidden', 'true');
    wave.className = 'v49-ripple-wave';
    wave.style.cssText = `left:${x}px;top:${y}px;width:${size}px;height:${size}px`;
    layer.append(wave);
    const position = el.style.getPropertyValue('position');
    const priority = el.style.getPropertyPriority('position');
    const tempPosition = getComputedStyle(el).position === 'static';
    if (tempPosition) el.style.position = 'relative';
    el.append(layer);
    const timer = setTimeout(() => clearPulse(el), 560);
    ripples.set(el, { layer, timer, tempPosition, position, priority });
  }

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || !enabled()) return;
      const el = e.target?.closest?.(targets);
      if (!el || el.matches(':disabled,[aria-disabled=true]') || e.target.closest('input,select,textarea')) return;
      down = el;
      try {
        rebounds.get(el)?.cancel();
      } catch {}
      pulse(el, e);
    },
    { passive: true, capture: true }
  );

  document.addEventListener(
    'pointerup',
    (e) => {
      const el = down;
      down = null;
      if (!enabled() || !el?.isConnected || !el.contains(e.target) || el.matches('.hist-col') || typeof el.animate !== 'function') return;
      try {
        const a = el.animate([{ scale: '.975' }, { scale: '1.012', offset: 0.55 }, { scale: '1' }], {
          duration: 220,
          easing: 'cubic-bezier(.22,.8,.28,1)'
        });
        rebounds.set(el, a);
        a.onfinish = () => {
          if (rebounds.get(el) === a) rebounds.delete(el);
        };
      } catch {}
    },
    { passive: true, capture: true }
  );

  document.addEventListener('pointercancel', () => { down = null; }, { passive: true, capture: true });

  function clearAll() {
    for (const el of [...ripples.keys()]) clearPulse(el);
    document.querySelectorAll('.glint-on').forEach((e) => e.classList.remove('glint-on'));
  }

  reduce.addEventListener?.('change', () => {
    if (!enabled()) clearAll();
  });

  function init(node) {
    if (node.nodeType !== 1) return;
    const mark = (q, cls) => {
      if (node.matches(q)) node.classList.add(cls);
      node.querySelectorAll(q).forEach((x) => x.classList.add(cls));
    };
    mark('.kpi-card,.v48-model-item,.v45-theme-tile,button.inset', 'v49-hoverable');
    mark(targets, 'v49-pressable');
    mark('.data-table tbody tr', 'v49-row-focus');
    mark('.v48-drill,.v41-tooltip:not([hidden])', 'v49-local-enter');
  }

  function setting() {
    const card = document.querySelector('.v45-appearance');
    if (!card || card.querySelector('.v49-motion-setting')) return;
    const row = document.createElement('label');
    row.className = 'v46-motion-settings v49-motion-setting';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !root.classList.contains('v49-motion-off');
    input.setAttribute('aria-label', '启用界面灵动反馈');
    const text = document.createElement('span');
    text.textContent = '界面灵动反馈（玻璃光泽、点击涟漪与轻量回弹；遵循系统减弱动效）';
    row.append(input, text);
    input.onchange = () => {
      root.classList.toggle('v49-motion-off', !input.checked);
      try {
        localStorage.setItem('classlens_ui_motion', input.checked ? 'on' : 'off');
      } catch {}
      if (!input.checked) clearAll();
    };
    card.append(row);
  }

  function refresh(rootNode) {
    if (rootNode) init(rootNode);
    setting();
  }

  window.v49Feedback = { refresh };
  refresh(document.body);
  new MutationObserver((rs) => {
    for (const r of rs) {
      for (const n of r.addedNodes) init(n);
    }
    setting();
  }).observe(document.body, { childList: true, subtree: true });
})();
