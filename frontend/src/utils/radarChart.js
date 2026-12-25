/**
 * SCRIPTORA — Pure Native SVG Radar / Spider Web Graph Renderer.
 *
 * - Scale: 0 to 100 with concentric polygon rings (20, 40, 60, 80, 100).
 * - Missing / null axes are NEVER plotted as 0 and NEVER misleadingly bridged.
 * - Responsive viewBox tuned for 320px–desktop viewports without label clipping.
 */

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapLabel(label, maxChars = 14) {
  const words = String(label || '').trim().split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length <= maxChars) {
      current = (current + ' ' + w).trim();
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 2);
}

/**
 * Render a radar chart SVG from axes: [{ label, value: number|null }]
 */
export function renderRadarChartSvg(axes = [], { size = 340, ariaLabel = 'Radar graph' } = {}) {
  const validAxes = Array.isArray(axes) ? axes : [];
  const n = validAxes.length;
  if (n < 3) {
    return `<div class="p-6 text-center text-xs text-slate-400">Requires at least 3 axes with available measurements to plot a web graph.</div>`;
  }

  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.29;
  const labelRadius = radius + 24;
  const levels = [20, 40, 60, 80, 100];

  const pt = (idx, r) => {
    const angle = (Math.PI * 2 * idx) / n - Math.PI / 2;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  };

  // Concentric polygon grid rings
  const gridRings = levels.map(lv => {
    const r = (lv / 100) * radius;
    const pts = Array.from({ length: n }, (_, i) => pt(i, r).map(v => v.toFixed(1)).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="#e2e8f0" stroke-width="1" />`;
  }).join('');

  // Radial axis lines
  const spokes = validAxes.map((_, i) => {
    const [x, y] = pt(i, radius);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#cbd5e1" stroke-width="1" />`;
  }).join('');

  // Numeric ring labels along top vertical axis
  const ringLabels = levels.map(lv => {
    const y = cy - (lv / 100) * radius;
    return `<text x="${cx + 4}" y="${(y + 3).toFixed(1)}" fill="#94a3b8" font-size="8.5" font-family="Inter, sans-serif">${lv}</text>`;
  }).join('');

  // Determine available points without bridging across missing (null) axes
  const parsedPts = validAxes.map((ax, i) => {
    const val = ax?.value;
    const available = typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 100;
    const [x, y] = available ? pt(i, (val / 100) * radius) : [null, null];
    return { ...ax, i, available, val: available ? Math.round(val) : null, x, y };
  });

  const allAvailable = parsedPts.every(p => p.available);
  let dataShape = '';
  if (allAvailable) {
    const polyPts = parsedPts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    dataShape = `<polygon points="${polyPts}" fill="rgba(37, 99, 235, 0.20)" stroke="#2563eb" stroke-width="2" stroke-linejoin="round" />`;
  } else {
    // Draw only segments between adjacent available axes (never bridge across missing axes!)
    const segs = [];
    for (let i = 0; i < n; i++) {
      const a = parsedPts[i];
      const b = parsedPts[(i + 1) % n];
      if (a.available && b.available) {
        segs.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#2563eb" stroke-width="2" stroke-linecap="round" />`);
      }
    }
    dataShape = segs.join('');
  }

  // Data point dots
  const dots = parsedPts
    .filter(p => p.available)
    .map(p => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.6" fill="#2563eb" stroke="#ffffff" stroke-width="1.5"><title>${escapeXml(p.label)}: ${p.val}/100</title></circle>`)
    .join('');

  // Axis labels + numeric value marker
  const labels = parsedPts.map(p => {
    const [lx, ly] = pt(p.i, labelRadius);
    const angle = (Math.PI * 2 * p.i) / n - Math.PI / 2;
    const cos = Math.cos(angle);
    const anchor = Math.abs(cos) < 0.2 ? 'middle' : (cos > 0 ? 'start' : 'end');
    const wrapped = wrapLabel(p.label, n >= 8 ? 12 : 15);
    const valStr = p.available ? String(p.val) : '—';
    const textEls = wrapped.map((line, li) =>
      `<tspan x="${lx.toFixed(1)}" dy="${li === 0 ? 0 : 10.5}">${escapeXml(line)}</tspan>`
    ).join('');
    return `
      <text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" text-anchor="${anchor}" fill="#334155" font-size="9.5" font-weight="600" font-family="Inter, sans-serif">
        ${textEls}
        <tspan x="${lx.toFixed(1)}" dy="11" fill="${p.available ? '#2563eb' : '#94a3b8'}" font-size="9" font-weight="700">${valStr}</tspan>
      </text>
    `;
  }).join('');

  return `
    <div class="w-full flex items-center justify-center overflow-hidden">
      <svg viewBox="0 0 ${size} ${size}" class="w-full max-w-[360px] h-auto" role="img" aria-label="${escapeXml(ariaLabel)}">
        ${gridRings}
        ${spokes}
        ${ringLabels}
        <text x="${cx + 3}" y="${cy + 3}" fill="#94a3b8" font-size="8" font-family="Inter, sans-serif">0</text>
        ${dataShape}
        ${dots}
        ${labels}
      </svg>
    </div>
  `;
}
