// 灵动数据驱动图表组件（支持柱状图弹簧生长与点击下钻、SVG 折线自绘、箱线图、雷达图、进度条与 CSV 导出）

function renderHistogram(container, buckets, { onBucketClick = null } = {}) {
  if (!container) return;
  if (!buckets?.length) {
    container.innerHTML = '<div style="color:var(--ink-3);font-size:13px;">暂无分数段数据</div>';
    return;
  }
  const maxVal = Math.max(...buckets.map((b) => b.count), 1);
  container.innerHTML = `
    <div class="hist-wrap">
      ${buckets
        .map((b, i) => {
          const hPct = Math.round((b.count / maxVal) * 100);
          const grad = i === 0
            ? 'linear-gradient(180deg, #e05d56, #c63e38)'
            : i >= 4
              ? 'linear-gradient(180deg, #37be9b, #1e8f71)'
              : i === 3
                ? 'linear-gradient(180deg, #4292f4, #1e62c8)'
                : 'linear-gradient(180deg, #6aa6f0, #4479cc)';
          return `
            <div class="hist-col" data-bidx="${i}" style="${onBucketClick ? 'cursor:pointer;' : ''}" title="${b.label}：${b.count}人 (${b.ratio}%)${onBucketClick ? ' · 点击查看名单' : ''}">
              <div class="hist-count tabular">${b.count}人</div>
              <div class="hist-bar-slot">
                <div class="hist-bar" style="height:${Math.max(hPct, b.count > 0 ? 6 : 0)}%;background:${grad};animation-delay:${i * 55}ms;"></div>
              </div>
              <div class="hist-label">${b.short}</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
  if (onBucketClick) {
    container.querySelectorAll('.hist-col').forEach((el) => {
      el.setAttribute('role','button');el.tabIndex=0;el.classList.add('v48-clickable');el.setAttribute('aria-pressed','false');el.addEventListener('click', () => {container.querySelectorAll('.hist-col').forEach(n=>{n.dataset.v48Selected=String(n===el);n.setAttribute('aria-pressed',String(n===el))});onBucketClick(buckets[Number(el.dataset.bidx)])});
    });
  }
}

function renderTrendLine(container, points, { labelKey = 'title', valueKey = 'avgRate', unit = '%', color = 'var(--blue)' } = {}) {
  if (!container) return;
  if (!points?.length) {
    container.innerHTML = '<div style="color:var(--ink-3);font-size:13px;">暂无趋势数据</div>';
    return;
  }
  const W = 540, H = 204, padX = 48, padTop = 28, padBottom = 38;
  points=points.filter(p=>p[valueKey]!=null&&p[valueKey]!==''&&Number.isFinite(Number(p[valueKey])));
  if(!points.length){container.textContent='暂无有效趋势数据';return}
  const vals=points.map(p=>Number(p[valueKey]));
  let minV=Math.max(0,Math.floor(Math.min(...vals)-6)),maxV=Math.min(100,Math.ceil(Math.max(...vals)+6));
  if(maxV-minV<10){minV=Math.max(0,maxV-10);maxV=Math.min(100,minV+10)}
  const span=maxV-minV;

  const xs = (i) => (points.length === 1 ? W / 2 : padX + (i * (W - padX * 2)) / (points.length - 1));
  const ys = (v) => H - padBottom - ((v - minV) / span) * (H - padBottom - padTop);

  const lineD = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xs(i).toFixed(1)},${ys(vals[i]).toFixed(1)}`).join(' ');
  const areaD = points.length > 1 ? `${lineD} L${xs(points.length - 1).toFixed(1)},${H - padBottom} L${xs(0).toFixed(1)},${H - padBottom} Z` : '';
  const ticks = [minV, Math.round(minV + span / 2), maxV];
  const gradId = 'tg_' + Math.random().toString(36).slice(2, 7);

  container.innerHTML = `
    <svg class="v47-legacy-trend" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      <defs>
        <linearGradient id="${gradId}" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.24"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      ${ticks.map((t) => {
        const y = ys(t);
        return `<line x1="${padX}" y1="${y}" x2="${W - padX}" y2="${y}" stroke="var(--border-strong)" stroke-dasharray="3 4"/>
                <text x="${padX - 8}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="11.5" class="tabular">${t}${unit}</text>`;
      }).join('')}
      ${areaD ? `<path class="svg-area-fade" d="${areaD}" fill="url(#${gradId})"/>` : ''}
      ${points.length > 1 ? `<path class="svg-draw-line" d="${lineD}" fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
      ${points.map((p, i) => {
        const x = xs(i), y = ys(vals[i]);
        const shortTitle = String(p[labelKey]).replace(/^20\d\d[春秋上下]?/, '').slice(0, 8);
        return `<circle class="svg-dot" cx="${x}" cy="${y}" r="5" fill="#fff" stroke="${color}" stroke-width="2.6"><title>${String(p[labelKey]).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}: ${vals[i]}${unit}</title></circle>
                <text class="v47-value-label" x="${x}" y="${y - 12}" text-anchor="middle" fill="var(--ink-1)" font-size="12" font-weight="750" class="tabular">${vals[i]}${unit}</text>
                <text x="${x}" y="${H - 12}" text-anchor="middle" fill="var(--ink-3)" font-size="11.5">${shortTitle.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</text>`;
      }).join('')}
    </svg>
  `;
}

function renderBoxPlot(container, boxPlots) {
  if (!container) return;
  if (!boxPlots?.length) {
    container.innerHTML = '<div style="color:var(--ink-3);font-size:13px;">暂无箱线图数据</div>';
    return;
  }
  const W = 540, H = 205, padL = 44, padR = 20, padT = 18, padB = 34;
  const ys = (pct) => H-padB-(Math.max(0,Math.min(100,pct))/100)*(H-padB-padT);
  const slotW = (W - padL - padR) / boxPlots.length;

  container.innerHTML = `
    <svg class="v47-boxplot" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
      ${[0, 20, 40, 60, 80, 100].map((v) => {
        const y = ys(v);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${v === 60 ? 'rgba(181,111,16,0.38)' : 'var(--border)'}" stroke-dasharray="${v === 60 ? '4 3' : '2 4'}"/>
                <text x="${padL - 7}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-size="11" class="tabular">${v}%</text>`;
      }).join('')}
      ${boxPlots.map((b, i) => {
        const cx = padL + slotW * (i + 0.5);
        const bw = Math.min(36, slotW * 0.46);
        const yMin = ys(b.min), yQ1=ys(b.q1), yMed=ys(b.median), yQ3 = ys(Math.min(100, b.q3)), yMax = ys(Math.min(100, b.max));
        return `
          <g style="cursor:pointer;">
            <title>${b.subject}（满分${b.raw.fullScore}）：最低 ${b.raw.min} / Q1 ${b.raw.q1} / 中位 ${b.raw.median} / Q3 ${b.raw.q3} / 最高 ${b.raw.max}</title>
            <g class="v47-box-mark"><line x1="${cx}" y1="${yMax}" x2="${cx}" y2="${yMin}" stroke="var(--blue)" stroke-width="1.6"/>
            <line x1="${cx - bw * 0.36}" y1="${yMax}" x2="${cx + bw * 0.36}" y2="${yMax}" stroke="var(--blue)" stroke-width="1.6"/>
            <line x1="${cx - bw * 0.36}" y1="${yMin}" x2="${cx + bw * 0.36}" y2="${yMin}" stroke="var(--blue)" stroke-width="1.6"/>
            <rect x="${cx - bw / 2}" y="${yQ3}" width="${bw}" height="${Math.max(3, yQ1 - yQ3)}" rx="6" fill="rgba(54,136,236,0.20)" stroke="var(--blue)" stroke-width="1.8"/>
            <line x1="${cx - bw / 2}" y1="${yMed}" x2="${cx + bw / 2}" y2="${yMed}" stroke="var(--green)" stroke-width="2.8" stroke-linecap="round"/>
            </g><text x="${cx}" y="${H - 11}" text-anchor="middle" fill="var(--ink-2)" font-size="12" font-weight="650">${b.subject}</text>
          </g>
        `;
      }).join('')}
    </svg>
  `;
}

function renderRadarChart(container, items) {
  if (!container) return;
  if (!items || items.length < 3) {
    container.innerHTML = '<div style="color:var(--ink-3);font-size:13px;">雷达图需要至少 3 门授权学科数据</div>';
    return;
  }
  const size = 266, cx = size / 2, cy = size / 2, maxR = 86, n = items.length;
  const angle = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  const pt = (i, r) => [cx + r * Math.cos(angle(i)), cy + r * Math.sin(angle(i))];
  const primaryPts = items.map((it, i) => pt(i, (Math.max(0, Math.min(100, it.value)) / 100) * maxR));
  const hasSecondary = items.some((it) => typeof it.secondary === 'number');
  const secPts = hasSecondary ? items.map((it, i) => pt(i, (Math.max(0, Math.min(100, it.secondary || 0)) / 100) * maxR)) : [];

  container.innerHTML = `
    <svg class="v47-radar" viewBox="0 0 ${size} ${size}" style="width:100%;max-width:280px;margin:0 auto;display:block;">
      ${[0.4, 0.6, 0.8, 1.0].map((r) => `<polygon points="${items.map((_, i) => pt(i, r * maxR).map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="var(--border-strong)" stroke-width="1"/>`).join('')}
      ${items.map((it, i) => {
        const [ex, ey] = pt(i, maxR), [lx, ly] = pt(i, maxR + 21);
        return `<line x1="${cx}" y1="${cy}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="var(--border)"/>
                <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" fill="var(--ink-2)" font-size="12" font-weight="650">${it.label}</text>`;
      }).join('')}
      ${hasSecondary ? `<polygon class="v47-radar-value" points="${secPts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="rgba(30,143,113,0.14)" stroke="var(--green)" stroke-width="1.8" stroke-dasharray="4 3"/>` : ''}
      <polygon class="svg-area-fade v47-radar-value" points="${primaryPts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="rgba(54,136,236,0.20)" stroke="var(--blue)" stroke-width="2.4"/>
      ${primaryPts.map(([x, y], i) => `<circle class="svg-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.8" fill="var(--blue)"><title>${items[i].label}: ${items[i].value}%</title></circle>`).join('')}
    </svg>
  `;
}

function renderHorizontalBars(container, items, { colorFn } = {}) {
  if (!container) return;
  if (!items?.length) {
    container.innerHTML = '<div style="color:var(--ink-3);font-size:13px;">暂无明细数据</div>';
    return;
  }
  const maxVal = Math.max(...items.map((x) => Number(x.value || 0)), 1);
  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:11px;">
      ${items.map((it, idx) => {
        const pct = Math.min(100, Math.round((Number(it.value || 0) / (it.max || maxVal)) * 100));
        const col = colorFn ? colorFn(it, idx) : 'var(--blue)';
        return `
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12.5px;margin-bottom:4px;gap:8px;">
              <span style="font-weight:650;color:var(--ink-1);">${it.label}${it.sub ? ` <span style="font-weight:400;color:var(--ink-3);">${it.sub}</span>` : ''}</span>
              <span class="tabular" style="font-weight:750;color:${col};white-space:nowrap;">${it.display ?? `${it.value}${it.unit || ''}`}</span>
            </div>
            <div style="height:9px;border-radius:999px;background:rgba(22,56,98,0.07);overflow:hidden;">
              <div class="v47-meter-fill" style="height:100%;width:${pct}%;background:${col};border-radius:999px;transition:width 460ms var(--spring-soft);"></div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function heatmapCellStyle(rate, status) {
  if (status !== 'PRESENT' || rate === null) return 'background:var(--surface-2);color:var(--ink-3);';
  if (rate >= 88) return 'background:rgba(30,143,113,0.19);color:#145b46;';
  if (rate >= 78) return 'background:rgba(30,98,200,0.14);color:#164896;';
  if (rate >= 60) return 'background:rgba(181,111,16,0.14);color:#8a5508;';
  return 'background:rgba(198,62,56,0.16);color:#9c2c25;';
}

function downloadTableCsv(filename, headers, rows) {
  const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + [headers.map(escCsv).join(','), ...rows.map((r) => r.map(escCsv).join(','))].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : filename + '.csv';
  a.click();
  URL.revokeObjectURL(url);
}

export {  renderHistogram, renderTrendLine, renderBoxPlot, renderRadarChart, renderHorizontalBars, heatmapCellStyle, downloadTableCsv  };
