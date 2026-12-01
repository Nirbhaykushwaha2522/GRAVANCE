import { WEEK_LABELS } from './data.js';

/**
 * Renders a 12-week SVG recurrence vs. resolution bar+line chart.
 */
export function renderRecurrenceTrendSvg(clusters) {
  const width = 640;
  const height = 228;
  const padLeft = 36;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 32;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const weeklyRepeats = WEEK_LABELS.map((_, idx) =>
    clusters.reduce((acc, c) => acc + ((c.weeklyTrend && c.weeklyTrend[idx]) || 0), 0)
  );

  // Preventive resolution curve represents resolved root causes / prevented recurrences
  const weeklyPrevented = WEEK_LABELS.map((_, idx) => {
    const resolvedContrib = clusters
      .filter((c) => c.status === 'Root Cause Resolved' || c.status === 'Fix Scheduled')
      .reduce((acc, c) => acc + (idx >= 6 ? Math.max(1, Math.round(c.repeatCount / 6)) : 0), 0);
    return Math.min(24, resolvedContrib + Math.floor(idx / 3));
  });

  const maxVal = Math.max(12, ...weeklyRepeats, ...weeklyPrevented) + 3;
  const stepX = plotW / WEEK_LABELS.length;
  const barW = Math.min(22, stepX * 0.48);

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const gridLines = yTicks
    .map((val) => {
      const y = padTop + plotH - (val / maxVal) * plotH;
      return `
        <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="#E2E8F0" stroke-width="1" />
        <text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#64748B" font-size="11" font-family="JetBrains Mono, monospace">${val}</text>
      `;
    })
    .join('');

  const bars = WEEK_LABELS.map((label, idx) => {
    const val = weeklyRepeats[idx];
    const barH = (val / maxVal) * plotH;
    const x = padLeft + idx * stepX + (stepX - barW) / 2;
    const y = padTop + plotH - barH;
    const isLatest = idx === WEEK_LABELS.length - 1;
    return `
      <g class="chart-col" data-week-idx="${idx}" data-week-label="${label}" data-repeats="${val}" data-prevented="${weeklyPrevented[idx]}">
        <rect x="${(padLeft + idx * stepX).toFixed(1)}" y="${padTop}" width="${stepX.toFixed(1)}" height="${plotH}" fill="transparent" />
        <rect
          x="${x.toFixed(1)}"
          y="${y.toFixed(1)}"
          width="${barW.toFixed(1)}"
          height="${Math.max(2, barH).toFixed(1)}"
          rx="3"
          fill="${isLatest ? '#1D4ED8' : '#93C5FD'}"
        />
        <text
          x="${(padLeft + idx * stepX + stepX / 2).toFixed(1)}"
          y="${height - 10}"
          text-anchor="middle"
          fill="#64748B"
          font-size="11"
          font-family="JetBrains Mono, monospace"
        >${label}</text>
      </g>
    `;
  }).join('');

  const linePoints = WEEK_LABELS.map((_, idx) => {
    const x = padLeft + idx * stepX + stepX / 2;
    const y = padTop + plotH - (weeklyPrevented[idx] / maxVal) * plotH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  const lineDots = WEEK_LABELS.map((_, idx) => {
    const x = padLeft + idx * stepX + stepX / 2;
    const y = padTop + plotH - (weeklyPrevented[idx] / maxVal) * plotH;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#15803D" stroke="#FFFFFF" stroke-width="1.5" />`;
  }).join('');

  return {
    svg: `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="12-week repeat complaint volume and preventive interventions">
        ${gridLines}
        ${bars}
        <polyline fill="none" stroke="#15803D" stroke-width="2" stroke-linejoin="round" points="${linePoints}" />
        ${lineDots}
      </svg>
    `,
    weeklyRepeats,
    weeklyPrevented,
  };
}

/**
 * Renders an interactive spatial grid map of Bhopal's 10 municipal wards.
 */
export function renderWardMapSvg(wards, clusters, selectedWardId) {
  const cellW = 186;
  const cellH = 86;
  const gap = 14;
  const pad = 12;
  const width = pad * 2 + 3 * cellW + 2 * gap;
  const height = pad * 2 + 4 * cellH + 3 * gap;

  const tiles = wards
    .map((ward) => {
      const wardClusters = clusters.filter((c) => c.wardId === ward.id);
      const totalRepeats = wardClusters.reduce((sum, c) => sum + c.repeatCount, 0);
      const criticalCount = wardClusters.filter((c) => c.slaRisk === 'Critical').length;

      let fill = '#F8FAFC';
      let stroke = '#CBD5E1';
      let riskLabel = 'Low';
      let riskColor = '#475569';

      if (criticalCount > 0 || totalRepeats >= 10) {
        fill = '#FEF2F2';
        stroke = '#FCA5A5';
        riskLabel = 'High Repeat';
        riskColor = '#B91C1C';
      } else if (totalRepeats >= 6) {
        fill = '#FFFBEB';
        stroke = '#FCD34D';
        riskLabel = 'Elevated';
        riskColor = '#B45309';
      }

      const x = pad + ward.grid.col * (cellW + gap);
      const y = pad + ward.grid.row * (cellH + gap);
      const isSelected = ward.id === selectedWardId;

      return `
        <g
          class="ward-node ${isSelected ? 'is-selected' : ''}"
          data-ward-select="${ward.id}"
          role="button"
          tabindex="0"
          aria-label="${ward.name} (${ward.id}), ${totalRepeats} repeat complaints"
        >
          <rect
            class="ward-tile"
            x="${x}"
            y="${y}"
            width="${cellW}"
            height="${cellH}"
            rx="8"
            fill="${fill}"
            stroke="${isSelected ? '#1D4ED8' : stroke}"
            stroke-width="${isSelected ? '2.5' : '1.2'}"
          />
          <text x="${x + 14}" y="${y + 24}" fill="#64748B" font-size="11" font-weight="600" font-family="JetBrains Mono, monospace">${ward.id} · ${ward.zone}</text>
          <text x="${x + 14}" y="${y + 46}" fill="#0F172A" font-size="15" font-weight="700" font-family="Plus Jakarta Sans, sans-serif">${ward.name}</text>
          <text x="${x + 14}" y="${y + 68}" fill="${riskColor}" font-size="12" font-weight="600" font-family="JetBrains Mono, monospace">${totalRepeats} repeats · ${riskLabel}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg class="ward-map-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Bhopal municipal ward repeat-complaint spatial grid">
      ${tiles}
    </svg>
  `;
}
