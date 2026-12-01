import {
  DEPARTMENTS,
  INITIAL_ACTIONS,
  INITIAL_CLUSTERS,
  INITIAL_TICKETS,
  INITIAL_WARDS,
  LIFECYCLE_STAGES,
  SIMULATOR_PRESETS,
  STORAGE_KEY,
} from './data.js';
import { analyzeComplaintSimilarity } from './nlp.js';
import { renderRecurrenceTrendSvg, renderWardMapSvg } from './charts.js';

const VIEW_TITLES = {
  clusters: 'Root-Cause Clusters',
  ledger: 'Repeat Ledger',
  wards: 'Ward Hotspots',
  simulator: 'Intake Simulator',
  actions: 'Preventive Actions',
  brief: 'Challenge Brief',
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInr(amount) {
  const num = Number(amount) || 0;
  return '₹' + num.toLocaleString('en-IN');
}

function loadInitialData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.clusters) && Array.isArray(parsed.tickets)) {
        return {
          wards: deepClone(INITIAL_WARDS),
          clusters: parsed.clusters,
          tickets: parsed.tickets,
          actions: Array.isArray(parsed.actions) ? parsed.actions : deepClone(INITIAL_ACTIONS),
        };
      }
    }
  } catch {
    // Fallback to clean seed dataset if storage is unavailable or corrupted
  }
  return {
    wards: deepClone(INITIAL_WARDS),
    clusters: deepClone(INITIAL_CLUSTERS),
    tickets: deepClone(INITIAL_TICKETS),
    actions: deepClone(INITIAL_ACTIONS),
  };
}

const initial = loadInitialData();

const state = {
  activeView: 'clusters',
  wards: initial.wards,
  clusters: initial.clusters,
  tickets: initial.tickets,
  actions: initial.actions,

  selectedClusterId: null,
  selectedWardId: 'W-14',

  filters: {
    search: '',
    department: 'All',
    status: 'All',
    wardId: 'All',
    ledgerStatus: 'All',
    actionDept: 'All',
    actionStatus: 'All',
  },

  ledgerSort: {
    col: 'createdAt',
    dir: 'desc',
  },

  simulator: {
    text: SIMULATOR_PRESETS[0].text,
    wardId: SIMULATOR_PRESETS[0].wardId,
    department: 'Auto-Detect',
    channel: SIMULATOR_PRESETS[0].channel,
    isAnalyzing: false,
    result: null,
    committedTicketId: null,
  },
};

function persistState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        clusters: state.clusters,
        tickets: state.tickets,
        actions: state.actions,
      })
    );
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

function showToast(message) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  region.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 3200);
}

function getWardById(wardId) {
  return state.wards.find((w) => w.id === wardId) || { id: wardId, name: wardId, zone: '' };
}

function getStatusTone(status) {
  if (status === 'Root Cause Resolved' || status === 'Prevented') return 'is-nominal';
  if (status === 'Fix Scheduled' || status === 'Assigned') return 'is-cobalt';
  if (status === 'Field Audit' || status === 'Closed (Recurred)') return 'is-warning';
  if (status === 'Identified' || status === 'Open') return 'is-critical';
  return 'is-neutral';
}

function getRiskTone(risk) {
  if (risk === 'Critical') return 'is-critical';
  if (risk === 'Warning') return 'is-warning';
  return 'is-nominal';
}

function computeKpis() {
  const totalRepeats = state.clusters.reduce((sum, c) => sum + c.repeatCount, 0);
  const totalClusters = state.clusters.length;
  const resolvedClusters = state.clusters.filter((c) => c.status === 'Root Cause Resolved').length;
  const criticalClusters = state.clusters.filter(
    (c) => c.slaRisk === 'Critical' && c.status !== 'Root Cause Resolved'
  ).length;
  const totalSavings = state.clusters.reduce((sum, c) => sum + (c.estimatedSavingsInr || 0), 0);
  const completedActions = state.actions.filter((a) => a.completed).length;

  // Preventable repeat share: repeat occurrences beyond initial ticket
  const preventableTickets = state.clusters.reduce(
    (sum, c) => sum + Math.max(0, c.repeatCount - 1),
    0
  );
  const preventableRate = totalRepeats > 0 ? Math.round((preventableTickets / totalRepeats) * 100) : 0;

  return {
    totalRepeats,
    totalClusters,
    resolvedClusters,
    criticalClusters,
    totalSavings,
    completedActions,
    totalActions: state.actions.length,
    preventableRate,
  };
}

function getFilteredClusters() {
  const q = state.filters.search.trim().toLowerCase();
  return state.clusters.filter((c) => {
    if (state.filters.department !== 'All' && c.department !== state.filters.department) {
      return false;
    }
    if (state.filters.status !== 'All' && c.status !== state.filters.status) {
      return false;
    }
    if (state.filters.wardId !== 'All' && c.wardId !== state.filters.wardId) {
      return false;
    }
    if (q) {
      const ward = getWardById(c.wardId);
      const haystack = `${c.id} ${c.title} ${c.department} ${c.symptomSummary} ${c.systemicRootCause} ${ward.name} ${c.wardId}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

function getFilteredTickets() {
  const q = state.filters.search.trim().toLowerCase();
  const list = state.tickets.filter((t) => {
    if (state.filters.department !== 'All' && t.department !== state.filters.department) {
      return false;
    }
    if (state.filters.ledgerStatus !== 'All' && t.status !== state.filters.ledgerStatus) {
      return false;
    }
    if (state.filters.wardId !== 'All' && t.wardId !== state.filters.wardId) {
      return false;
    }
    if (q) {
      const ward = getWardById(t.wardId);
      const haystack = `${t.id} ${t.clusterId} ${t.department} ${t.description} ${ward.name} ${t.citizenChannel}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const { col, dir } = state.ledgerSort;
  const factor = dir === 'asc' ? 1 : -1;

  return [...list].sort((a, b) => {
    const valA = a[col];
    const valB = b[col];
    if (typeof valA === 'number' && typeof valB === 'number') {
      return (valA - valB) * factor;
    }
    return String(valA).localeCompare(String(valB)) * factor;
  });
}

function setActiveView(viewId) {
  if (!VIEW_TITLES[viewId]) return;
  state.activeView = viewId;

  document.querySelectorAll('.nav-item[data-nav]').forEach((btn) => {
    const isMatch = btn.getAttribute('data-nav') === viewId;
    btn.classList.toggle('is-active', isMatch);
    if (isMatch) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });

  const titleEl = document.getElementById('topbar-view-title');
  if (titleEl) {
    titleEl.textContent = VIEW_TITLES[viewId];
  }

  closeMobileSidebar();
  renderCurrentView();
}

function openMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const btn = document.getElementById('mobile-menu-btn');
  if (sidebar) sidebar.classList.add('is-open');
  if (backdrop) backdrop.hidden = false;
  if (btn) btn.setAttribute('aria-expanded', 'true');
}

function closeMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const btn = document.getElementById('mobile-menu-btn');
  if (sidebar) sidebar.classList.remove('is-open');
  if (backdrop) backdrop.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function openClusterDrawer(clusterId) {
  const cluster = state.clusters.find((c) => c.id === clusterId);
  if (!cluster) return;
  state.selectedClusterId = clusterId;
  renderClusterDrawer();
}

function closeClusterDrawer() {
  state.selectedClusterId = null;
  const drawer = document.getElementById('cluster-drawer');
  const backdrop = document.getElementById('cluster-drawer-backdrop');
  if (drawer) {
    drawer.hidden = true;
    drawer.setAttribute('aria-hidden', 'true');
    drawer.innerHTML = '';
  }
  if (backdrop) {
    backdrop.hidden = true;
  }
}

function renderClusterDrawer() {
  const drawer = document.getElementById('cluster-drawer');
  const backdrop = document.getElementById('cluster-drawer-backdrop');
  if (!drawer || !backdrop) return;

  const cluster = state.clusters.find((c) => c.id === state.selectedClusterId);
  if (!cluster) {
    closeClusterDrawer();
    return;
  }

  const ward = getWardById(cluster.wardId);
  const linkedTickets = state.tickets.filter((t) => t.clusterId === cluster.id);
  const linkedActions = state.actions.filter((a) => a.clusterId === cluster.id);

  drawer.innerHTML = `
    <div class="drawer-header">
      <div>
        <div class="cluster-meta-line">
          <span class="cluster-id">${escapeHtml(cluster.id)}</span>
          <span aria-hidden="true">·</span>
          <span>${escapeHtml(cluster.department)}</span>
          <span aria-hidden="true">·</span>
          <span>${escapeHtml(ward.id)} ${escapeHtml(ward.name)}</span>
        </div>
        <h2 class="panel-title" style="margin-top: 6px; font-size: 18px;">${escapeHtml(cluster.title)}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-drawer aria-label="Close cluster inspection">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>

    <div class="drawer-body">
      <div class="kpi-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr));">
        <div class="kpi-cell" style="padding: 14px 16px;">
          <div class="kpi-label">Repeat Reports</div>
          <div class="kpi-value" style="font-size: 20px;">${cluster.repeatCount}</div>
        </div>
        <div class="kpi-cell" style="padding: 14px 16px;">
          <div class="kpi-label">Avg SLA Time</div>
          <div class="kpi-value" style="font-size: 20px;">${cluster.avgResolutionHours}h</div>
        </div>
        <div class="kpi-cell" style="padding: 14px 16px;">
          <div class="kpi-label">Est. Savings</div>
          <div class="kpi-value" style="font-size: 20px;">${formatInr(cluster.estimatedSavingsInr)}</div>
        </div>
      </div>

      <div>
        <div class="drawer-section-title">Preventive Lifecycle Stage</div>
        <div class="lifecycle-stepper" role="group" aria-label="Cluster lifecycle stage">
          ${LIFECYCLE_STAGES.map((stage) => {
            const isCurrent = cluster.status === stage;
            return `
              <button
                type="button"
                class="stage-btn ${isCurrent ? 'is-current' : ''}"
                data-set-cluster-status="${escapeHtml(stage)}"
                data-cluster-id="${escapeHtml(cluster.id)}"
              >${escapeHtml(stage)}</button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="comparison-split">
        <div>
          <div class="comparison-col-label">Surface Symptom</div>
          <p style="font-size: 13.5px; color: var(--text-secondary);">${escapeHtml(cluster.symptomSummary)}</p>
        </div>
        <div>
          <div class="comparison-col-label">Systemic Root Cause</div>
          <p style="font-size: 13.5px; color: var(--text-primary); font-weight: 500;">${escapeHtml(cluster.systemicRootCause)}</p>
        </div>
      </div>

      <div>
        <div class="drawer-section-title">Recommended Preventive Engineering Fix</div>
        <p style="font-size: 14px; color: var(--text-primary); background: var(--bg-canvas); border: 1px solid var(--border-hairline); padding: 14px; border-radius: 8px;">
          ${escapeHtml(cluster.preventiveAction)}
        </p>
      </div>

      <div>
        <div class="drawer-section-title">Preventive Checklist (${linkedActions.filter((a) => a.completed).length}/${linkedActions.length} done)</div>
        ${
          linkedActions.length === 0
            ? `<p style="font-size: 13.5px; color: var(--text-muted);">No field tasks assigned yet for this cluster.</p>`
            : `<div class="actions-list">
                ${linkedActions
                  .map(
                    (act) => `
                  <div class="action-row" style="padding: 12px 14px;">
                    <label class="action-check-label">
                      <input
                        type="checkbox"
                        class="action-checkbox"
                        data-toggle-action="${escapeHtml(act.id)}"
                        ${act.completed ? 'checked' : ''}
                      />
                      <div>
                        <div class="action-title ${act.completed ? 'is-done' : ''}" style="font-size: 13.5px;">${escapeHtml(act.actionTitle)}</div>
                        <div class="action-sub">${escapeHtml(act.ownerRole)} · Due <span class="mono">${escapeHtml(act.targetDate)}</span></div>
                      </div>
                    </label>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </div>

      <div>
        <div class="drawer-section-title">Linked Repeat Tickets (${linkedTickets.length})</div>
        ${
          linkedTickets.length === 0
            ? `<p style="font-size: 13.5px; color: var(--text-muted);">No individual ticket records loaded for this cluster.</p>`
            : `<div class="timeline-list">
                ${linkedTickets
                  .map(
                    (t) => `
                  <div class="timeline-item">
                    <div class="cluster-meta-line">
                      <span class="cluster-id">${escapeHtml(t.id)}</span>
                      <span aria-hidden="true">·</span>
                      <span class="mono">${escapeHtml(t.createdAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Repeat #${t.repeatSequence}</span>
                      <span aria-hidden="true">·</span>
                      <span>${escapeHtml(t.citizenChannel)}</span>
                    </div>
                    <div style="font-size: 13.5px; color: var(--text-primary);">${escapeHtml(t.description)}</div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </div>
    </div>
  `;

  drawer.hidden = false;
  drawer.setAttribute('aria-hidden', 'false');
  backdrop.hidden = false;
}

function renderClustersView() {
  const kpis = computeKpis();
  const filtered = getFilteredClusters();
  const trend = renderRecurrenceTrendSvg(state.clusters);

  const deptTotals = DEPARTMENTS.map((dept) => {
    const count = state.clusters
      .filter((c) => c.department === dept)
      .reduce((sum, c) => sum + c.repeatCount, 0);
    return { dept, count };
  }).sort((a, b) => b.count - a.count);

  const maxDeptCount = Math.max(1, ...deptTotals.map((d) => d.count));

  const latestWeekIdx = trend.weeklyRepeats.length - 1;
  const activeWardLabel =
    state.filters.wardId !== 'All'
      ? `${state.filters.wardId} ${getWardById(state.filters.wardId).name}`
      : null;

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Root-Cause Clusters & Repeat Patterns</h1>
        <p class="page-subtitle">
          Grouping recurring Bhopal civic complaints by shared underlying infrastructure failure rather than surface symptoms.
        </p>
      </div>
    </div>

    <section class="kpi-grid" aria-label="Key civic intelligence metrics">
      <div class="kpi-cell">
        <div class="kpi-label">Clustered Repeat Grievances</div>
        <div class="kpi-value">${kpis.totalRepeats}</div>
        <div class="kpi-delta">${kpis.criticalClusters} critical SLA clusters open</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Active Root-Cause Clusters</div>
        <div class="kpi-value">${kpis.totalClusters}</div>
        <div class="kpi-delta is-positive">${kpis.resolvedClusters} root causes eliminated</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Preventable Repeat Rate</div>
        <div class="kpi-value">${kpis.preventableRate}%</div>
        <div class="kpi-delta is-warning">Tickets recurring after surface closure</div>
      </div>
      <div class="kpi-cell">
        <div class="kpi-label">Projected Dispatch Savings</div>
        <div class="kpi-value">${formatInr(kpis.totalSavings)}</div>
        <div class="kpi-delta is-positive">${kpis.completedActions}/${kpis.totalActions} preventive tasks done</div>
      </div>
    </section>

    <section class="analytics-grid" aria-label="Recurrence trend and department share">
      <div class="surface-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">12-Week Repeat Volume vs. Root-Cause Interventions</h2>
            <p class="panel-caption">Hover across any week column to inspect exact repeat and prevention totals</p>
          </div>
          <div class="chart-legend">
            <span class="legend-item">
              <span class="legend-swatch" style="background: #1D4ED8;"></span>
              <span>Repeat Reports</span>
            </span>
            <span class="legend-item">
              <span class="legend-swatch" style="background: #15803D;"></span>
              <span>Preventive Fixes</span>
            </span>
          </div>
        </div>
        <div class="chart-wrap" id="trend-chart-wrap">
          ${trend.svg}
          <div class="chart-tooltip" id="trend-chart-readout">
            <span>Selected Week: <strong class="mono">W12</strong></span>
            <span><strong class="mono">${trend.weeklyRepeats[latestWeekIdx]}</strong> repeat reports · <strong class="mono">${trend.weeklyPrevented[latestWeekIdx]}</strong> preventive interventions</span>
          </div>
        </div>
      </div>

      <div class="surface-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Repeat Load by Municipal Wing</h2>
            <p class="panel-caption">Cumulative repeat complaints across active clusters</p>
          </div>
        </div>
        <div class="dept-list">
          ${deptTotals
            .map(
              (d) => `
            <div class="dept-row">
              <div class="dept-row-head">
                <span class="dept-name">${escapeHtml(d.dept)}</span>
                <span class="dept-stats">${d.count} repeats</span>
              </div>
              <div class="dept-track">
                <div class="dept-fill" style="width: ${Math.round((d.count / maxDeptCount) * 100)}%;"></div>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    </section>

    <section aria-label="Cluster filter controls">
      <div class="filter-toolbar">
        <div class="filter-controls">
          <div class="search-input-wrap">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              type="search"
              id="cluster-search-input"
              class="input-field"
              placeholder="Search symptom, root cause, ward, or ID..."
              value="${escapeHtml(state.filters.search)}"
              aria-label="Search root-cause clusters"
            />
          </div>

          <select id="cluster-dept-select" class="select-field" style="width: auto; min-width: 190px;" aria-label="Filter by municipal department">
            <option value="All" ${state.filters.department === 'All' ? 'selected' : ''}>All Departments</option>
            ${DEPARTMENTS.map(
              (dept) => `<option value="${escapeHtml(dept)}" ${state.filters.department === dept ? 'selected' : ''}>${escapeHtml(dept)}</option>`
            ).join('')}
          </select>

          <select id="cluster-ward-select" class="select-field" style="width: auto; min-width: 170px;" aria-label="Filter by municipal ward">
            <option value="All" ${state.filters.wardId === 'All' ? 'selected' : ''}>All Bhopal Wards</option>
            ${state.wards
              .map(
                (w) => `<option value="${escapeHtml(w.id)}" ${state.filters.wardId === w.id ? 'selected' : ''}>${escapeHtml(w.id)} · ${escapeHtml(w.name)}</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="segmented-group" role="group" aria-label="Filter by lifecycle status">
          ${['All', ...LIFECYCLE_STAGES]
            .map(
              (st) => `
            <button
              type="button"
              class="segmented-btn ${state.filters.status === st ? 'is-active' : ''}"
              data-filter-status="${escapeHtml(st)}"
            >${escapeHtml(st === 'Root Cause Resolved' ? 'Resolved' : st)}</button>
          `
            )
            .join('')}
        </div>
      </div>

      ${
        activeWardLabel
          ? `<div style="margin-top: 12px; display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--text-secondary);">
              <span>Filtered to Ward: <strong>${escapeHtml(activeWardLabel)}</strong></span>
              <button type="button" class="link-btn" data-clear-filters>Clear ward filter</button>
            </div>`
          : ''
      }
    </section>

    ${
      filtered.length === 0
        ? `<div class="empty-state">
            <div class="empty-state-title">No matching root-cause clusters</div>
            <p class="empty-state-desc">No clusters matched your current search query or department/status filters.</p>
            <button type="button" class="btn btn-secondary" data-clear-filters>Clear All Filters</button>
          </div>`
        : `<div class="cluster-list" role="list">
            ${filtered
              .map((c) => {
                const ward = getWardById(c.wardId);
                return `
                <article
                  class="cluster-row"
                  role="listitem"
                  tabindex="0"
                  data-open-cluster="${escapeHtml(c.id)}"
                  aria-label="Inspect cluster ${escapeHtml(c.id)}: ${escapeHtml(c.title)}"
                >
                  <div class="cluster-row-main">
                    <div class="cluster-meta-line">
                      <span class="cluster-id">${escapeHtml(c.id)}</span>
                      <span aria-hidden="true">·</span>
                      <span>${escapeHtml(c.department)}</span>
                      <span aria-hidden="true">·</span>
                      <span>${escapeHtml(ward.id)} ${escapeHtml(ward.name)}</span>
                    </div>
                    <h3 class="cluster-title">${escapeHtml(c.title)}</h3>
                    <p class="cluster-root-preview"><strong>Root cause:</strong> ${escapeHtml(c.systemicRootCause)}</p>
                  </div>

                  <div class="cluster-metrics-col">
                    <div class="metric-pair">
                      <span class="metric-pair-label">Repeats</span>
                      <span class="metric-pair-val">${c.repeatCount}</span>
                    </div>
                    <div class="metric-pair">
                      <span class="metric-pair-label">Avg SLA</span>
                      <span class="metric-pair-val">${c.avgResolutionHours}h</span>
                    </div>
                    <div class="metric-pair">
                      <span class="metric-pair-label">Annual Saved</span>
                      <span class="metric-pair-val">${formatInr(c.estimatedSavingsInr)}</span>
                    </div>
                  </div>

                  <div class="cluster-action-col">
                    <span class="status-tag ${getStatusTone(c.status)}">${escapeHtml(c.status)}</span>
                    <span class="status-tag ${getRiskTone(c.slaRisk)}">SLA: ${escapeHtml(c.slaRisk)}</span>
                  </div>
                </article>
              `;
              })
              .join('')}
          </div>`
    }
  `;
}

function renderLedgerView() {
  const tickets = getFilteredTickets();
  const sortArrow = (col) => {
    if (state.ledgerSort.col !== col) return '';
    return state.ledgerSort.dir === 'asc' ? ' ↑' : ' ↓';
  };

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Repeat Grievance Ledger</h1>
        <p class="page-subtitle">
          Chronological ticket log linked to recurring root-cause clusters, citizen intake channels, and remaining SLA windows.
        </p>
      </div>
    </div>

    <div class="filter-toolbar">
      <div class="filter-controls">
        <div class="search-input-wrap">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
          <input
            type="search"
            id="ledger-search-input"
            class="input-field"
            placeholder="Search ticket ID, ward, channel, or description..."
            value="${escapeHtml(state.filters.search)}"
            aria-label="Search grievance ledger"
          />
        </div>

        <select id="ledger-dept-select" class="select-field" style="width: auto; min-width: 190px;" aria-label="Filter tickets by department">
          <option value="All" ${state.filters.department === 'All' ? 'selected' : ''}>All Departments</option>
          ${DEPARTMENTS.map(
            (dept) => `<option value="${escapeHtml(dept)}" ${state.filters.department === dept ? 'selected' : ''}>${escapeHtml(dept)}</option>`
          ).join('')}
        </select>
      </div>

      <div class="segmented-group" role="group" aria-label="Filter tickets by status">
        ${['All', 'Open', 'Assigned', 'Closed (Recurred)', 'Prevented']
          .map(
            (st) => `
          <button
            type="button"
            class="segmented-btn ${state.filters.ledgerStatus === st ? 'is-active' : ''}"
            data-filter-ledger-status="${escapeHtml(st)}"
          >${escapeHtml(st)}</button>
        `
          )
          .join('')}
      </div>
    </div>

    ${
      tickets.length === 0
        ? `<div class="empty-state">
            <div class="empty-state-title">No grievances match this filter</div>
            <p class="empty-state-desc">Adjust your search terms or status filter to inspect incoming and historical tickets.</p>
            <button type="button" class="btn btn-secondary" data-clear-filters>Reset Filters</button>
          </div>`
        : `<div class="table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th><button type="button" class="sort-btn" data-sort-col="id">Ticket${sortArrow('id')}</button></th>
                  <th><button type="button" class="sort-btn" data-sort-col="createdAt">Filed${sortArrow('createdAt')}</button></th>
                  <th>Ward</th>
                  <th>Department</th>
                  <th>Description</th>
                  <th>Cluster</th>
                  <th class="num-col"><button type="button" class="sort-btn" data-sort-col="repeatSequence">Repeat #${sortArrow('repeatSequence')}</button></th>
                  <th class="num-col"><button type="button" class="sort-btn" data-sort-col="similarityScore">Match %${sortArrow('similarityScore')}</button></th>
                  <th class="num-col"><button type="button" class="sort-btn" data-sort-col="slaHoursRemaining">SLA Left${sortArrow('slaHoursRemaining')}</button></th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${tickets
                  .map((t) => {
                    const ward = getWardById(t.wardId);
                    return `
                    <tr>
                      <td class="mono" style="font-weight: 600;">${escapeHtml(t.id)}</td>
                      <td class="mono" style="color: var(--text-secondary); white-space: nowrap;">${escapeHtml(t.createdAt)}</td>
                      <td style="white-space: nowrap;">${escapeHtml(ward.id)} · ${escapeHtml(ward.name)}</td>
                      <td style="white-space: nowrap;">${escapeHtml(t.department)}</td>
                      <td style="max-width: 320px;">${escapeHtml(t.description)}</td>
                      <td>
                        <button type="button" class="link-btn" data-open-cluster="${escapeHtml(t.clusterId)}">${escapeHtml(t.clusterId)}</button>
                      </td>
                      <td class="num-col">#${t.repeatSequence}</td>
                      <td class="num-col">${t.similarityScore}%</td>
                      <td class="num-col">${t.slaHoursRemaining > 0 ? t.slaHoursRemaining + 'h' : '—'}</td>
                      <td><span class="status-tag ${getStatusTone(t.status)}">${escapeHtml(t.status)}</span></td>
                    </tr>
                  `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`
    }
  `;
}

function renderWardsView() {
  const selectedWard = getWardById(state.selectedWardId);
  const wardClusters = state.clusters.filter((c) => c.wardId === selectedWard.id);
  const wardTickets = state.tickets.filter((t) => t.wardId === selectedWard.id);
  const totalWardRepeats = wardClusters.reduce((sum, c) => sum + c.repeatCount, 0);

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Bhopal Municipal Ward Hotspots</h1>
        <p class="page-subtitle">
          Spatial repeat-complaint concentration across 10 Bhopal municipal wards. Select any ward tile to inspect local infrastructure root causes.
        </p>
      </div>
    </div>

    <div class="wards-layout">
      <div class="surface-panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">Ward Recurrence Grid</h2>
            <p class="panel-caption">Click a ward to inspect active failure clusters and field bottlenecks</p>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-swatch" style="background: #FCA5A5;"></span>High Repeat</span>
            <span class="legend-item"><span class="legend-swatch" style="background: #FCD34D;"></span>Elevated</span>
            <span class="legend-item"><span class="legend-swatch" style="background: #CBD5E1;"></span>Low</span>
          </div>
        </div>
        ${renderWardMapSvg(state.wards, state.clusters, state.selectedWardId)}
      </div>

      <div class="surface-panel">
        <div class="cluster-meta-line">
          <span class="cluster-id">${escapeHtml(selectedWard.id)}</span>
          <span aria-hidden="true">·</span>
          <span>${escapeHtml(selectedWard.zone)}</span>
          <span aria-hidden="true">·</span>
          <span class="mono">Pop. ${escapeHtml(selectedWard.population)}</span>
        </div>
        <h2 class="panel-title" style="font-size: 20px; margin-top: 6px;">${escapeHtml(selectedWard.name)}</h2>
        <p style="font-size: 13.5px; color: var(--text-secondary); margin-top: 6px;">
          <strong>Primary Infrastructure Risk:</strong> ${escapeHtml(selectedWard.primaryRisk)}
        </p>

        <div class="kpi-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 16px;">
          <div class="kpi-cell" style="padding: 12px 14px;">
            <div class="kpi-label">Clusters</div>
            <div class="kpi-value" style="font-size: 20px;">${wardClusters.length}</div>
          </div>
          <div class="kpi-cell" style="padding: 12px 14px;">
            <div class="kpi-label">Repeats</div>
            <div class="kpi-value" style="font-size: 20px;">${totalWardRepeats}</div>
          </div>
          <div class="kpi-cell" style="padding: 12px 14px;">
            <div class="kpi-label">Recent Tickets</div>
            <div class="kpi-value" style="font-size: 20px;">${wardTickets.length}</div>
          </div>
        </div>

        <div class="ward-detail-list">
          <div class="drawer-section-title" style="margin-bottom: 0;">Active Root-Cause Clusters in ${escapeHtml(selectedWard.name)}</div>
          ${
            wardClusters.length === 0
              ? `<p style="font-size: 13.5px; color: var(--text-muted);">No systemic repeat clusters currently active in this ward.</p>`
              : wardClusters
                  .map(
                    (c) => `
                <div class="ward-cluster-mini" tabindex="0" data-open-cluster="${escapeHtml(c.id)}">
                  <div class="cluster-meta-line">
                    <span class="cluster-id">${escapeHtml(c.id)}</span>
                    <span aria-hidden="true">·</span>
                    <span>${escapeHtml(c.department)}</span>
                    <span aria-hidden="true">·</span>
                    <span class="mono">${c.repeatCount} repeats</span>
                  </div>
                  <div style="font-weight: 600; font-size: 14px; color: var(--text-primary);">${escapeHtml(c.title)}</div>
                  <div style="font-size: 12.5px; color: var(--text-secondary);">Status: ${escapeHtml(c.status)} · SLA: ${escapeHtml(c.slaRisk)}</div>
                </div>
              `
                  )
                  .join('')
          }
        </div>

        <div style="margin-top: 18px;">
          <button type="button" class="btn btn-primary" style="width: 100%;" data-jump-ward-clusters="${escapeHtml(selectedWard.id)}">
            Filter Clusters by ${escapeHtml(selectedWard.name)}
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderSimulatorView() {
  const sim = state.simulator;
  const res = sim.result;

  let analysisHtml = '';
  if (sim.isAnalyzing) {
    analysisHtml = `
      <div class="surface-panel analysis-box">
        <div class="panel-title">Running Civic NLP Similarity Engine...</div>
        <div class="skeleton-block" style="width: 72%;"></div>
        <div class="skeleton-block" style="width: 100%; height: 48px;"></div>
        <div class="skeleton-block" style="width: 88%;"></div>
        <div class="skeleton-block" style="width: 60%;"></div>
      </div>
    `;
  } else if (!res) {
    analysisHtml = `
      <div class="surface-panel empty-state" style="padding: 38px 24px;">
        <div class="empty-state-title">Ready for Triage Analysis</div>
        <p class="empty-state-desc">
          Enter a citizen complaint on the left or pick a sample scenario, then click Run Root-Cause Analysis to detect repeat patterns.
        </p>
      </div>
    `;
  } else {
    const match = res.bestMatch;
    const matchWard = match ? getWardById(match.cluster.wardId) : null;
    const riskClass =
      res.riskTone === 'critical'
        ? 'is-critical'
        : res.riskTone === 'warning'
        ? 'is-warning'
        : 'is-nominal';

    analysisHtml = `
      <div class="surface-panel analysis-box">
        <div class="analysis-score-row">
          <div>
            <span class="status-tag ${riskClass}">${escapeHtml(res.classification)}</span>
            <div style="font-size: 13px; color: var(--text-secondary); margin-top: 8px;">
              Predicted Wing: <strong>${escapeHtml(res.predictedDepartment)}</strong>
            </div>
          </div>
          <div style="text-align: right;">
            <div class="kpi-label">Cluster Similarity</div>
            <div class="similarity-figure">${match ? match.similarityPct : 0}%</div>
          </div>
        </div>

        <div>
          <div class="comparison-col-label">Extracted Civic Concepts & Tokens</div>
          <div class="token-row">
            ${
              res.extractedConcepts.length > 0
                ? res.extractedConcepts.map((c) => `<span>[${escapeHtml(c)}]</span>`).join('')
                : res.extractedTokens.map((t) => `<span>${escapeHtml(t)}</span>`).join('')
            }
          </div>
        </div>

        ${
          match && res.riskTone !== 'nominal'
            ? `
          <div class="comparison-split">
            <div>
              <div class="comparison-col-label">Matched Cluster</div>
              <div style="font-weight: 600; font-size: 14px;">
                <button type="button" class="link-btn" data-open-cluster="${escapeHtml(match.cluster.id)}">${escapeHtml(match.cluster.id)}</button>
                · ${escapeHtml(matchWard.name)}
              </div>
              <p style="font-size: 13px; color: var(--text-secondary); margin-top: 4px;">${escapeHtml(match.cluster.title)}</p>
              <p style="font-size: 12.5px; color: var(--text-muted); margin-top: 6px;">Current repeat count: <strong class="mono">${match.cluster.repeatCount}</strong></p>
            </div>
            <div>
              <div class="comparison-col-label">Probable Systemic Root Cause</div>
              <p style="font-size: 13px; color: var(--text-primary);">${escapeHtml(match.cluster.systemicRootCause)}</p>
              <p style="font-size: 12.5px; color: var(--accent-cobalt); margin-top: 6px;">
                <strong>Recommended Fix:</strong> ${escapeHtml(match.cluster.preventiveAction)}
              </p>
            </div>
          </div>
        `
            : `
          <div style="padding: 14px; background: var(--bg-canvas); border: 1px solid var(--border-hairline); border-radius: 8px;">
            <div class="comparison-col-label">Triage Recommendation</div>
            <p style="font-size: 13.5px; color: var(--text-primary);">
              Similarity against active repeat clusters is below threshold (${match ? match.similarityPct : 0}%). Logging this grievance will create a fresh baseline cluster in <strong>${escapeHtml(getWardById(sim.wardId).name)}</strong> to monitor for future recurrence.
            </p>
          </div>
        `
        }

        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
          ${
            sim.committedTicketId
              ? `<span class="status-tag is-nominal">Logged as ${escapeHtml(sim.committedTicketId)} · Dashboard updated</span>`
              : `<span style="font-size: 12.5px; color: var(--text-muted);">Commit this simulated complaint into live dashboard state</span>`
          }
          <button
            type="button"
            id="commit-simulated-btn"
            class="btn btn-primary"
            ${sim.committedTicketId ? 'disabled style="opacity: 0.6; cursor: not-allowed;"' : ''}
          >
            ${sim.committedTicketId ? 'Logged to Ledger' : 'Log Grievance & Update Cluster'}
          </button>
        </div>
      </div>
    `;
  }

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Live Repeat-Detection & Triage Simulator</h1>
        <p class="page-subtitle">
          Test how CivicRoot's browser-native NLP engine detects recurring grievance patterns, identifies systemic root causes, and flags repeat dispatches before assignment.
        </p>
      </div>
    </div>

    <div class="simulator-grid">
      <div class="surface-panel form-stack">
        <div>
          <label class="field-label" for="sim-text-input">Citizen Grievance Description</label>
          <textarea
            id="sim-text-input"
            class="textarea-field"
            placeholder="Describe the civic issue, location landmark, and recurring symptoms..."
          >${escapeHtml(sim.text)}</textarea>
        </div>

        <div class="form-row-2">
          <div>
            <label class="field-label" for="sim-ward-select">Municipal Ward</label>
            <select id="sim-ward-select" class="select-field">
              ${state.wards
                .map(
                  (w) => `<option value="${escapeHtml(w.id)}" ${sim.wardId === w.id ? 'selected' : ''}>${escapeHtml(w.id)} · ${escapeHtml(w.name)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="sim-dept-select">Department Hint</label>
            <select id="sim-dept-select" class="select-field">
              <option value="Auto-Detect" ${sim.department === 'Auto-Detect' ? 'selected' : ''}>Auto-Detect via NLP</option>
              ${DEPARTMENTS.map(
                (dept) => `<option value="${escapeHtml(dept)}" ${sim.department === dept ? 'selected' : ''}>${escapeHtml(dept)}</option>`
              ).join('')}
            </select>
          </div>
        </div>

        <div>
          <label class="field-label" for="sim-channel-select">Citizen Intake Channel</label>
          <select id="sim-channel-select" class="select-field">
            ${['CM Helpline 181', 'Bhopal Plus App', 'WhatsApp Bot', 'Ward Desk']
              .map(
                (ch) => `<option value="${escapeHtml(ch)}" ${sim.channel === ch ? 'selected' : ''}>${escapeHtml(ch)}</option>`
              )
              .join('')}
          </select>
        </div>

        <button type="button" id="run-analysis-btn" class="btn btn-primary" style="width: 100%;">
          Run Root-Cause Analysis
        </button>

        <div style="padding-top: 8px; border-top: 1px solid var(--border-hairline);">
          <div class="field-label" style="margin-bottom: 10px;">Quick Demo Scenarios</div>
          <div class="preset-grid">
            ${SIMULATOR_PRESETS.map(
              (p, idx) => `
              <button type="button" class="preset-btn" data-load-preset="${idx}">
                <span>${escapeHtml(p.label)}</span>
                <span class="preset-tag">${escapeHtml(p.tag)}</span>
              </button>
            `
            ).join('')}
          </div>
        </div>
      </div>

      <div>
        ${analysisHtml}
      </div>
    </div>
  `;
}

function renderActionsView() {
  const filteredActions = state.actions.filter((a) => {
    if (state.filters.actionDept !== 'All' && a.department !== state.filters.actionDept) {
      return false;
    }
    if (state.filters.actionStatus === 'Pending' && a.completed) return false;
    if (state.filters.actionStatus === 'Completed' && !a.completed) return false;
    return true;
  });

  const doneCount = state.actions.filter((a) => a.completed).length;

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Preventive Engineering Action Planner</h1>
        <p class="page-subtitle">
          Permanent service-delivery interventions assigned to stop repeat complaints at their physical source. (${doneCount} of ${state.actions.length} completed)
        </p>
      </div>
    </div>

    <div class="filter-toolbar">
      <div class="filter-controls">
        <select id="action-dept-select" class="select-field" style="width: auto; min-width: 200px;" aria-label="Filter tasks by department">
          <option value="All" ${state.filters.actionDept === 'All' ? 'selected' : ''}>All Departments</option>
          ${DEPARTMENTS.map(
            (dept) => `<option value="${escapeHtml(dept)}" ${state.filters.actionDept === dept ? 'selected' : ''}>${escapeHtml(dept)}</option>`
          ).join('')}
        </select>
      </div>

      <div class="segmented-group" role="group" aria-label="Filter preventive tasks by completion">
        ${['All', 'Pending', 'Completed']
          .map(
            (st) => `
          <button
            type="button"
            class="segmented-btn ${state.filters.actionStatus === st ? 'is-active' : ''}"
            data-filter-action-status="${escapeHtml(st)}"
          >${escapeHtml(st)}</button>
        `
          )
          .join('')}
      </div>
    </div>

    ${
      filteredActions.length === 0
        ? `<div class="empty-state">
            <div class="empty-state-title">No preventive tasks match this filter</div>
            <p class="empty-state-desc">Try switching to All tasks or another department.</p>
            <button type="button" class="btn btn-secondary" data-clear-filters>Reset Filters</button>
          </div>`
        : `<div class="actions-list">
            ${filteredActions
              .map(
                (act) => `
              <div class="action-row">
                <label class="action-check-label">
                  <input
                    type="checkbox"
                    class="action-checkbox"
                    data-toggle-action="${escapeHtml(act.id)}"
                    ${act.completed ? 'checked' : ''}
                  />
                  <div>
                    <div class="action-title ${act.completed ? 'is-done' : ''}">${escapeHtml(act.actionTitle)}</div>
                    <div class="action-sub">
                      ${escapeHtml(act.department)} · Owner: ${escapeHtml(act.ownerRole)} · Target: <span class="mono">${escapeHtml(act.targetDate)}</span>
                      · Cluster: <button type="button" class="link-btn" data-open-cluster="${escapeHtml(act.clusterId)}">${escapeHtml(act.clusterId)}</button>
                    </div>
                  </div>
                </label>
                <span class="status-tag ${act.completed ? 'is-nominal' : 'is-warning'}">
                  ${act.completed ? 'Completed' : 'Pending'}
                </span>
              </div>
            `
              )
              .join('')}
          </div>`
    }
  `;
}

function renderBriefView() {
  const kpis = computeKpis();
  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Grievance Root-Cause Intelligence & Repeat-Complaint Prevention</h1>
        <p class="page-subtitle">
          Prototype built for PromptWars × DevLinkHub — transforming reactive municipal ticket queues into proactive infrastructure prevention.
        </p>
      </div>
    </div>

    <div class="brief-grid">
      <div class="surface-panel">
        <h2 class="panel-title">How CivicRoot Solves Repeat Complaints</h2>
        <p style="font-size: 14.5px; color: var(--text-secondary); margin-top: 8px;">
          Conventional grievance systems treat every citizen complaint as an isolated ticket. Field crews patch symptoms—filling a pothole or clearing a surface grate—while the underlying water leak or collapsed culvert triggers another wave of complaints days later. CivicRoot runs a four-stage browser intelligence loop to break that cycle.
        </p>

        <div class="pipeline-steps">
          <div class="pipeline-step">
            <div class="pipeline-step-num">01 · Normalization</div>
            <div class="pipeline-step-title">Civic Synonym Mapping</div>
            <p class="pipeline-step-desc">Maps varied citizen phrasing (pothole, crater, sunken patch, seepage) into canonical infrastructure failure concepts.</p>
          </div>
          <div class="pipeline-step">
            <div class="pipeline-step-num">02 · Similarity</div>
            <div class="pipeline-step-title">TF-IDF & Concept Scoring</div>
            <p class="pipeline-step-desc">Scores incoming complaints against historical clusters using token cosine overlap, bigrams, and ward proximity weighting.</p>
          </div>
          <div class="pipeline-step">
            <div class="pipeline-step-num">03 · Attribution</div>
            <div class="pipeline-step-title">Root-Cause Diagnostics</div>
            <p class="pipeline-step-desc">Separates visible surface symptoms from cross-departmental root causes (e.g., water-main leaks under Roads & Civil).</p>
          </div>
          <div class="pipeline-step">
            <div class="pipeline-step-num">04 · Prevention</div>
            <div class="pipeline-step-title">Engineering Closure Loop</div>
            <p class="pipeline-step-desc">Tracks systemic engineering checklists and lifecycle stages until repeat complaint generation drops to zero.</p>
          </div>
        </div>
      </div>

      <div class="surface-panel">
        <h2 class="panel-title" style="margin-bottom: 14px;">Event & Prototype Details</h2>
        <dl class="detail-dl">
          <div class="detail-dl-row">
            <dt>Event</dt>
            <dd>PromptWars × DevLinkHub</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Date</dt>
            <dd class="mono">1 December 2026</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Venue</dt>
            <dd>BGI, Bhopal</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Mode</dt>
            <dd>Online & Offline</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Duration</dt>
            <dd>8-Hour AI Building Challenge</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Architecture</dt>
            <dd>Static HTML5, CSS3 & Vanilla JS</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Active Dataset</dt>
            <dd class="mono">${state.wards.length} Wards · ${kpis.totalClusters} Clusters</dd>
          </div>
          <div class="detail-dl-row">
            <dt>Projected Savings</dt>
            <dd class="mono">${formatInr(kpis.totalSavings)}/yr</dd>
          </div>
        </dl>

        <div style="margin-top: 20px; display: flex; gap: 10px;">
          <button type="button" class="btn btn-primary" style="flex: 1;" data-nav-jump="simulator">
            Test Live Triage
          </button>
          <button type="button" class="btn btn-secondary" style="flex: 1;" data-nav-jump="clusters">
            View Clusters
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderCurrentView() {
  const main = document.getElementById('main-content');
  if (!main) return;

  switch (state.activeView) {
    case 'clusters':
      main.innerHTML = renderClustersView();
      bindClustersViewEvents();
      break;
    case 'ledger':
      main.innerHTML = renderLedgerView();
      bindLedgerViewEvents();
      break;
    case 'wards':
      main.innerHTML = renderWardsView();
      break;
    case 'simulator':
      main.innerHTML = renderSimulatorView();
      bindSimulatorEvents();
      break;
    case 'actions':
      main.innerHTML = renderActionsView();
      bindActionsViewEvents();
      break;
    case 'brief':
      main.innerHTML = renderBriefView();
      break;
    default:
      main.innerHTML = renderClustersView();
  }
}

function bindClustersViewEvents() {
  const searchInput = document.getElementById('cluster-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      renderCurrentView();
      const restored = document.getElementById('cluster-search-input');
      if (restored) {
        restored.focus();
        const len = restored.value.length;
        restored.setSelectionRange(len, len);
      }
    });
  }

  const deptSelect = document.getElementById('cluster-dept-select');
  if (deptSelect) {
    deptSelect.addEventListener('change', (e) => {
      state.filters.department = e.target.value;
      renderCurrentView();
    });
  }

  const wardSelect = document.getElementById('cluster-ward-select');
  if (wardSelect) {
    wardSelect.addEventListener('change', (e) => {
      state.filters.wardId = e.target.value;
      renderCurrentView();
    });
  }

  const chartWrap = document.getElementById('trend-chart-wrap');
  const readout = document.getElementById('trend-chart-readout');
  if (chartWrap && readout) {
    chartWrap.querySelectorAll('.chart-col').forEach((col) => {
      col.addEventListener('mouseenter', () => {
        const label = col.getAttribute('data-week-label');
        const repeats = col.getAttribute('data-repeats');
        const prevented = col.getAttribute('data-prevented');
        readout.innerHTML = `
          <span>Selected Week: <strong class="mono">${escapeHtml(label)}</strong></span>
          <span><strong class="mono">${escapeHtml(repeats)}</strong> repeat reports · <strong class="mono">${escapeHtml(prevented)}</strong> preventive interventions</span>
        `;
      });
    });
  }
}

function bindLedgerViewEvents() {
  const searchInput = document.getElementById('ledger-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      renderCurrentView();
      const restored = document.getElementById('ledger-search-input');
      if (restored) {
        restored.focus();
        const len = restored.value.length;
        restored.setSelectionRange(len, len);
      }
    });
  }

  const deptSelect = document.getElementById('ledger-dept-select');
  if (deptSelect) {
    deptSelect.addEventListener('change', (e) => {
      state.filters.department = e.target.value;
      renderCurrentView();
    });
  }
}

function bindActionsViewEvents() {
  const deptSelect = document.getElementById('action-dept-select');
  if (deptSelect) {
    deptSelect.addEventListener('change', (e) => {
      state.filters.actionDept = e.target.value;
      renderCurrentView();
    });
  }
}

function runSimulatorAnalysis() {
  const text = state.simulator.text.trim();
  if (text.length < 8) {
    showToast('Please enter a short citizen grievance description to analyze.');
    return;
  }

  state.simulator.isAnalyzing = true;
  state.simulator.committedTicketId = null;
  renderCurrentView();

  window.setTimeout(() => {
    state.simulator.isAnalyzing = false;
    state.simulator.result = analyzeComplaintSimilarity({
      text,
      wardId: state.simulator.wardId,
      departmentHint: state.simulator.department,
      clusters: state.clusters,
    });
    renderCurrentView();
  }, 210);
}

function commitSimulatedGrievance() {
  const res = state.simulator.result;
  if (!res || state.simulator.committedTicketId) return;

  const newTicketNum = 8842 + state.tickets.length;
  const ticketId = `BH-${newTicketNum}`;
  const nowStr = '2026-12-01 09:30';
  const wardId = state.simulator.wardId;
  const text = state.simulator.text.trim();

  let targetClusterId;
  let repeatSeq = 1;
  let similarityPct = res.bestMatch ? res.bestMatch.similarityPct : 0;

  if (res.bestMatch && res.riskTone !== 'nominal') {
    const cluster = res.bestMatch.cluster;
    cluster.repeatCount += 1;
    cluster.weeklyTrend[cluster.weeklyTrend.length - 1] += 1;
    targetClusterId = cluster.id;
    repeatSeq = cluster.repeatCount;
  } else {
    const newClusterNum = 135 + state.clusters.length;
    targetClusterId = `RC-${newClusterNum}`;
    const snippet = text.length > 56 ? text.slice(0, 56).trim() + '...' : text;
    state.clusters.unshift({
      id: targetClusterId,
      title: `New Pattern Monitor: ${snippet}`,
      department: res.predictedDepartment,
      wardId,
      symptomSummary: text,
      systemicRootCause: 'Pending field engineering root-cause verification after initial intake.',
      preventiveAction: 'Conduct first-instance site inspection and tag underlying civic asset ID.',
      status: 'Identified',
      repeatCount: 1,
      avgResolutionHours: 24,
      slaRisk: 'Nominal',
      estimatedSavingsInr: 75000,
      keywords: res.extractedTokens,
      weeklyTrend: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
    });
    similarityPct = 100;
  }

  state.tickets.unshift({
    id: ticketId,
    createdAt: nowStr,
    wardId,
    department: res.predictedDepartment,
    description: text,
    citizenChannel: state.simulator.channel,
    repeatSequence: repeatSeq,
    clusterId: targetClusterId,
    similarityScore: similarityPct,
    status: 'Open',
    slaHoursRemaining: 24,
  });

  state.simulator.committedTicketId = ticketId;
  persistState();
  renderCurrentView();
  showToast(`Logged ${ticketId} and updated cluster ${targetClusterId}.`);
}

function bindSimulatorEvents() {
  const textInput = document.getElementById('sim-text-input');
  if (textInput) {
    textInput.addEventListener('input', (e) => {
      state.simulator.text = e.target.value;
      state.simulator.committedTicketId = null;
    });
  }

  const wardSelect = document.getElementById('sim-ward-select');
  if (wardSelect) {
    wardSelect.addEventListener('change', (e) => {
      state.simulator.wardId = e.target.value;
      state.simulator.committedTicketId = null;
    });
  }

  const deptSelect = document.getElementById('sim-dept-select');
  if (deptSelect) {
    deptSelect.addEventListener('change', (e) => {
      state.simulator.department = e.target.value;
      state.simulator.committedTicketId = null;
    });
  }

  const channelSelect = document.getElementById('sim-channel-select');
  if (channelSelect) {
    channelSelect.addEventListener('change', (e) => {
      state.simulator.channel = e.target.value;
    });
  }

  const runBtn = document.getElementById('run-analysis-btn');
  if (runBtn) {
    runBtn.addEventListener('click', runSimulatorAnalysis);
  }

  const commitBtn = document.getElementById('commit-simulated-btn');
  if (commitBtn) {
    commitBtn.addEventListener('click', commitSimulatedGrievance);
  }
}

function exportTicketsCsv() {
  const rows = getFilteredTickets();
  const headers = [
    'Ticket ID',
    'Filed At',
    'Ward ID',
    'Ward Name',
    'Department',
    'Cluster ID',
    'Repeat Sequence',
    'Similarity %',
    'Channel',
    'SLA Hours Left',
    'Status',
    'Description',
  ];

  const escapeCsv = (val) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    headers.join(','),
    ...rows.map((t) => {
      const ward = getWardById(t.wardId);
      return [
        t.id,
        t.createdAt,
        t.wardId,
        ward.name,
        t.department,
        t.clusterId,
        t.repeatSequence,
        t.similarityScore,
        t.citizenChannel,
        t.slaHoursRemaining,
        t.status,
        t.description,
      ]
        .map(escapeCsv)
        .join(',');
    }),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'civicroot-bhopal-grievance-ledger.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${rows.length} grievance records to CSV.`);
}

function resetDemoData() {
  localStorage.removeItem(STORAGE_KEY);
  state.wards = deepClone(INITIAL_WARDS);
  state.clusters = deepClone(INITIAL_CLUSTERS);
  state.tickets = deepClone(INITIAL_TICKETS);
  state.actions = deepClone(INITIAL_ACTIONS);
  state.filters = {
    search: '',
    department: 'All',
    status: 'All',
    wardId: 'All',
    ledgerStatus: 'All',
    actionDept: 'All',
    actionStatus: 'All',
  };
  state.simulator.result = null;
  state.simulator.committedTicketId = null;
  closeClusterDrawer();
  renderCurrentView();
  showToast('Demo dataset restored to initial Bhopal baseline.');
}

function initGlobalEvents() {
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    const navEl = target.closest('[data-nav]');
    if (navEl) {
      e.preventDefault();
      setActiveView(navEl.getAttribute('data-nav'));
      return;
    }

    const navJumpEl = target.closest('[data-nav-jump]');
    if (navJumpEl) {
      setActiveView(navJumpEl.getAttribute('data-nav-jump'));
      return;
    }

    const openClusterEl = target.closest('[data-open-cluster]');
    if (openClusterEl) {
      e.stopPropagation();
      openClusterDrawer(openClusterEl.getAttribute('data-open-cluster'));
      return;
    }

    if (target.closest('[data-close-drawer]') || target.id === 'cluster-drawer-backdrop') {
      closeClusterDrawer();
      return;
    }

    if (target.id === 'sidebar-backdrop') {
      closeMobileSidebar();
      return;
    }

    const statusFilterEl = target.closest('[data-filter-status]');
    if (statusFilterEl) {
      state.filters.status = statusFilterEl.getAttribute('data-filter-status');
      renderCurrentView();
      return;
    }

    const ledgerStatusEl = target.closest('[data-filter-ledger-status]');
    if (ledgerStatusEl) {
      state.filters.ledgerStatus = ledgerStatusEl.getAttribute('data-filter-ledger-status');
      renderCurrentView();
      return;
    }

    const actionStatusEl = target.closest('[data-filter-action-status]');
    if (actionStatusEl) {
      state.filters.actionStatus = actionStatusEl.getAttribute('data-filter-action-status');
      renderCurrentView();
      return;
    }

    if (target.closest('[data-clear-filters]')) {
      state.filters.search = '';
      state.filters.department = 'All';
      state.filters.status = 'All';
      state.filters.wardId = 'All';
      state.filters.ledgerStatus = 'All';
      state.filters.actionDept = 'All';
      state.filters.actionStatus = 'All';
      renderCurrentView();
      return;
    }

    const sortBtn = target.closest('[data-sort-col]');
    if (sortBtn) {
      const col = sortBtn.getAttribute('data-sort-col');
      if (state.ledgerSort.col === col) {
        state.ledgerSort.dir = state.ledgerSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.ledgerSort.col = col;
        state.ledgerSort.dir = 'desc';
      }
      renderCurrentView();
      return;
    }

    const wardTile = target.closest('[data-ward-select]');
    if (wardTile) {
      state.selectedWardId = wardTile.getAttribute('data-ward-select');
      renderCurrentView();
      return;
    }

    const jumpWardBtn = target.closest('[data-jump-ward-clusters]');
    if (jumpWardBtn) {
      state.filters.wardId = jumpWardBtn.getAttribute('data-jump-ward-clusters');
      state.filters.status = 'All';
      state.filters.department = 'All';
      setActiveView('clusters');
      return;
    }

    const presetBtn = target.closest('[data-load-preset]');
    if (presetBtn) {
      const idx = Number(presetBtn.getAttribute('data-load-preset'));
      const preset = SIMULATOR_PRESETS[idx];
      if (preset) {
        state.simulator.text = preset.text;
        state.simulator.wardId = preset.wardId;
        state.simulator.department = preset.department;
        state.simulator.channel = preset.channel;
        state.simulator.result = null;
        state.simulator.committedTicketId = null;
        runSimulatorAnalysis();
      }
      return;
    }

    const stageBtn = target.closest('[data-set-cluster-status]');
    if (stageBtn) {
      const clusterId = stageBtn.getAttribute('data-cluster-id');
      const newStatus = stageBtn.getAttribute('data-set-cluster-status');
      const cluster = state.clusters.find((c) => c.id === clusterId);
      if (cluster && newStatus) {
        cluster.status = newStatus;
        if (newStatus === 'Root Cause Resolved') {
          cluster.slaRisk = 'Nominal';
        }
        persistState();
        renderClusterDrawer();
        renderCurrentView();
        showToast(`${clusterId} updated to "${newStatus}".`);
      }
    }
  });

  document.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement)) return;
    const actionId = target.getAttribute('data-toggle-action');
    if (actionId) {
      const action = state.actions.find((a) => a.id === actionId);
      if (action) {
        action.completed = target.checked;
        persistState();
        if (state.selectedClusterId) renderClusterDrawer();
        renderCurrentView();
        showToast(
          action.completed
            ? `Completed preventive task ${action.id}.`
            : `Reopened preventive task ${action.id}.`
        );
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeClusterDrawer();
      closeMobileSidebar();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const active = document.activeElement;
      if (!active) return;
      if (active.hasAttribute('data-open-cluster')) {
        e.preventDefault();
        openClusterDrawer(active.getAttribute('data-open-cluster'));
      } else if (active.hasAttribute('data-ward-select')) {
        e.preventDefault();
        state.selectedWardId = active.getAttribute('data-ward-select');
        renderCurrentView();
      }
    }
  });

  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  if (mobileMenuBtn) {
    mobileMenuBtn.addEventListener('click', openMobileSidebar);
  }

  const exportBtn = document.getElementById('export-csv-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', exportTicketsCsv);
  }

  const quickSimBtn = document.getElementById('quick-simulate-btn');
  if (quickSimBtn) {
    quickSimBtn.addEventListener('click', () => {
      setActiveView('simulator');
      const input = document.getElementById('sim-text-input');
      if (input) input.focus();
    });
  }

  const resetBtn = document.getElementById('reset-demo-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', resetDemoData);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initGlobalEvents();
  renderCurrentView();
});
